import { describe, expect, it } from "vitest";
import { gateMapToRules, gateRulesToMap } from "./stageGateRules";

describe("stage gate rules", () => {
  it("round-trips the stored map through the form's rule list", () => {
    const stored = { won: ["amount", "pillar"], proposal: ["description"] };

    expect(gateRulesToMap(gateMapToRules(stored))).toEqual(stored);
  });

  it("drops rules with no stage or no fields so they are not saved as empty gates", () => {
    const rules = [
      { stage: "", fields: ["amount"] },
      { stage: "won", fields: [] },
      { stage: "lost", fields: ["description"] },
    ];

    expect(gateRulesToMap(rules)).toEqual({ lost: ["description"] });
  });

  it("treats a missing configuration as no gates", () => {
    expect(gateMapToRules(undefined)).toEqual([]);
    expect(gateRulesToMap(undefined)).toEqual({});
  });
});
