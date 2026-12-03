export interface PipelineCell {
  pillar: string | null;
  stage: string;
  count: number;
  amount: number;
}

export interface PillarRow {
  pillar: string | null;
  byStage: Record<string, { count: number; amount: number }>;
  count: number;
  amount: number;
}

/** Groups the server's (pillar, stage) cells into one row per pillar. */
export function pivotPipeline(cells: PipelineCell[]): PillarRow[] {
  const rows = new Map<string | null, PillarRow>();
  for (const cell of cells) {
    const row = rows.get(cell.pillar) ?? {
      pillar: cell.pillar,
      byStage: {},
      count: 0,
      amount: 0,
    };
    rows.set(cell.pillar, {
      ...row,
      byStage: {
        ...row.byStage,
        [cell.stage]: { count: cell.count, amount: cell.amount },
      },
      count: row.count + cell.count,
      amount: row.amount + cell.amount,
    });
  }
  return [...rows.values()];
}
