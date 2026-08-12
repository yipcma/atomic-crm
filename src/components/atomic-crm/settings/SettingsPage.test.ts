import { describe, it, expect } from "vitest";
import { validateItemsInUse } from "./SettingsPage";

describe("validateItemsInUse", () => {
  // The distinct values the server reports as still referenced by deals.
  const stagesInUse = ["won", "lost", "opportunity"];

  it("returns undefined when items is undefined", () => {
    expect(validateItemsInUse(undefined, stagesInUse, "stages")).toBe(
      undefined,
    );
  });

  it("returns undefined when all in-use values are present", () => {
    const items = [
      { value: "won", label: "Won" },
      { value: "lost", label: "Lost" },
      { value: "opportunity", label: "Opportunity" },
    ];
    expect(validateItemsInUse(items, stagesInUse, "stages")).toBe(undefined);
  });

  it("returns an error when an in-use value is removed", () => {
    const items = [
      { value: "won", label: "Won" },
      { value: "opportunity", label: "Opportunity" },
    ];
    expect(validateItemsInUse(items, stagesInUse, "stages")).toBe(
      "Cannot remove stages that are still used by deals: lost",
    );
  });

  it("lists all missing in-use values", () => {
    const items = [{ value: "opportunity", label: "Opportunity" }];
    const result = validateItemsInUse(items, stagesInUse, "stages");
    expect(result).toContain("won");
    expect(result).toContain("lost");
  });

  it("returns an error when there are duplicate slugs", () => {
    const items = [
      { value: "won", label: "Won" },
      { value: "won", label: "Won again" },
      { value: "lost", label: "Lost" },
      { value: "opportunity", label: "Opportunity" },
    ];
    expect(validateItemsInUse(items, stagesInUse, "stages")).toBe(
      "Duplicate stages: won",
    );
  });

  it("detects duplicates via slug fallback when value is empty", () => {
    const items = [
      { value: "", label: "Won" },
      { value: "won", label: "Already won" },
      { value: "lost", label: "Lost" },
      { value: "opportunity", label: "Opportunity" },
    ];
    expect(validateItemsInUse(items, stagesInUse, "stages")).toBe(
      "Duplicate stages: won",
    );
  });

  it("returns 'Validating…' when the in-use set has not loaded yet", () => {
    const items = [{ value: "won", label: "Won" }];
    expect(validateItemsInUse(items, undefined, "stages")).toBe("Validating…");
  });

  it("ignores empty values in the in-use set", () => {
    const items = [{ value: "other", label: "Other" }];
    expect(validateItemsInUse(items, ["", "other"], "categories")).toBe(
      undefined,
    );
  });

  it("reports every distinct value that would be orphaned", () => {
    const items = [{ value: "ui-design", label: "UI Design" }];
    expect(
      validateItemsInUse(items, ["ui-design", "copywriting"], "categories"),
    ).toContain("copywriting");
  });

  it("does not report a value twice when the server repeats it", () => {
    const items = [{ value: "won", label: "Won" }];
    expect(validateItemsInUse(items, ["lost", "lost"], "stages")).toBe(
      "Cannot remove stages that are still used by deals: lost",
    );
  });
});
