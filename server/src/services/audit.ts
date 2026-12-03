import { query } from "../db.js";

export interface AuditEntry {
  organizationId: number;
  actorSaleId: number | null;
  action: string;
  resource?: string;
  recordId?: string | number;
  // Field names and ids only: never record values, which may be personal data.
  detail?: Record<string, unknown>;
}

// A failed audit write is logged but does not undo the change it describes:
// losing one entry is better than refusing a legitimate edit.
export async function recordAudit(entry: AuditEntry): Promise<void> {
  try {
    await query(
      `insert into public.audit_log
         (organization_id, actor_sale_id, action, resource, record_id, detail)
       values ($1, $2, $3, $4, $5, $6)`,
      [
        entry.organizationId,
        entry.actorSaleId,
        entry.action,
        entry.resource ?? null,
        entry.recordId == null ? null : String(entry.recordId),
        entry.detail ?? {},
      ],
    );
  } catch (error) {
    console.error("audit log write failed:", error);
  }
}

export interface AuditRow {
  id: number;
  actor_sale_id: number | null;
  action: string;
  resource: string | null;
  record_id: string | null;
  detail: Record<string, unknown>;
  created_at: string;
}

export async function listAudit(
  organizationId: number,
  limit: number,
  beforeId?: number,
): Promise<AuditRow[]> {
  const { rows } = await query<AuditRow>(
    `select id, actor_sale_id, action, resource, record_id, detail, created_at
     from public.audit_log
     where organization_id = $1 and ($2::bigint is null or id < $2)
     order by id desc
     limit $3`,
    [organizationId, beforeId ?? null, limit],
  );
  return rows;
}
