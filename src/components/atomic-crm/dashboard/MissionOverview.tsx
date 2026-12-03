import { useQuery } from "@tanstack/react-query";
import { Target } from "lucide-react";
import { useGetMany, useTranslate } from "ra-core";
import { Link } from "react-router";

import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiJson } from "../providers/railway/httpClient";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Sale } from "../types";
import { pivotPipeline, type PipelineCell } from "./missionOverview";

interface DealRow {
  id: number;
  name: string;
  pillar: string | null;
  stage: string;
  updated_at: string;
  expected_closing_date: string | null;
}

interface Overview {
  pipeline: PipelineCell[];
  stale: DealRow[];
  closing_soon: DealRow[];
  overdue_tasks: { sales_id: number | null; count: number }[];
}

const Section = ({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) => (
  <div className="flex flex-col gap-1">
    <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>
    {children}
  </div>
);

const DealLinks = ({
  deals,
  detail,
}: {
  deals: DealRow[];
  detail: (deal: DealRow) => string | null;
}) => {
  const translate = useTranslate();
  if (!deals.length) {
    return (
      <p className="text-sm text-muted-foreground">
        {translate("crm.dashboard.mission_empty")}
      </p>
    );
  }
  return (
    <ul className="text-sm">
      {deals.map((deal) => (
        <li key={deal.id} className="flex justify-between gap-2">
          <Link to={`/deals/${deal.id}/show`} className="hover:underline">
            {deal.name}
          </Link>
          <span className="text-muted-foreground">{detail(deal)}</span>
        </li>
      ))}
    </ul>
  );
};

/** Pipeline by pillar, quiet deals, deals due to close, and overdue tasks. */
export const MissionOverview = () => {
  const translate = useTranslate();
  const { dealStages, dealPillars } = useConfigurationContext();
  const { data } = useQuery({
    queryKey: ["mission_overview"],
    queryFn: async () =>
      (await apiJson<Overview>("/api/mission_overview")).json,
    // Not available on the demo data provider: show nothing instead of an error.
    retry: false,
  });
  const owners = data?.overdue_tasks
    .map((row) => row.sales_id)
    .filter((id): id is number => id != null);
  const { data: sales } = useGetMany<Sale>(
    "sales",
    { ids: owners ?? [] },
    { enabled: !!owners?.length },
  );

  if (!data || !data.pipeline.length) return null;

  const rows = pivotPipeline(data.pipeline);
  const stageLabel = (value: string) =>
    dealStages.find((stage) => stage.value === value)?.label ?? value;
  const pillarLabel = (value: string | null) =>
    value == null
      ? translate("crm.dashboard.mission_no_pillar")
      : (dealPillars.find((pillar) => pillar.value === value)?.label ?? value);
  const ownerName = (id: number | null) => {
    const sale = sales?.find((s) => s.id === id);
    return sale
      ? `${sale.first_name} ${sale.last_name}`
      : translate("crm.dashboard.mission_unassigned");
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center">
        <Target className="mr-3 text-muted-foreground w-6 h-6" />
        <h2 className="text-xl font-semibold text-muted-foreground">
          {translate("crm.dashboard.mission_overview")}
        </h2>
      </div>
      <Card className="p-4 flex flex-col gap-4">
        <Section title={translate("crm.dashboard.mission_pipeline")}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead />
                <TableHead className="text-right">
                  {translate("crm.dashboard.mission_deals")}
                </TableHead>
                <TableHead className="text-right">
                  {translate("crm.dashboard.mission_amount")}
                </TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.pillar ?? "none"}>
                  <TableCell>{pillarLabel(row.pillar)}</TableCell>
                  <TableCell className="text-right">{row.count}</TableCell>
                  <TableCell className="text-right">
                    {row.amount.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {Object.entries(row.byStage)
                      .map(
                        ([stage, cell]) => `${stageLabel(stage)} ${cell.count}`,
                      )
                      .join(" · ")}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
        <Section title={translate("crm.dashboard.mission_closing")}>
          <DealLinks
            deals={data.closing_soon}
            detail={(deal) => deal.expected_closing_date?.slice(0, 10) ?? null}
          />
        </Section>
        <Section title={translate("crm.dashboard.mission_stale")}>
          <DealLinks
            deals={data.stale}
            detail={(deal) => deal.updated_at.slice(0, 10)}
          />
        </Section>
        {data.overdue_tasks.length > 0 && (
          <Section title={translate("crm.dashboard.mission_overdue_tasks")}>
            <ul className="text-sm">
              {data.overdue_tasks.map((row) => (
                <li
                  key={row.sales_id ?? "none"}
                  className="flex justify-between"
                >
                  <span>{ownerName(row.sales_id)}</span>
                  <span className="text-muted-foreground">{row.count}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}
      </Card>
    </div>
  );
};
