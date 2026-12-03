import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  createRecord,
  deleteRecord,
  getRecord,
  listRecords,
  updateRecord,
  type ResourceHooks,
  type WriteContext,
} from "../rest/crud.js";
import { query } from "../db.js";
import { requireAdmin } from "../auth/middleware.js";
import {
  assertMayChangeConfidentiality,
  assertStageGate,
  scopeDealCounts,
} from "../services/deals.js";
import { viewerOf } from "../rest/visibility.js";
import { recordAudit } from "../services/audit.js";
import {
  assertReferencesOwned,
  canonicalizeReferences,
  deleteOwnedFiles,
  signReferences,
} from "../services/attachments.js";
import {
  enrichCompanyLogo,
  enrichContactAvatar,
  lowercaseEmails,
} from "../behaviors.js";

function parseJsonParam<T>(value: string | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new HTTPException(400, { message: "Invalid query parameter" });
  }
}

function attachmentPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) =>
      item && typeof item === "object" ? (item as any).path : null,
    )
    .filter((path): path is string => typeof path === "string" && path !== "");
}

async function cleanupAttachments(
  previous: Record<string, unknown>,
  next: Record<string, unknown> | null,
): Promise<void> {
  const previousPaths = attachmentPaths(previous.attachments);
  const nextPaths = new Set(attachmentPaths(next?.attachments));
  const removed = previousPaths.filter((path) => !nextPaths.has(path));
  const organizationId = previous.organization_id;
  if (typeof organizationId === "number") {
    await deleteOwnedFiles(removed, organizationId);
  }
}

async function bumpContactLastSeen(
  row: Record<string, unknown>,
): Promise<void> {
  if (row.contact_id == null || row.date == null) return;
  await query(
    `update public.contacts set last_seen = $1
     where id = $2 and organization_id = $3 and (last_seen is null or last_seen < $1)`,
    [row.date, row.contact_id, row.organization_id],
  );
}

function writeContext(c: any): WriteContext {
  const sale = c.get("sale");
  return {
    saleId: sale.id,
    organizationId: sale.organization_id,
    viewer: viewerOf(sale),
  };
}

const HOOKS: Record<string, ResourceHooks> = {
  contacts: {
    beforeCreate: async (data) => {
      lowercaseEmails(data);
      await enrichContactAvatar(data);
      return data;
    },
    beforeUpdate: async (_id, data) => {
      lowercaseEmails(data);
      await enrichContactAvatar(data);
      return data;
    },
  },
  companies: {
    beforeCreate: async (data) => {
      await enrichCompanyLogo(data);
      return data;
    },
    beforeUpdate: async (_id, data) => {
      await enrichCompanyLogo(data);
      return data;
    },
  },
  deals: {
    beforeCreate: async (data, ctx) => {
      await assertStageGate(data, ctx.organizationId);
      return data;
    },
    beforeUpdate: async (_id, data, previous, ctx) => {
      assertMayChangeConfidentiality(data, previous, ctx);
      if (data.stage !== undefined && data.stage !== previous.stage) {
        await assertStageGate({ ...previous, ...data }, ctx.organizationId);
      }
      return data;
    },
  },
  contact_notes: {
    afterCreate: async (row) => {
      await bumpContactLastSeen(row);
    },
    afterUpdate: async (row, previous) => {
      await cleanupAttachments(previous, row);
    },
    beforeDelete: async (row) => {
      await cleanupAttachments(row, null);
    },
  },
  deal_notes: {
    beforeCreate: async (data, ctx) => {
      // A deal that is missing, foreign or hidden from the caller is rejected the
      // same way, so a hidden deal cannot be told apart from an absent one.
      try {
        await getRecord(
          "deals",
          String(data.deal_id),
          ctx.organizationId,
          ctx.viewer,
        );
      } catch {
        throw new HTTPException(400, { message: "Invalid deal_id reference" });
      }
      return data;
    },
    afterUpdate: async (row, previous) => {
      await cleanupAttachments(previous, row);
    },
    beforeDelete: async (row) => {
      await cleanupAttachments(row, null);
    },
  },
};

// Resources whose writes are only allowed through dedicated routes.
const READ_ONLY = new Set(["activity_log", "sales"]);
const NO_CREATE_DELETE = new Set<string>();

function assertWritable(resource: string): void {
  if (READ_ONLY.has(resource)) {
    throw new HTTPException(405, {
      message: `Resource ${resource} is read-only on this endpoint`,
    });
  }
}

export const dataRoutes = new Hono();

// Per-organization configuration (stored on organizations.config). Registered
// before the generic /:resource routes so it is not treated as a table. The id
// is ignored; the caller's organization determines the row.
dataRoutes.get("/configuration/:id", async (c) => {
  const orgId = c.get("sale").organization_id;
  const { rows } = await query<{ config: unknown }>(
    "select config from public.organizations where id = $1",
    [orgId],
  );
  return c.json({
    id: 1,
    config: await signReferences(rows[0]?.config ?? {}, orgId),
  });
});

dataRoutes.put("/configuration/:id", async (c) => {
  // Org-wide settings (branding, deal stages, task types): admins only.
  requireAdmin(c);
  const orgId = c.get("sale").organization_id;
  const body = await c.req.json<{ config?: unknown }>();
  const config = canonicalizeReferences(body.config ?? {});
  await assertReferencesOwned(config, orgId);
  const { rows } = await query<{ config: unknown }>(
    "update public.organizations set config = $1 where id = $2 returning config",
    [config, orgId],
  );
  return c.json({
    id: 1,
    config: await signReferences(rows[0]?.config ?? {}, orgId),
  });
});

dataRoutes.get("/:resource", async (c) => {
  const resource = c.req.param("resource");
  const filter = parseJsonParam<Record<string, unknown>>(
    c.req.query("filter"),
    {},
  );
  const sort = parseJsonParam<[string, string] | undefined>(
    c.req.query("sort"),
    undefined,
  );
  const range = parseJsonParam<[number, number] | undefined>(
    c.req.query("range"),
    undefined,
  );

  const orgId = c.get("sale").organization_id;
  const result = await listRecords(
    resource,
    { filter, sort, range },
    orgId,
    viewerOf(c.get("sale")),
  );
  const rangeEnd = Math.max(result.start, result.end);
  c.header(
    "Content-Range",
    `${resource} ${result.start}-${rangeEnd}/${result.total}`,
  );
  const rows =
    resource === "companies"
      ? await scopeDealCounts(result.rows, orgId, viewerOf(c.get("sale")))
      : result.rows;
  return c.json(await signReferences(rows, orgId));
});

dataRoutes.get("/:resource/:id", async (c) => {
  const orgId = c.get("sale").organization_id;
  const row = await getRecord(
    c.req.param("resource"),
    c.req.param("id"),
    orgId,
    viewerOf(c.get("sale")),
  );
  const scoped =
    c.req.param("resource") === "companies"
      ? await scopeDealCounts(row, orgId, viewerOf(c.get("sale")))
      : row;
  return c.json(await signReferences(scoped, orgId));
});

dataRoutes.post("/:resource", async (c) => {
  const resource = c.req.param("resource");
  assertWritable(resource);
  if (NO_CREATE_DELETE.has(resource)) {
    throw new HTTPException(405, { message: "Create not allowed" });
  }
  const ctx: WriteContext = writeContext(c);
  const body = canonicalizeReferences(await c.req.json());
  await assertReferencesOwned(body, ctx.organizationId);
  const row = await createRecord(resource, body, ctx, HOOKS[resource]);
  await recordAudit({
    organizationId: ctx.organizationId,
    actorSaleId: ctx.saleId,
    action: "create",
    resource,
    recordId: row.id as number,
  });
  return c.json(await signReferences(row, ctx.organizationId), 201);
});

dataRoutes.put("/:resource/:id", async (c) => {
  const resource = c.req.param("resource");
  assertWritable(resource);
  const ctx: WriteContext = writeContext(c);
  const body = canonicalizeReferences(await c.req.json());
  await assertReferencesOwned(body, ctx.organizationId);
  const row = await updateRecord(
    resource,
    c.req.param("id"),
    body,
    ctx,
    HOOKS[resource],
  );
  await recordAudit({
    organizationId: ctx.organizationId,
    actorSaleId: ctx.saleId,
    action: "update",
    resource,
    recordId: c.req.param("id"),
    detail: { fields: Object.keys(body) },
  });
  return c.json(await signReferences(row, ctx.organizationId));
});

dataRoutes.delete("/:resource/:id", async (c) => {
  const resource = c.req.param("resource");
  assertWritable(resource);
  if (NO_CREATE_DELETE.has(resource)) {
    throw new HTTPException(405, { message: "Delete not allowed" });
  }
  const ctx: WriteContext = writeContext(c);
  const row = await deleteRecord(
    resource,
    c.req.param("id"),
    ctx,
    HOOKS[resource],
  );
  await recordAudit({
    organizationId: ctx.organizationId,
    actorSaleId: ctx.saleId,
    action: "delete",
    resource,
    recordId: c.req.param("id"),
  });
  return c.json(row);
});
