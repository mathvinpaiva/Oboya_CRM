import { describe, expect, it } from "vitest";
import { ImportBatchRequestSchema } from "../../contract";
import { toBatches } from "../batches";
import { buildImportPlan } from "../plan";
import { parseXbbSheet } from "../parse";
import { ctx, makeXbbRows } from "./fixtures";

const ME = "00000000-0000-4000-8000-0000000000aa";
const U1 = "00000000-0000-4000-8000-0000000000b1";
const U2 = "00000000-0000-4000-8000-0000000000b2";

const customers = Array.from({ length: 60 }, (_, i) => ({
  name: `Firm number ${i}`,
  owner: i === 0 ? "Ann Lee" : "Ghost",
  email: `c${i}@firm${i}.com`,
  contact: { name: "Jan Doe" },
}));
const plan = buildImportPlan(
  [parseXbbSheet(makeXbbRows({ format: "mine", customers }), "a.xlsx")],
  ctx({ users: [{ id: U1, fullName: "Ann Lee", email: "ann@oboya.com" }] }),
  new Date()
);

describe("toBatches", () => {
  it("chunks by 25, resolves owners and passes the contract schema", () => {
    const batches = toBatches(plan, { Ghost: U2 }, {}, null, ME);
    expect(batches.map((b) => b.rows.length)).toEqual([25, 25, 10]);
    for (const b of batches) expect(ImportBatchRequestSchema.safeParse(b).success).toBe(true);
    expect(batches[0].rows[0].ownerId).toBe(U1);
    expect(batches[0].rows[1].ownerId).toBe(U2);
  });

  it("falls back to me, omits skipped and error rows, ignores merge overrides without a match", () => {
    const k = plan.rows.map((r) => r.clientKey);
    const rows = [...plan.rows];
    rows[2] = { ...rows[2], error: "missingName", action: "skip" };
    const batches = toBatches({ ...plan, rows }, {}, { [k[0]]: "skip", [k[1]]: "merge" }, null, ME);
    const sent = batches.flatMap((b) => b.rows);
    expect(sent).toHaveLength(58);
    expect(sent.find((r) => r.clientKey === k[1])?.action).toBe("create");
    expect(sent.find((r) => r.clientKey === k[1])?.ownerId).toBe(ME);
    expect(sent.some((r) => r.clientKey === k[0] || r.clientKey === k[2])).toBe(false);
  });
});

describe("toBatches byte split", () => {
  it("splits when the serialized size exceeds the byte limit", () => {
    const base = buildImportPlan([parseXbbSheet(makeXbbRows({ format: "mine", customers: customers.slice(0, 6) }), "a.xlsx")], ctx(), new Date());
    const p = {
      ...base,
      rows: base.rows.map((r) => ({ ...r, fields: { ...r.fields, description: "x".repeat(300_000) } })),
    };
    const batches = toBatches(p, {}, {}, null, ME);
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) expect(new TextEncoder().encode(JSON.stringify(b)).length).toBeLessThanOrEqual(1_000_000);
    expect(batches.reduce((n, b) => n + b.rows.length, 0)).toBe(6);
  });
});

describe("toBatches envelope margin", () => {
  it("drops rows within the envelope allowance of the byte limit", () => {
    const base = buildImportPlan([parseXbbSheet(makeXbbRows({ format: "mine", customers: customers.slice(0, 1) }), "a.xlsx")], ctx(), new Date());
    const withDesc = (n: number) => ({ ...base, rows: base.rows.map((r) => ({ ...r, fields: { ...r.fields, description: "x".repeat(n) } })) });
    const probe = toBatches(withDesc(0), {}, {}, null, ME)[0].rows[0];
    const over = 1024 * 1024 - new TextEncoder().encode(JSON.stringify(probe)).length - 1;
    expect(toBatches(withDesc(over - 300), {}, {}, null, ME)).toHaveLength(1);
    expect(toBatches(withDesc(over - 100), {}, {}, null, ME)).toHaveLength(0);
  });
});
