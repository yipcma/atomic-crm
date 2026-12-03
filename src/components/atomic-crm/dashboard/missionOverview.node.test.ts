import { describe, expect, it } from "vitest";
import { pivotPipeline } from "./missionOverview";

describe("pivotPipeline", () => {
  it("adds up each pillar's stages into one row", () => {
    const rows = pivotPipeline([
      { pillar: "water", stage: "opportunity", count: 2, amount: 100 },
      { pillar: "water", stage: "won", count: 1, amount: 50 },
      { pillar: null, stage: "opportunity", count: 3, amount: 0 },
    ]);

    expect(rows).toEqual([
      {
        pillar: "water",
        byStage: {
          opportunity: { count: 2, amount: 100 },
          won: { count: 1, amount: 50 },
        },
        count: 3,
        amount: 150,
      },
      {
        pillar: null,
        byStage: { opportunity: { count: 3, amount: 0 } },
        count: 3,
        amount: 0,
      },
    ]);
  });

  it("returns no rows when there are no deals", () => {
    expect(pivotPipeline([])).toEqual([]);
  });
});
