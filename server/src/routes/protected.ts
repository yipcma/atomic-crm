import { Hono, type Context } from "hono";
import { viewerOf } from "../rest/visibility.js";
import { listAudit, recordAudit } from "../services/audit.js";
import {
  assertReferencesOwned,
  canonicalizeReferences,
  signStoredReference,
} from "../services/attachments.js";
import { HTTPException } from "hono/http-exception";
import { query } from "../db.js";
import { requireAdmin } from "../auth/middleware.js";
import { isRole, type Role } from "../auth/permissions.js";
import { signInviteToken, signSignupInviteToken } from "../auth/jwt.js";
import {
  createSalesUser,
  deleteSalesUser,
  saleUserId,
  updateSalesUser,
  type SaleRow,
} from "../services/salesUser.js";
import { isEmailEnabled, sendPasswordResetEmail } from "../email.js";
import { missionOverview } from "../services/missionOverview.js";
import { dataRoutes } from "./data.js";
import {
  DEFAULT_MAX_RESULTS,
  SEARCH_RESOURCES,
  globalSearch,
  type SearchResourceName,
} from "../services/globalSearch.js";

function assertValidRole(role: unknown): void {
  if (role !== undefined && !isRole(role)) {
    throw new HTTPException(400, { message: "Unknown role" });
  }
}

async function ownedAvatar(avatar: unknown, organizationId: number) {
  const canonical = canonicalizeReferences(avatar);
  await assertReferencesOwned(canonical, organizationId);
  return canonical;
}

function cleanPillars(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw new HTTPException(400, { message: "pillars must be a list of text" });
  }
  return [...new Set(value.map((v: string) => v.trim()).filter(Boolean))];
}

async function audit(
  c: Context,
  action: string,
  recordId: string | number,
  detail: Record<string, unknown> = {},
): Promise<void> {
  const sale = c.get("sale");
  await recordAudit({
    organizationId: sale.organization_id,
    actorSaleId: sale.id,
    action,
    resource: "sales",
    recordId,
    detail,
  });
}

function identityFrom(sale: SaleRow, superAdmin: boolean) {
  const avatar =
    sale.avatar && typeof sale.avatar === "object"
      ? signStoredReference((sale.avatar as { src?: string }).src)
      : undefined;
  return {
    id: sale.id,
    fullName: `${sale.first_name} ${sale.last_name}`,
    avatar,
    administrator: sale.administrator,
    role: sale.role,
    super_admin: superAdmin,
  };
}

// All routes here run behind requireAuth (mounted in index.ts).
export const protectedRoutes = new Hono();

protectedRoutes.get("/auth/identity", async (c) => {
  const saleId = c.get("sale").id;
  const { rows } = await query<SaleRow>(
    "select * from public.sales where id = $1",
    [saleId],
  );
  if (!rows[0]) {
    throw new HTTPException(404, { message: "Account not found" });
  }
  return c.json(identityFrom(rows[0], c.get("sale").superAdmin));
});

// Admin-only change history, newest first. `before` pages by entry id.
protectedRoutes.get("/audit_log", async (c) => {
  requireAdmin(c);
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 200);
  const before = Number(c.req.query("before")) || undefined;
  const rows = await listAudit(c.get("sale").organization_id, limit, before);
  return c.json({ data: rows });
});

// Create an account manager (formerly the "users" edge function, POST).
protectedRoutes.post("/users", async (c) => {
  requireAdmin(c);
  const body = await c.req.json<{
    email: string;
    first_name: string;
    last_name: string;
    administrator?: boolean;
    role?: Role;
    disabled?: boolean;
    pillars?: string[];
    avatar?: unknown;
    password?: string;
  }>();
  assertValidRole(body.role);

  const { sale } = await createSalesUser({
    email: body.email,
    first_name: body.first_name,
    last_name: body.last_name,
    administrator: body.administrator ?? false,
    role: body.role,
    disabled: body.disabled ?? false,
    pillars: cleanPillars(body.pillars),
    avatar: await ownedAvatar(body.avatar, c.get("sale").organization_id),
    password: body.password,
    organizationId: c.get("sale").organization_id,
  });

  // The new user has no usable password yet; they set one via this invite token.
  const inviteToken = await signInviteToken(sale.user_id);
  await audit(c, "user.create", sale.id, { role: body.role ?? "contributor" });
  return c.json({ data: sale, invite_token: inviteToken }, 201);
});

// Generate a generic, shareable self-registration invite link (admin only).
protectedRoutes.post("/users/generic-invite", async (c) => {
  requireAdmin(c);
  const inviteToken = await signSignupInviteToken(
    c.get("sale").organization_id,
  );
  return c.json({ invite_token: inviteToken });
});

// Delete an account manager (admin only). Owned records are kept but unassigned.
protectedRoutes.delete("/users/:id", async (c) => {
  requireAdmin(c);
  const sale = c.get("sale");
  await deleteSalesUser(c.req.param("id"), sale.id, sale.organization_id);
  await audit(c, "user.delete", c.req.param("id"));
  return c.json({ data: { id: c.req.param("id") } });
});

// Update an account manager (formerly the "users" edge function, PATCH).
protectedRoutes.patch("/users", async (c) => {
  requireAdmin(c);
  const body = await c.req.json<{
    sales_id: string | number;
    email?: string;
    first_name?: string;
    last_name?: string;
    administrator?: boolean;
    role?: Role;
    disabled?: boolean;
    pillars?: string[];
    avatar?: unknown;
  }>();
  assertValidRole(body.role);

  const sale = await updateSalesUser(
    String(body.sales_id),
    {
      email: body.email,
      first_name: body.first_name,
      last_name: body.last_name,
      administrator: body.administrator,
      role: body.role,
      disabled: body.disabled,
      pillars: cleanPillars(body.pillars),
      avatar: await ownedAvatar(body.avatar, c.get("sale").organization_id),
    },
    c.get("sale").organization_id,
  );

  await audit(c, "user.update", body.sales_id, {
    fields: Object.keys(body).filter((key) => key !== "sales_id"),
    role: body.role,
    disabled: body.disabled,
  });
  return c.json({ data: sale });
});

// Reset a password (self-service, or admin for anyone). Emails a reset link when
// email is configured; otherwise returns the token so the UI can show a link.
protectedRoutes.patch("/update_password", async (c) => {
  const { sales_id } = await c.req.json<{ sales_id: string | number }>();
  const targetId = String(sales_id);
  const current = c.get("sale");
  if (!current.administrator && String(current.id) !== targetId) {
    throw new HTTPException(403, {
      message: "You can only reset your own password",
    });
  }
  const userId = await saleUserId(targetId, current.organization_id);
  const inviteToken = await signInviteToken(userId);
  await audit(c, "user.password_reset", targetId);

  if (isEmailEnabled()) {
    const { rows } = await query<{ email: string }>(
      "select email from public.sales where id = $1 and organization_id = $2",
      [targetId, current.organization_id],
    );
    const email = rows[0]?.email;
    if (email) {
      try {
        await sendPasswordResetEmail(email, inviteToken);
        return c.json({ data: true, emailed: true });
      } catch (error) {
        console.error("password reset email failed:", error);
      }
    }
  }
  return c.json({ data: true, emailed: false, invite_token: inviteToken });
});

// Search the caller's organization (formerly the "global_search" SQL function).
protectedRoutes.get("/global_search", async (c) => {
  const text = (c.req.query("q") ?? "").slice(0, 200);
  const requested = c.req.query("resources");
  const resources = requested
    ? (requested.split(",").filter(Boolean) as SearchResourceName[])
    : [...SEARCH_RESOURCES];
  if (resources.some((r) => !SEARCH_RESOURCES.includes(r))) {
    throw new HTTPException(400, { message: "Unknown search resource" });
  }
  const max = Number(c.req.query("max") ?? DEFAULT_MAX_RESULTS);
  if (!Number.isFinite(max)) {
    throw new HTTPException(400, { message: "Invalid max" });
  }
  const results = await globalSearch(
    c.get("sale").organization_id,
    text,
    resources,
    max,
    viewerOf(c.get("sale")),
  );
  return c.json(results);
});

protectedRoutes.get("/mission_overview", async (c) => {
  const sale = c.get("sale");
  return c.json(await missionOverview(sale.organization_id, viewerOf(sale)));
});

// Merge two contacts (formerly the "merge_contacts" edge function).
protectedRoutes.post("/merge_contacts", async (c) => {
  const { loserId, winnerId } = await c.req.json<{
    loserId: number;
    winnerId: number;
  }>();
  if (loserId == null || winnerId == null) {
    throw new HTTPException(400, {
      message: "loserId and winnerId are required",
    });
  }
  // Ensure both contacts belong to the caller's organization before merging.
  const orgId = c.get("sale").organization_id;
  const { rows } = await query<{ count: number }>(
    "select count(*)::int as count from public.contacts where id = any($1) and organization_id = $2",
    [[loserId, winnerId], orgId],
  );
  if ((rows[0]?.count ?? 0) !== 2) {
    throw new HTTPException(404, { message: "Contact not found" });
  }
  await query("select public.merge_contacts($1, $2)", [loserId, winnerId]);
  return c.json({ success: true, winnerId });
});

// Generic resource CRUD is registered last so its /:resource catch-all does
// not shadow the specific routes above.
protectedRoutes.route("/", dataRoutes);
