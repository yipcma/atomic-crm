import { randomBytes } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { query, withTransaction, type PoolClient } from "../db.js";
import { isSuperAdmin } from "../env.js";
import { hashPassword } from "../auth/password.js";
import type { Role } from "../auth/permissions.js";

export interface SaleRow {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  administrator: boolean;
  role: Role;
  disabled: boolean;
  avatar: unknown;
  user_id: string;
  organization_id: number;
}

export function generatePassword(): string {
  return randomBytes(12).toString("base64url");
}

export async function createOrganization(name: string): Promise<number> {
  const { rows } = await query<{ id: number }>(
    "insert into public.organizations (name) values ($1) returning id",
    [name],
  );
  return rows[0].id;
}

export async function countUsers(): Promise<number> {
  const { rows } = await query<{ count: number }>(
    "select count(*)::int as count from public.users",
  );
  return rows[0]?.count ?? 0;
}

export interface CreateSalesInput {
  email: string;
  first_name: string;
  last_name: string;
  administrator: boolean;
  // Wins over `administrator` when both are given.
  role?: Role;
  organizationId: number;
  disabled?: boolean;
  pillars?: string[];
  avatar?: unknown;
  password?: string;
  emailVerified?: boolean;
}

export async function createSalesUser(
  input: CreateSalesInput,
): Promise<{ sale: SaleRow; temporaryPassword?: string }> {
  const password = input.password || generatePassword();
  const encrypted = await hashPassword(password);

  const sale = await withTransaction(async (client) => {
    const existing = await client.query(
      "select 1 from public.users where email = $1",
      [input.email],
    );
    if (existing.rowCount) {
      throw new HTTPException(409, { message: "Email already in use" });
    }
    const user = await client.query<{ id: string }>(
      "insert into public.users (email, encrypted_password, email_verified) values ($1, $2, $3) returning id",
      [input.email, encrypted, input.emailVerified ?? false],
    );
    const userId = user.rows[0].id;
    const created = await client.query<SaleRow>(
      `insert into public.sales
        (first_name, last_name, email, user_id, administrator, role, disabled, avatar, organization_id, pillars)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       returning *`,
      [
        input.first_name,
        input.last_name,
        input.email,
        userId,
        input.administrator,
        input.role ?? (input.administrator ? "admin" : "contributor"),
        input.disabled ?? false,
        input.avatar ?? null,
        input.organizationId,
        input.pillars ?? [],
      ],
    );
    return created.rows[0];
  });

  return {
    sale,
    temporaryPassword: input.password ? undefined : password,
  };
}

export interface UpdateSalesInput {
  email?: string;
  first_name?: string;
  last_name?: string;
  administrator?: boolean;
  role?: Role;
  disabled?: boolean;
  pillars?: string[];
  avatar?: unknown;
}

const UPDATABLE_SALE_FIELDS = [
  "email",
  "first_name",
  "last_name",
  "administrator",
  "role",
  "disabled",
  "pillars",
  "avatar",
] as const;

// An organization with no active administrator cannot be managed by anyone but
// the platform operator, so demoting, disabling or deleting the last one is
// refused. Locking the other admins serialises two admins removing each other.
async function assertAnotherActiveAdmin(
  client: PoolClient,
  organizationId: number,
  exceptSaleId: number,
): Promise<void> {
  const { rows } = await client.query(
    `select id from public.sales
     where organization_id = $1 and role = 'admin' and not disabled and id <> $2
     for update`,
    [organizationId, exceptSaleId],
  );
  if (rows.length === 0) {
    throw new HTTPException(409, {
      message: "An organization needs at least one active administrator",
    });
  }
}

export async function updateSalesUser(
  saleId: string,
  patch: UpdateSalesInput,
  organizationId: number,
): Promise<SaleRow> {
  return withTransaction(async (client) => {
    const current = await client.query<SaleRow>(
      "select * from public.sales where id = $1",
      [saleId],
    );
    const sale = current.rows[0];
    if (!sale || sale.organization_id !== organizationId) {
      throw new HTTPException(404, { message: "User not found" });
    }

    if (patch.email && patch.email !== sale.email) {
      // Platform superadmin is derived from the email address, so an admin who
      // could rename into a SUPERADMIN_EMAILS entry would escalate themselves.
      if (isSuperAdmin(patch.email)) {
        throw new HTTPException(403, { message: "Address not available" });
      }
      const clash = await client.query(
        "select 1 from public.users where email = $1 and id <> $2",
        [patch.email, sale.user_id],
      );
      if (clash.rowCount) {
        throw new HTTPException(409, { message: "Email already in use" });
      }
      // The new address is unproven until confirmed.
      await client.query(
        "update public.users set email = $1, email_verified = false where id = $2",
        [patch.email, sale.user_id],
      );
    }

    // The legacy boolean maps onto the role it implies.
    const role: Role | undefined =
      patch.role ??
      (patch.administrator === undefined
        ? undefined
        : patch.administrator
          ? "admin"
          : sale.role === "admin"
            ? "contributor"
            : sale.role);
    const nextRole = role ?? sale.role;
    const nextDisabled = patch.disabled ?? sale.disabled;
    const wasActiveAdmin = sale.role === "admin" && !sale.disabled;
    if (wasActiveAdmin && (nextRole !== "admin" || nextDisabled)) {
      await assertAnotherActiveAdmin(client, organizationId, sale.id);
    }

    const effective = { ...patch, role, administrator: undefined };
    const assignments: string[] = [];
    const values: unknown[] = [];
    for (const field of UPDATABLE_SALE_FIELDS) {
      if (effective[field] !== undefined) {
        values.push(effective[field]);
        assignments.push(`${field} = $${values.length}`);
      }
    }
    if (assignments.length > 0) {
      values.push(saleId);
      await client.query(
        `update public.sales set ${assignments.join(", ")} where id = $${values.length}`,
        values,
      );
    }

    const updated = await client.query<SaleRow>(
      "select * from public.sales where id = $1",
      [saleId],
    );
    return updated.rows[0];
  });
}

export async function saleUserId(
  saleId: string,
  organizationId: number,
): Promise<string> {
  const { rows } = await query<{ user_id: string }>(
    "select user_id from public.sales where id = $1 and organization_id = $2",
    [saleId, organizationId],
  );
  if (!rows[0]) {
    throw new HTTPException(404, { message: "User not found" });
  }
  return rows[0].user_id;
}

// Tables whose sales_id ownership must be released before a sale is removed.
const OWNED_TABLES = [
  "companies",
  "contacts",
  "deals",
  "contact_notes",
  "deal_notes",
  "tasks",
] as const;

// Hard-delete an account manager: release owned records (kept, unassigned),
// then delete the auth user (which cascade-deletes the sale row).
export async function deleteSalesUser(
  saleId: string,
  currentSaleId: number,
  organizationId: number,
): Promise<void> {
  await withTransaction(async (client) => {
    const { rows } = await client.query<{
      id: number;
      user_id: string;
      role: Role;
      disabled: boolean;
      organization_id: number;
    }>(
      "select id, user_id, role, disabled, organization_id from public.sales where id = $1",
      [saleId],
    );
    const sale = rows[0];
    if (!sale || sale.organization_id !== organizationId) {
      throw new HTTPException(404, { message: "User not found" });
    }
    if (sale.id === currentSaleId) {
      throw new HTTPException(400, {
        message: "You cannot delete your own account",
      });
    }
    if (sale.role === "admin" && !sale.disabled) {
      await assertAnotherActiveAdmin(client, organizationId, sale.id);
    }

    for (const table of OWNED_TABLES) {
      await client.query(
        `update public.${table} set sales_id = null where sales_id = $1 and organization_id = $2`,
        [saleId, organizationId],
      );
    }

    await client.query("delete from public.users where id = $1", [
      sale.user_id,
    ]);
  });
}
