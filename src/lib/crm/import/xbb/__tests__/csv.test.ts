import { describe, expect, it } from "vitest";
import { reportToCsv } from "../csv";
import type { ImportPlan, PlanRow } from "../types";

const row = (key: string, name: string, extra: Partial<PlanRow> = {}): PlanRow => ({
  clientKey: key,
  display: { name, country: null, ownerName: "", sources: ["a.xlsx:5,6"], memberCount: 1, alsoKnownAs: [] },
  match: null,
  action: "create",
  filledFieldsPreview: [],
  contactsCount: 0,
  warnings: [],
  externalRef: "xbb:x",
  fields: { name, type: "prospect" },
  contacts: [],
  ...extra,
});
const result = (clientKey: string, status: "created" | "updated" | "error", extra: object = {}) => ({
  clientKey,
  status,
  accountId: null,
  contactsCreated: 0,
  contactsSkipped: 0,
  filledFields: [],
  errorCode: null,
  ...extra,
});

describe("reportToCsv", () => {
  it("has a BOM, skips created rows and escapes formulas and quotes", () => {
    const plan = { rows: [row("r1", "=cmd|calc"), row("r2", 'Say "hi", ok'), row("r3", "Fine"), row("r4", "Skipped")] } as ImportPlan;
    const csv = reportToCsv(plan, {
      cancelled: false,
      batchErrors: {},
      results: [
        result("r1", "updated", { filledFields: ["email", "phone"] }),
        result("r2", "error", { errorCode: "duplicate" }),
        result("r3", "created"),
      ],
    });
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain("'=cmd|calc,updated,email phone");
    expect(csv).toContain('"Say ""hi"", ok",error,duplicate');
    expect(csv).not.toContain("Fine");
    expect(csv).toContain("a.xlsx,\"5,6\",'=cmd");
    expect(csv).toContain("Skipped,skipped");
  });

  it("marks unsent rows cancelled but keeps overridden skips skipped", () => {
    const plan = { rows: [row("r1", "Unsent"), row("r2", "Overridden")] } as ImportPlan;
    const csv = reportToCsv(plan, { cancelled: true, batchErrors: {}, results: [] }, { r2: "skip" });
    expect(csv).toContain("Unsent,cancelled");
    expect(csv).toContain("Overridden,skipped");
  });
});
