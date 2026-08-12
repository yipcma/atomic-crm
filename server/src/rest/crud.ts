import { HTTPException } from "hono/http-exception";
import { query, withTransaction, type PoolClient } from "../db.js";
import { getColumn, getColumns, hasColumn } from "../columns.js";
import { buildOrderBy, buildWhere } from "./filter.js";
import { getResource } from "./resources.js";

export interface WriteContext {
  saleId: number;
  organizationId: number;
}

// Array columns holding foreign ids. Postgres has no per-element foreign key,
// so the composite FKs in migration 0006 cannot cover these -- they are checked
// here instead. table -> column -> parent table.
const ARRAY_RELATIONS: Record<string, Record<string, string>> = {
  contacts: { tags: "tags" },
  deals: { contact_ids: "contacts" },
  contact_notes: { mentions: "sales" },
  deal_notes: { mentions: "sales" },
  tasks: { mentions: "sales" },
};

// Reject, rather than silently filtering, so a data-loss bug stays
// distinguishable from an attack.
async function assertArrayRefsInOrg(
  table: string,
  data: Record<string, unknown>,
  organizationId: number,
  client: PoolClient | null = null,
): Promise<void> {
  const relations = ARRAY_RELATIONS[table];
  if (!relations) return;

  for (const [column, parent] of Object.entries(relations)) {
    const ids = data[column];
    if (!Array.isArray(ids) || ids.length === 0) continue;

    const unique = [...new Set(ids)];
    const sql =
      `select count(*)::int as count from ${quoteIdent(parent)}` +
      ` where id = any($1::bigint[]) and organization_id = $2`;
    const params = [unique, organizationId];
    const result = client
      ? await client.query<{ count: number }>(sql, params)
      : await query<{ count: number }>(sql, params);

    if ((result.rows[0]?.count ?? 0) !== unique.length) {
      throw new HTTPException(400, {
        message: `Invalid ${column} reference`,
      });
    }
  }
}

export interface ResourceHooks {
  beforeCreate?(
    data: Record<string, unknown>,
    ctx: WriteContext,
  ): Promise<Record<string, unknown>> | Record<string, unknown>;
  beforeUpdate?(
    id: string,
    data: Record<string, unknown>,
    previous: Record<string, unknown>,
    ctx: WriteContext,
  ): Promise<Record<string, unknown>> | Record<string, unknown>;
  afterCreate?(row: Record<string, unknown>, ctx: WriteContext): Promise<void>;
  afterUpdate?(
    row: Record<string, unknown>,
    previous: Record<string, unknown>,
    ctx: WriteContext,
  ): Promise<void>;
  beforeDelete?(row: Record<string, unknown>, ctx: WriteContext): Promise<void>;
}

function resourceOrThrow(resource: string) {
  const def = getResource(resource);
  if (!def) {
    throw new HTTPException(404, { message: `Unknown resource: ${resource}` });
  }
  return def;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

// Serialize a value for its column type. node-pg maps JS arrays to SQL arrays
// and JS objects to JSON, so scalar json(b) columns fed an array/object must be
// stringified, and json(b)[] columns need each element stringified + a cast.
function encodeColumn(
  table: string,
  key: string,
  raw: unknown,
  index: number,
): { placeholder: string; value: unknown } {
  const meta = getColumn(table, key);
  if (raw === null || raw === undefined) {
    return { placeholder: `$${index}`, value: null };
  }
  if (meta?.isJsonArray) {
    const arr = Array.isArray(raw) ? raw : [raw];
    return {
      placeholder: `$${index}::jsonb[]`,
      value: arr.map((entry) => JSON.stringify(entry)),
    };
  }
  if (meta?.isJson) {
    return {
      placeholder: `$${index}::${meta.udtName}`,
      value: JSON.stringify(raw),
    };
  }
  if (meta?.isBigintArray) {
    return {
      placeholder: `$${index}::bigint[]`,
      value: Array.isArray(raw) ? raw : [raw],
    };
  }
  return { placeholder: `$${index}`, value: raw };
}

// Keep only keys that are real columns of the write table.
function pickWritable(
  table: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const columns = getColumns(table);
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (columns.has(key)) result[key] = value;
  }
  return result;
}

export interface ListQuery {
  filter?: Record<string, unknown>;
  sort?: [string, string];
  range?: [number, number];
}

export interface ListResult {
  rows: Record<string, unknown>[];
  total: number;
  start: number;
  end: number;
}

/**
 * Column list for a LIST query, omitting the resource's listExclude columns.
 *
 * Intersected with the live catalog so a stale entry in listExclude can never
 * produce invalid SQL, and falls back to `*` when nothing is excluded.
 */
const MAX_DISTINCT_COLUMNS = 5;
const MAX_DISTINCT_VALUES = 1000;

function listSelect(readSource: string, exclude?: string[]): string {
  if (!exclude?.length) return "*";
  const available = [...getColumns(readSource).keys()];
  const kept = available.filter((column) => !exclude.includes(column));
  // If the catalog is empty or every column was excluded, `*` is the safe
  // answer rather than emitting `select  from`.
  if (kept.length === 0 || kept.length === available.length) return "*";
  return kept.map(quoteIdent).join(", ");
}

export async function listRecords(
  resource: string,
  { filter, sort, range }: ListQuery,
  organizationId: number,
): Promise<ListResult> {
  const { readSource, listExclude } = resourceOrThrow(resource);
  const where = buildWhere(readSource, filter);
  const orderBy = buildOrderBy(readSource, sort);
  const selectList = listSelect(readSource, listExclude);

  // Tenant isolation: constrain to the caller's organization. Unconditional by
  // design — assertTenantScoped() proves at boot that every exposed source has
  // the column, so a missing one is a crash, not a silent cross-tenant leak.
  const params = [...where.params];
  params.push(organizationId);
  const cond = `${quoteIdent("organization_id")} = $${params.length}`;
  const clause = where.clause ? `${where.clause} AND ${cond}` : `WHERE ${cond}`;

  const start = range?.[0] ?? 0;
  const end = range?.[1] ?? start + 24;
  const limit = Math.max(0, end - start + 1);

  const countResult = await query<{ count: number }>(
    `select count(*)::int as count from ${quoteIdent(readSource)} ${clause}`,
    params,
  );
  const total = countResult.rows[0]?.count ?? 0;

  const dataResult = await query(
    `select ${selectList} from ${quoteIdent(readSource)} ${clause} ${orderBy} limit ${limit} offset ${start}`,
    params,
  );

  return {
    rows: dataResult.rows,
    total,
    start,
    end: start + dataResult.rows.length - 1,
  };
}

/**
 * Distinct non-null values of one or more columns, scoped to the caller's org.
 *
 * Exists so a caller that only needs "which values are in use" (the settings
 * screen validating that a deal stage can be removed) does not have to page
 * through every row to find out. Bounding that page count is not an option
 * there: a truncated answer would report a value as unused and let an admin
 * delete a stage that rows beyond the page still reference.
 */
export async function distinctValues(
  resource: string,
  columns: string[],
  organizationId: number,
): Promise<Record<string, unknown[]>> {
  const { readSource } = resourceOrThrow(resource);
  if (columns.length === 0 || columns.length > MAX_DISTINCT_COLUMNS) {
    throw new HTTPException(400, {
      message: `Request between 1 and ${MAX_DISTINCT_COLUMNS} columns`,
    });
  }
  for (const column of columns) {
    if (!hasColumn(readSource, column)) {
      throw new HTTPException(400, {
        message: `Unknown column: ${column}`,
      });
    }
  }

  const entries = await Promise.all(
    columns.map(async (column) => {
      const col = quoteIdent(column);
      // The cap keeps a high-cardinality column (free text) from turning this
      // into the very unbounded read it was added to remove.
      const result = await query<Record<string, unknown>>(
        `select distinct ${col} as value from ${quoteIdent(readSource)}
         where ${quoteIdent("organization_id")} = $1 and ${col} is not null
         order by 1 limit ${MAX_DISTINCT_VALUES}`,
        [organizationId],
      );
      return [column, result.rows.map((row) => row.value)] as const;
    }),
  );

  return Object.fromEntries(entries);
}

export async function getRecord(
  resource: string,
  id: string,
  organizationId: number,
): Promise<Record<string, unknown>> {
  const { readSource } = resourceOrThrow(resource);
  const params: unknown[] = [id, organizationId];
  const sql =
    `select * from ${quoteIdent(readSource)}` +
    ` where id = $1 and ${quoteIdent("organization_id")} = $2`;
  const { rows } = await query(sql, params);
  if (!rows[0]) {
    throw new HTTPException(404, { message: "Record not found" });
  }
  return rows[0];
}

async function reload(
  client: PoolClient | null,
  readSource: string,
  id: unknown,
  organizationId: number,
): Promise<Record<string, unknown>> {
  const params: unknown[] = [id, organizationId];
  const sql =
    `select * from ${quoteIdent(readSource)}` +
    ` where id = $1 and ${quoteIdent("organization_id")} = $2`;
  const result = client
    ? await client.query(sql, params)
    : await query(sql, params);
  return result.rows[0];
}

export async function createRecord(
  resource: string,
  input: Record<string, unknown>,
  ctx: WriteContext,
  hooks: ResourceHooks = {},
): Promise<Record<string, unknown>> {
  const { table, readSource } = resourceOrThrow(resource);

  let data = { ...input };
  // Default sales_id to the current user when the table tracks ownership.
  if (getColumns(table).has("sales_id") && data.sales_id == null) {
    data.sales_id = ctx.saleId;
  }
  if (hooks.beforeCreate) data = await hooks.beforeCreate(data, ctx);
  // Force the tenant: never trust a client-supplied organization_id.
  data.organization_id = ctx.organizationId;

  const writable = pickWritable(table, data);
  const keys = Object.keys(writable);
  if (keys.length === 0) {
    throw new HTTPException(400, { message: "No writable fields provided" });
  }
  const cols = keys.map(quoteIdent).join(", ");
  const placeholders: string[] = [];
  const values: unknown[] = [];
  keys.forEach((key) => {
    const encoded = encodeColumn(table, key, writable[key], values.length + 1);
    placeholders.push(encoded.placeholder);
    values.push(encoded.value);
  });

  return withTransaction(async (client) => {
    await assertArrayRefsInOrg(table, writable, ctx.organizationId, client);
    const inserted = await client.query(
      `insert into ${quoteIdent(table)} (${cols}) values (${placeholders.join(", ")}) returning id`,
      values,
    );
    const id = inserted.rows[0]?.id;
    const row = await reload(client, readSource, id, ctx.organizationId);
    if (hooks.afterCreate) await hooks.afterCreate(row, ctx);
    return row;
  });
}

export async function updateRecord(
  resource: string,
  id: string,
  input: Record<string, unknown>,
  ctx: WriteContext,
  hooks: ResourceHooks = {},
): Promise<Record<string, unknown>> {
  const { table, readSource } = resourceOrThrow(resource);

  const previous = await getRecord(resource, id, ctx.organizationId);
  let data = { ...input };
  if (hooks.beforeUpdate) {
    data = await hooks.beforeUpdate(id, data, previous, ctx);
  }

  const writable = pickWritable(table, data);
  delete writable.id;
  // Never let a client move a record to another tenant.
  delete writable.organization_id;
  const keys = Object.keys(writable);

  return withTransaction(async (client) => {
    await assertArrayRefsInOrg(table, writable, ctx.organizationId, client);
    if (keys.length > 0) {
      const assignments: string[] = [];
      const values: unknown[] = [];
      keys.forEach((key) => {
        const encoded = encodeColumn(
          table,
          key,
          writable[key],
          values.length + 1,
        );
        assignments.push(`${quoteIdent(key)} = ${encoded.placeholder}`);
        values.push(encoded.value);
      });
      values.push(id);
      let whereSql = `where id = $${values.length}`;
      values.push(ctx.organizationId);
      whereSql += ` and ${quoteIdent("organization_id")} = $${values.length}`;
      await client.query(
        `update ${quoteIdent(table)} set ${assignments.join(", ")} ${whereSql}`,
        values,
      );
    }
    const row = await reload(client, readSource, id, ctx.organizationId);
    if (hooks.afterUpdate) await hooks.afterUpdate(row, previous, ctx);
    return row;
  });
}

/** Rows of `readSource` matching a set of ids, scoped to the tenant. */
async function reloadMany(
  client: PoolClient,
  readSource: string,
  ids: readonly unknown[],
  organizationId: number,
): Promise<Record<string, unknown>[]> {
  const { rows } = await client.query(
    `select * from ${quoteIdent(readSource)}` +
      ` where id = any($1) and ${quoteIdent("organization_id")} = $2`,
    [ids, organizationId],
  );
  return rows;
}

/**
 * Applies one patch to many records in a single statement.
 *
 * The client used to fan this out into one HTTP request -- and one transaction
 * -- per id, so tagging 200 contacts meant 200 round trips. The query count
 * here is constant regardless of how many ids are passed: the per-row
 * afterUpdate hooks are fed from two set-based selects rather than a read per
 * row.
 */
export async function updateManyRecords(
  resource: string,
  ids: readonly string[],
  input: Record<string, unknown>,
  ctx: WriteContext,
  hooks: ResourceHooks = {},
): Promise<unknown[]> {
  const { table, readSource } = resourceOrThrow(resource);
  if (ids.length === 0) return [];

  let data = { ...input };
  if (hooks.beforeUpdate) {
    // Every beforeUpdate here transforms only the shared payload (they take the
    // id but ignore it), so running it once is faithful and avoids N calls to
    // the avatar/logo enrichment services.
    data = await hooks.beforeUpdate(ids[0], data, {}, ctx);
  }

  const writable = pickWritable(table, data);
  delete writable.id;
  // Never let a client move records to another tenant.
  delete writable.organization_id;
  const keys = Object.keys(writable);
  if (keys.length === 0) return [];

  return withTransaction(async (client) => {
    await assertArrayRefsInOrg(table, writable, ctx.organizationId, client);

    const previous = hooks.afterUpdate
      ? await reloadMany(client, readSource, ids, ctx.organizationId)
      : [];

    const assignments: string[] = [];
    const values: unknown[] = [];
    keys.forEach((key) => {
      const encoded = encodeColumn(
        table,
        key,
        writable[key],
        values.length + 1,
      );
      assignments.push(`${quoteIdent(key)} = ${encoded.placeholder}`);
      values.push(encoded.value);
    });
    values.push(ids);
    values.push(ctx.organizationId);

    const { rows } = await client.query<{ id: unknown }>(
      `update ${quoteIdent(table)} set ${assignments.join(", ")}` +
        ` where id = any($${values.length - 1})` +
        ` and ${quoteIdent("organization_id")} = $${values.length}` +
        ` returning id`,
      values,
    );

    if (hooks.afterUpdate) {
      const updated = await reloadMany(
        client,
        readSource,
        ids,
        ctx.organizationId,
      );
      const previousById = new Map(previous.map((row) => [row.id, row]));
      for (const row of updated) {
        await hooks.afterUpdate(row, previousById.get(row.id) ?? {}, ctx);
      }
    }

    return rows.map((row) => row.id);
  });
}

/** Deletes many records in a single statement, tenant-scoped. */
export async function deleteManyRecords(
  resource: string,
  ids: readonly string[],
  ctx: WriteContext,
  hooks: ResourceHooks = {},
): Promise<unknown[]> {
  const { table } = resourceOrThrow(resource);
  if (ids.length === 0) return [];

  return withTransaction(async (client) => {
    // beforeDelete releases attachments from disk, so it has to see each row.
    if (hooks.beforeDelete) {
      const rows = await reloadMany(client, table, ids, ctx.organizationId);
      for (const row of rows) {
        await hooks.beforeDelete(row, ctx);
      }
    }

    const { rows } = await client.query<{ id: unknown }>(
      `delete from ${quoteIdent(table)}` +
        ` where id = any($1) and ${quoteIdent("organization_id")} = $2` +
        ` returning id`,
      [ids, ctx.organizationId],
    );
    return rows.map((row) => row.id);
  });
}

export async function deleteRecord(
  resource: string,
  id: string,
  ctx: WriteContext,
  hooks: ResourceHooks = {},
): Promise<Record<string, unknown>> {
  const { table } = resourceOrThrow(resource);
  const previous = await getRecord(resource, id, ctx.organizationId);
  if (hooks.beforeDelete) await hooks.beforeDelete(previous, ctx);
  const params: unknown[] = [id, ctx.organizationId];
  const sql =
    `delete from ${quoteIdent(table)}` +
    ` where id = $1 and ${quoteIdent("organization_id")} = $2`;
  await query(sql, params);
  return previous;
}
