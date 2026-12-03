import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { query } from "../db.js";
import { isSuperAdmin } from "../env.js";
import { verifyAccessToken } from "./jwt.js";
import type { CurrentSale } from "./context.js";
import { requireCapability, type Role } from "./permissions.js";

interface SaleRow {
  id: number;
  administrator: boolean;
  role: Role;
  disabled: boolean;
  organization_id: number;
  email: string;
  org_disabled: boolean;
  credential_version: number;
  pillars: string[];
}

// Re-exported for the many call sites that already import it from here.
export { isSuperAdmin };

async function loadSale(userId: string): Promise<SaleRow | undefined> {
  const { rows } = await query<SaleRow>(
    `select s.id, s.administrator, s.role, s.disabled, s.organization_id, s.email,
            o.disabled as org_disabled, u.credential_version, s.pillars
     from public.sales s
     join public.organizations o on o.id = s.organization_id
     join public.users u on u.id = s.user_id
     where s.user_id = $1`,
    [userId],
  );
  return rows[0];
}

// Authenticates the request from the Bearer token and loads the current sale.
export async function authenticate(c: Context): Promise<CurrentSale> {
  const header = c.req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) {
    throw new HTTPException(401, { message: "Missing authentication token" });
  }

  let userId: string;
  let tokenVersion: number;
  try {
    const claims = await verifyAccessToken(token);
    userId = claims.sub;
    tokenVersion = claims.cv ?? 0;
  } catch {
    throw new HTTPException(401, { message: "Invalid or expired token" });
  }

  const row = await loadSale(userId);
  if (!row) {
    throw new HTTPException(401, { message: "Account not found" });
  }
  // A password change retires every token issued before it.
  if (row.credential_version !== tokenVersion) {
    throw new HTTPException(401, { message: "Invalid or expired token" });
  }
  if (row.disabled) {
    throw new HTTPException(403, { message: "Account disabled" });
  }
  const superAdmin = isSuperAdmin(row.email);
  if (row.org_disabled && !superAdmin) {
    throw new HTTPException(403, { message: "Organization disabled" });
  }

  const sale: CurrentSale = {
    id: row.id,
    administrator: row.role === "admin",
    role: row.role,
    disabled: row.disabled,
    organization_id: row.organization_id,
    email: row.email,
    superAdmin,
    pillars: row.pillars ?? [],
  };
  c.set("userId", userId);
  c.set("sale", sale);
  return sale;
}

export const requireAuth: MiddlewareHandler = async (c, next) => {
  await authenticate(c);
  await next();
};

export function requireAdmin(c: Context): void {
  requireCapability(c, "manage");
}
