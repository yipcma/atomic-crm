// Row visibility for the mission model. The rule itself lives in the SQL
// function public.deal_visible (migration 0013); this module only builds the
// clauses that call it, so every read path asks the same question.

export interface Viewer {
  saleId: number;
  isAdmin: boolean;
  pillars: string[];
}

const DEAL_ARGS = (p: string, id: number, admin: number, pillars: number) =>
  `${p}pillar, ${p}confidential, ${p}sales_id, ${p}visible_to, $${id}::bigint, $${admin}::boolean, $${pillars}::text[]`;

// Pushes the viewer's parameters and returns a SQL condition for `resource`, or
// null when the resource has no visibility rule.
export function visibilityClause(
  resource: string,
  viewer: Viewer,
  params: unknown[],
): string | null {
  if (!["deals", "deal_notes", "activity_log"].includes(resource)) return null;
  params.push(viewer.saleId, viewer.isAdmin, viewer.pillars);
  const id = params.length - 2;
  const admin = params.length - 1;
  const pillars = params.length;
  if (resource === "deals") {
    return `public.deal_visible(${DEAL_ARGS("", id, admin, pillars)})`;
  }
  if (resource === "activity_log") {
    // Feed entries about a deal follow that deal's visibility.
    return (
      `(( deal is null and deal_note is null) or exists (select 1 from public.deals vd` +
      ` where vd.id = coalesce((deal ->> 'id')::bigint, (deal_note ->> 'deal_id')::bigint)` +
      ` and public.deal_visible(${DEAL_ARGS("vd.", id, admin, pillars)})))`
    );
  }
  return (
    `exists (select 1 from public.deals vd where vd.id = deal_id` +
    ` and public.deal_visible(${DEAL_ARGS("vd.", id, admin, pillars)}))`
  );
}

export function viewerOf(sale: {
  id: number;
  role: string;
  pillars: string[];
}): Viewer {
  return {
    saleId: sale.id,
    isAdmin: sale.role === "admin",
    pillars: sale.pillars,
  };
}
