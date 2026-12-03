export type StageGateRule = { stage: string; fields: string[] };

// The form edits gates as a list of rules; the configuration stores a map.
export const gateMapToRules = (
  gates: Record<string, string[]> | undefined,
): StageGateRule[] =>
  Object.entries(gates ?? {}).map(([stage, fields]) => ({ stage, fields }));

export const gateRulesToMap = (
  rules: StageGateRule[] | undefined,
): Record<string, string[]> =>
  Object.fromEntries(
    (rules ?? [])
      .filter((rule) => rule.stage && rule.fields?.length)
      .map((rule) => [rule.stage, rule.fields]),
  );

// Deal fields the server can require for a stage.
export const GATEABLE_FIELDS = [
  "description",
  "amount",
  "pillar",
  "expected_closing_date",
  "company_id",
  "contact_ids",
  "categories",
] as const;
