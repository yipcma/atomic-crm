import { createHmac, timingSafeEqual } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { query } from "../db.js";
import { env } from "../env.js";
import { deleteFiles } from "../storage.js";

const PREFIX = "/storage/attachments/";
// A stored reference: the canonical path, optionally with a signature query.
const REFERENCE = /^\/storage\/attachments\/([A-Za-z0-9._-]+)(\?.*)?$/;

// Separate key from the JWT one, derived from it, so a signed link can never be
// replayed as anything else.
const key = createHmac("sha256", env.jwtSecret)
  .update("attachments-v1")
  .digest();

const sign = (name: string, exp: number): string =>
  createHmac("sha256", key).update(`${name}.${exp}`).digest("base64url");

export function signedUrl(name: string): string {
  const exp = Math.floor(Date.now() / 1000) + env.attachmentUrlTtlSeconds;
  return `${PREFIX}${name}?exp=${exp}&sig=${sign(name, exp)}`;
}

export function hasValidSignature(
  name: string,
  exp: string | undefined,
  sig: string | undefined,
): boolean {
  const expiry = Number(exp);
  if (!sig || !Number.isInteger(expiry) || expiry < Date.now() / 1000) {
    return false;
  }
  const expected = Buffer.from(sign(name, expiry));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// Rebuilds `value` with every attachment reference (any string that is a
// /storage/attachments/ path, whether in `src` or a bare config value) passed
// through `replace`. Everything else is returned as is.
function mapReferences(
  value: unknown,
  replace: (name: string, original: string) => string,
): unknown {
  if (typeof value === "string") {
    const match = REFERENCE.exec(value);
    return match ? replace(match[1], value) : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => mapReferences(item, replace));
  }
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, mapReferences(v, replace)]),
    );
  }
  return value;
}

export function referencedNames(value: unknown): string[] {
  const names = new Set<string>();
  mapReferences(value, (name, original) => {
    names.add(name);
    return original;
  });
  return [...names];
}

// What is stored: the bare path. A client that round-trips a record it read
// (which carried signed links) must not persist the signature.
export function canonicalizeReferences<T>(value: T): T {
  return mapReferences(value, (name) => `${PREFIX}${name}`) as T;
}

// For values read from the caller's own row, where ownership was already
// enforced at write time. Skips the lookup the async variant does.
export function signStoredReference(
  src: string | undefined,
): string | undefined {
  if (!src) return src;
  const match = REFERENCE.exec(src);
  return match ? signedUrl(match[1]) : src;
}

async function ownedNames(
  names: string[],
  organizationId: number,
): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  const { rows } = await query<{ name: string }>(
    "select name from public.attachments where organization_id = $1 and name = any($2)",
    [organizationId, names],
  );
  return new Set(rows.map((row) => row.name));
}

// Signs the references the organization owns. A reference to anyone else's file
// is left bare, so it fails to load instead of being vouched for.
export async function signReferences<T>(
  value: T,
  organizationId: number,
): Promise<T> {
  const owned = await ownedNames(referencedNames(value), organizationId);
  if (owned.size === 0) return value;
  return mapReferences(value, (name, original) =>
    owned.has(name) ? signedUrl(name) : original,
  ) as T;
}

// Writes may only point at files the organization uploaded; otherwise a user
// could attach (and later delete) another tenant's file by guessing its name.
export async function assertReferencesOwned(
  value: unknown,
  organizationId: number,
): Promise<void> {
  const names = new Set(referencedNames(value));
  // Notes also carry the bare file name in `path`, which cleanup later deletes.
  const attachments = (value as { attachments?: unknown } | null)?.attachments;
  if (Array.isArray(attachments)) {
    for (const item of attachments) {
      const path = (item as { path?: unknown } | null)?.path;
      if (typeof path === "string" && path !== "") names.add(path);
    }
  }
  await assertNamesOwned([...names], organizationId);
}

async function assertNamesOwned(
  names: string[],
  organizationId: number,
): Promise<void> {
  const owned = await ownedNames(names, organizationId);
  if (names.some((name) => !owned.has(name))) {
    throw new HTTPException(400, { message: "Unknown attachment" });
  }
}

export async function registerAttachment(
  name: string,
  organizationId: number,
  saleId: number,
): Promise<void> {
  await query(
    "insert into public.attachments (name, organization_id, uploaded_by) values ($1, $2, $3)",
    [name, organizationId, saleId],
  );
}

export async function attachmentOrganization(
  name: string,
): Promise<number | null> {
  const { rows } = await query<{ organization_id: number }>(
    "select organization_id from public.attachments where name = $1",
    [name],
  );
  return rows[0]?.organization_id ?? null;
}

// Deletes only files the organization owns, so a forged `path` in a note cannot
// remove another tenant's file.
export async function deleteOwnedFiles(
  names: string[],
  organizationId: number,
): Promise<void> {
  if (names.length === 0) return;
  const { rows } = await query<{ name: string }>(
    "delete from public.attachments where organization_id = $1 and name = any($2) returning name",
    [organizationId, names],
  );
  await deleteFiles(rows.map((row) => row.name));
}
