import type { Viewer } from "../rest/visibility.js";
import { query } from "../db.js";

export const SEARCH_RESOURCES = [
  "companies",
  "contacts",
  "deals",
  "tasks",
  "contact_notes",
  "deal_notes",
] as const;
export type SearchResourceName = (typeof SEARCH_RESOURCES)[number];

export interface SearchResult {
  resource: SearchResourceName;
  record_id: number;
  title: string | null;
  subtitle: string | null;
  contact_id: number | null;
  deal_id: number | null;
  date: string | null;
  content: string | null;
}

export const DEFAULT_MAX_RESULTS = 50;
export const MAX_RESULTS_CAP = 100;
const MAX_TERMS = 8;

const WORD = /[\p{L}\p{N}]+/gu;

// Lowercased, accents folded, split on anything that is not a letter or digit:
// the same normalisation the search dialog uses to highlight matches.
export function getSearchTerms(text: string): string[] {
  const normalized = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return [...new Set(normalized.match(WORD) ?? [])].slice(0, MAX_TERMS);
}

// Every branch selects the same columns. `name` is the record's own name (when
// it has one) and ranks name matches first; `document` is everything searched.
// Each branch is scoped to the caller's organization ($1), including the
// look-ups of related names.
const BRANCHES: Record<SearchResourceName, string> = {
  companies: `
    select 'companies' as resource, c.id as record_id, c.name as title,
      c.sector as subtitle, null::bigint as contact_id, null::bigint as deal_id,
      c.created_at as date,
      concat_ws(' · ', c.sector, c.description, c.website::text, c.phone_number,
        c.zipcode, c.city, c.state_abbr) as content,
      c.name as name
    from public.companies c
    where c.organization_id = $1`,
  contacts: `
    select 'contacts', co.id, concat_ws(' ', co.first_name, co.last_name),
      (select cc.name from public.companies cc
        where cc.id = co.company_id and cc.organization_id = co.organization_id),
      co.id, null::bigint, co.first_seen,
      concat_ws(' · ', co.title, co.background,
        (select string_agg(e ->> 'email', ' ')
          from jsonb_array_elements(coalesce(co.email_jsonb, '[]'::jsonb)) e),
        (select string_agg(p ->> 'number', ' ')
          from jsonb_array_elements(coalesce(co.phone_jsonb, '[]'::jsonb)) p)),
      concat_ws(' ', co.first_name, co.last_name)
    from public.contacts co
    where co.organization_id = $1`,
  deals: `
    select 'deals', d.id, d.name,
      (select dc.name from public.companies dc
        where dc.id = d.company_id and dc.organization_id = d.organization_id),
      null::bigint, d.id, d.created_at,
      concat_ws(' · ', variadic coalesce(d.categories, '{}'::text[]) || d.description),
      d.name
    from public.deals d
    where d.organization_id = $1 and d.archived_at is null
      and public.deal_visible(d.pillar, d.confidential, d.sales_id, d.visible_to, :viewer_id::bigint, :viewer_admin::boolean, :viewer_pillars::text[])`,
  tasks: `
    select 'tasks', t.id, left(t.text, 200),
      (select concat_ws(' ', tc.first_name, tc.last_name) from public.contacts tc
        where tc.id = t.contact_id and tc.organization_id = t.organization_id),
      t.contact_id, null::bigint, t.due_date,
      concat_ws(' · ', t.text, t.type),
      null::text
    from public.tasks t
    where t.organization_id = $1 and t.done_date is null`,
  contact_notes: `
    select 'contact_notes', cn.id, left(cn.text, 200),
      (select concat_ws(' ', nc.first_name, nc.last_name) from public.contacts nc
        where nc.id = cn.contact_id and nc.organization_id = cn.organization_id),
      cn.contact_id, null::bigint, cn.date,
      concat_ws(' · ', cn.text,
        (select string_agg(a ->> 'title', ' ') from unnest(cn.attachments) a)),
      null::text
    from public.contact_notes cn
    where cn.organization_id = $1`,
  deal_notes: `
    select 'deal_notes', dn.id, left(dn.text, 200), nd.name,
      null::bigint, dn.deal_id, dn.date,
      concat_ws(' · ', dn.text,
        (select string_agg(a ->> 'title', ' ') from unnest(dn.attachments) a)),
      null::text
    from public.deal_notes dn
    join public.deals nd
      on nd.id = dn.deal_id and nd.organization_id = dn.organization_id
    where dn.organization_id = $1 and nd.archived_at is null
      and public.deal_visible(nd.pillar, nd.confidential, nd.sales_id, nd.visible_to, :viewer_id::bigint, :viewer_admin::boolean, :viewer_pillars::text[])`,
};

// Terms are letters and digits only (see getSearchTerms), so they are safe to
// splice into a regex; they still go through parameters. `\m` anchors a term to
// the start of a word, so "ac" finds "Acme" but not "Placebo".
const termParams = (terms: string[]) => terms.map((term) => `\\m${term}`);

// Branch SQL refers to the viewer through named placeholders; the viewer's three
// values sit at consecutive parameter positions starting at `first`.
function bindViewer(sql: string, first: number): string {
  return sql
    .replaceAll(":viewer_id", `$${first}`)
    .replaceAll(":viewer_admin", `$${first + 1}`)
    .replaceAll(":viewer_pillars", `$${first + 2}`);
}

function buildBranchQuery(
  resource: SearchResourceName,
  terms: string[],
  limitParam: number,
  viewerParam: number,
): string {
  const all = (column: string) =>
    terms.map((_, i) => `${column} ~* $${i + 2}`).join(" and ");
  return `
    select resource, record_id, title, subtitle, contact_id, deal_id, date, content
    from (
      select s.*, coalesce(${all("s.name")}, false) as is_name_match
      from (${bindViewer(BRANCHES[resource], viewerParam)}) as s(resource, record_id, title, subtitle,
        contact_id, deal_id, date, content, name)
      where ${all("concat_ws(' ', s.name, s.content)")}
      order by is_name_match desc, s.date desc nulls last
      limit $${limitParam}
    ) ranked`;
}

/**
 * Searches one organization's records. Every query word must start a word of
 * the record. Open tasks and live deals only, each resource capped at
 * `maxResults`, name matches first and then newest first.
 */
export async function globalSearch(
  organizationId: number,
  text: string,
  resources: readonly SearchResourceName[],
  maxResults: number,
  viewer: Viewer,
): Promise<SearchResult[]> {
  const terms = getSearchTerms(text);
  if (terms.length === 0 || resources.length === 0) return [];

  const limit = Math.min(Math.max(1, Math.trunc(maxResults)), MAX_RESULTS_CAP);
  const params: unknown[] = [organizationId, ...termParams(terms), limit];
  const limitParam = params.length;
  const viewerParam = params.length + 1;
  params.push(viewer.saleId, viewer.isAdmin, viewer.pillars);

  const perResource = await Promise.all(
    [...new Set(resources)].map(async (resource) => {
      const { rows } = await query<
        SearchResult & { date: string | Date | null }
      >(
        buildBranchQuery(resource, terms, limitParam, viewerParam),
        // Postgres rejects parameters a statement does not use, and the viewer's
        // sit last, so branches without a visibility rule just drop them.
        BRANCHES[resource].includes(":viewer_id")
          ? params
          : params.slice(0, viewerParam - 1),
      );
      return rows.map((row) => ({
        ...row,
        date: row.date == null ? null : new Date(row.date).toISOString(),
      }));
    }),
  );

  return perResource
    .flat()
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}
