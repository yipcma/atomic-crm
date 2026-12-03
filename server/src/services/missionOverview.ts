import { query } from "../db.js";
import type { Viewer } from "../rest/visibility.js";

const STALE_DAYS = 30;
const CLOSING_WINDOW_DAYS = 30;
const LIST_LIMIT = 10;

export interface MissionOverview {
  pipeline: {
    pillar: string | null;
    stage: string;
    count: number;
    amount: number;
  }[];
  stale: DealRow[];
  closing_soon: DealRow[];
  overdue_tasks: { sales_id: number | null; count: number }[];
}

interface DealRow {
  id: number;
  name: string;
  pillar: string | null;
  stage: string;
  amount: number | null;
  sales_id: number | null;
  updated_at: string;
  expected_closing_date: string | null;
}

// Everything here goes through public.deal_visible, so the overview never
// reveals a deal (or its amount) that the viewer could not open.
export async function missionOverview(
  organizationId: number,
  viewer: Viewer,
): Promise<MissionOverview> {
  const visible = `d.organization_id = $1 and d.archived_at is null and public.deal_visible(d.pillar, d.confidential, d.sales_id, d.visible_to, $2::bigint, $3::boolean, $4::text[])`;
  const viewerParams = [
    organizationId,
    viewer.saleId,
    viewer.isAdmin,
    viewer.pillars,
  ];
  const open = `d.stage not in ('won', 'lost')`;
  const columns = `d.id, d.name, d.pillar, d.stage, d.amount, d.sales_id, d.updated_at, d.expected_closing_date`;

  const [pipeline, stale, closing, tasks] = await Promise.all([
    query<MissionOverview["pipeline"][number]>(
      `select d.pillar, d.stage, count(*)::int as count, coalesce(sum(d.amount), 0)::float8 as amount
         from public.deals d where ${visible}
         group by d.pillar, d.stage order by d.pillar nulls last, d.stage`,
      viewerParams,
    ),
    query<DealRow>(
      `select ${columns} from public.deals d
        where ${visible} and ${open} and d.updated_at < now() - make_interval(days => $5)
        order by d.updated_at limit ${LIST_LIMIT}`,
      [...viewerParams, STALE_DAYS],
    ),
    query<DealRow>(
      `select ${columns} from public.deals d
        where ${visible} and ${open} and d.expected_closing_date is not null
          and d.expected_closing_date <= current_date + $5::int
        order by d.expected_closing_date limit ${LIST_LIMIT}`,
      [...viewerParams, CLOSING_WINDOW_DAYS],
    ),
    // Admins see the whole team; everyone else only their own tasks.
    query<{ sales_id: number | null; count: number }>(
      `select t.sales_id, count(*)::int as count from public.tasks t
        where t.organization_id = $1 and t.done_date is null and t.due_date < now()
          and ($3::boolean or t.sales_id = $2)
        group by t.sales_id order by count desc`,
      [organizationId, viewer.saleId, viewer.isAdmin],
    ),
  ]);

  return {
    pipeline: pipeline.rows,
    stale: stale.rows,
    closing_soon: closing.rows,
    overdue_tasks: tasks.rows,
  };
}
