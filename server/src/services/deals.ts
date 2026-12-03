import { HTTPException } from "hono/http-exception";
import { query } from "../db.js";
import type { WriteContext } from "../rest/crud.js";
import type { Viewer } from "../rest/visibility.js";

const GATEABLE_FIELDS = [
  "description",
  "amount",
  "pillar",
  "expected_closing_date",
  "company_id",
  "contact_ids",
  "categories",
] as const;

function isFilled(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

// Stage gates are configured per organization as
// `stageGates: { "<stage>": ["amount", "pillar", ...] }`: the fields a deal
// must have filled in before it may enter that stage.
export async function assertStageGate(
  deal: Record<string, unknown>,
  organizationId: number,
): Promise<void> {
  const stage = deal.stage;
  if (typeof stage !== "string") return;
  const { rows } = await query<{ gates: Record<string, unknown> | null }>(
    "select config -> 'stageGates' as gates from public.organizations where id = $1",
    [organizationId],
  );
  const required = rows[0]?.gates?.[stage];
  if (!Array.isArray(required)) return;

  const missing = required.filter(
    (field): field is (typeof GATEABLE_FIELDS)[number] =>
      (GATEABLE_FIELDS as readonly unknown[]).includes(field) &&
      !isFilled(deal[field as string]),
  );
  if (missing.length > 0) {
    throw new HTTPException(422, {
      message: `Stage "${stage}" requires: ${missing.join(", ")}`,
    });
  }
}

// Only an admin or the deal's owner may change who can see a deal. Otherwise a
// contributor could expose a confidential deal, or hide one from its owner.
export function assertMayChangeConfidentiality(
  data: Record<string, unknown>,
  previous: Record<string, unknown>,
  ctx: WriteContext,
): void {
  const touches = "confidential" in data || "visible_to" in data;
  if (!touches) return;
  if (ctx.viewer.isAdmin || previous.sales_id === ctx.saleId) return;
  throw new HTTPException(403, {
    message: "Only an admin or the deal owner can change who sees a deal",
  });
}

// companies_summary counts every deal of a company, so a restricted viewer
// would learn that a hidden deal exists. Recounts with only the deals this
// viewer may see. Admins already see them all and keep the view's numbers.
export async function scopeDealCounts<T>(
  rows: T,
  organizationId: number,
  viewer: Viewer,
): Promise<T> {
  if (viewer.isAdmin) return rows;
  const list = (Array.isArray(rows) ? rows : [rows]) as Record<
    string,
    unknown
  >[];
  const companyIds = list.map((row) => row.id).filter((id) => id != null);
  if (companyIds.length === 0) return rows;

  const { rows: counts } = await query<{ company_id: number; n: string }>(
    `select company_id, count(*) as n from public.deals
     where organization_id = $1 and company_id = any($2)
       and public.deal_visible(pillar, confidential, sales_id, visible_to,
                               $3::bigint, $4::boolean, $5::text[])
     group by company_id`,
    [organizationId, companyIds, viewer.saleId, viewer.isAdmin, viewer.pillars],
  );
  const byCompany = new Map(counts.map((c) => [c.company_id, Number(c.n)]));
  const scoped = list.map((row) => ({
    ...row,
    nb_deals: byCompany.get(row.id as number) ?? 0,
  }));
  return (Array.isArray(rows) ? scoped : scoped[0]) as T;
}
