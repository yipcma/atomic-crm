import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";

export const ROLES = ["admin", "contributor", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return (
    typeof value === "string" && (ROLES as readonly string[]).includes(value)
  );
}

// The one permission matrix. Everything the server decides about roles reads
// this table; routes ask for a capability, never for a role name.
//   content: create, edit and delete CRM records, upload files, merge contacts
//   manage:  users, organization settings and the audit log
const MATRIX: Record<Role, { content: boolean; manage: boolean }> = {
  admin: { content: true, manage: true },
  contributor: { content: true, manage: false },
  viewer: { content: false, manage: false },
};

export type Capability = keyof (typeof MATRIX)["admin"];

export const can = (role: Role, capability: Capability): boolean =>
  MATRIX[role][capability];

// Requests a viewer may still make, though they change something: a user
// resetting their own password. The handler itself limits it to their account.
const VIEWER_ALLOWED = new Set(["PATCH /api/update_password"]);

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Deny by default for read-only roles: any non-read request is refused unless it
// is listed above, so a route added later is protected without anyone
// remembering to guard it.
export const enforceRole: MiddlewareHandler = async (c, next) => {
  const role = c.get("sale").role;
  if (
    !SAFE_METHODS.has(c.req.method) &&
    !can(role, "content") &&
    !VIEWER_ALLOWED.has(`${c.req.method} ${c.req.path}`)
  ) {
    throw new HTTPException(403, { message: "Read-only access" });
  }
  await next();
};

export function requireCapability(c: Context, capability: Capability): void {
  if (!can(c.get("sale").role, capability)) {
    throw new HTTPException(403, { message: "Administrator access required" });
  }
}
