import { describe, expect, it } from "vitest";
import { buildImportPlan } from "../plan";
import { matchOwner } from "../owners";
import { parseXbbSheet } from "../parse";
import { ctx, makeXbbRows, type FxCustomer } from "./fixtures";

const NOW = new Date("2026-12-05T10:00:00Z");
const A = (customers: FxCustomer[]) => parseXbbSheet(makeXbbRows({ format: "mine", customers }), "a.xlsx");
const B = (customers: FxCustomer[]) => parseXbbSheet(makeXbbRows({ format: "pool", customers }), "b.xlsx");

describe("merge across files", () => {
  it("merges the same customer from A and B: type and owner from A, both sources listed", () => {
    const plan = buildImportPlan(
      [
        B([{ name: "Acme BV", prevOwner: "Old Owner", phone: "+31 20 123 4567", website: "www.acme.nl" }]),
        A([{ name: "ACME B.V", owner: "Ann Lee", phone: "020 123 4567", stage: "成交客户-Closing customer", email: "a@acme.nl" }]),
      ],
      ctx(),
      NOW
    );
    expect(plan.rows).toHaveLength(1);
    const r = plan.rows[0];
    expect(plan.counts).toMatchObject({ customers: 1, new: 1, inFileMerged: 1 });
    expect(r.fields.type).toBe("customer");
    expect(r.display.ownerName).toBe("Ann Lee");
    expect(r.fields.website).toBe("https://www.acme.nl");
    expect(r.fields.email).toBe("a@acme.nl");
    expect(r.display.sources).toHaveLength(2);
    expect(r.fields.description).toContain("My customers (我的客户), Public pool (公海池)");
    expect(r.fields.description).toContain("a.xlsx rows 5");
    expect(r.externalRef).toBe("xbb:acmebv");
  });

  it("B-only record is a prospect with the public pool line first", () => {
    const r = buildImportPlan([B([{ name: "Solo", prevOwner: "Bob" }])], ctx(), NOW).rows[0];
    expect(r.fields.type).toBe("prospect");
    expect(r.fields.description!.split("\n")[0]).toContain("Public pool (公海池)");
    expect(r.display.ownerName).toBe("Bob");
    expect(r.fields.description).toContain("2026-12-05");
  });

  it("ignores identifiers shared by more than 3 names", () => {
    const customers = ["A1", "B2", "C3", "D4"].map((n) => ({ name: `Firm ${n}`, phone: "+31 20 999 8888" }));
    const plan = buildImportPlan([A(customers)], ctx(), NOW);
    expect(plan.rows).toHaveLength(4);
    expect(plan.rows[0].warnings.map((w) => w.code)).toContain("sharedIdentifier");
  });

  it("does not merge via generic mail domains", () => {
    const plan = buildImportPlan(
      [A([{ name: "One", website: "gmail.com" }, { name: "Two", website: "gmail.com" }])],
      ctx(),
      NOW
    );
    expect(plan.rows).toHaveLength(2);
  });
});

describe("matching existing accounts", () => {
  const acc = (id: string, over: object = {}) => ({
    id,
    name: "zzz",
    phone: null,
    email: null,
    website: null,
    externalRef: null,
    ...over,
  });

  it("priority external_ref > name > email > phone > domain", () => {
    const customers = [{ name: "Acme", email: "x@acme.nl", phone: "+31 20 123 4567", website: "acme.nl" }];
    const m = (accounts: ReturnType<typeof acc>[]) =>
      buildImportPlan([A(customers)], ctx({ accounts }), NOW).rows[0].match;
    expect(m([acc("d", { website: "https://acme.nl" })])).toEqual({ accountId: "d", by: "domain" });
    expect(m([acc("d", { website: "https://acme.nl" }), acc("p", { phone: "020 123 4567" })])?.by).toBe("phone");
    expect(m([acc("p", { phone: "020 123 4567" }), acc("e", { email: "X@acme.nl" })])?.by).toBe("email");
    expect(m([acc("e", { email: "x@acme.nl" }), acc("n", { name: "ACME" })])?.by).toBe("name");
    expect(m([acc("n", { name: "ACME" }), acc("r", { externalRef: "xbb:acme" })])).toEqual({ accountId: "r", by: "externalRef" });
  });

  it("ignores an ambiguous key and warns", () => {
    const row = buildImportPlan(
      [A([{ name: "Acme" }])],
      ctx({ accounts: [acc("1", { name: "Acme" }), acc("2", { name: "acme" })] }),
      NOW
    ).rows[0];
    expect(row.match).toBeNull();
    expect(row.action).toBe("create");
    expect(row.warnings.map((w) => w.code)).toContain("ambiguousMatch");
  });

  it("previews fill-empty fields for merges", () => {
    const row = buildImportPlan(
      [A([{ name: "Acme", phone: "+31 20 123 4567", email: "a@acme.nl" }])],
      ctx({ accounts: [acc("1", { name: "Acme", phone: "x" })] }),
      NOW
    ).rows[0];
    expect(row.action).toBe("merge");
    expect(row.filledFieldsPreview).toEqual(["email"]);
  });

  it("flags truncated context and long descriptions", () => {
    const row = buildImportPlan([A([{ name: "Acme", notes: "x".repeat(9000) }])], ctx({ truncated: true }), NOW).rows[0];
    expect(row.warnings.map((w) => w.code)).toContain("descriptionTruncated");
    expect(row.fields.description!.length).toBeLessThanOrEqual(8000);
  });
});

describe("owners", () => {
  const users = [
    { id: "u1", fullName: "Ann Lee", email: "ann.lee@oboya.com" },
    { id: "u2", fullName: "Bob Ray", email: "bobby@oboya.com" },
  ];
  it("matches by full name, email local part and email", () => {
    expect(matchOwner("ann  lee", users)).toBe("u1");
    expect(matchOwner("Bobby", users)).toBe("u2");
    expect(matchOwner("BOBBY@oboya.com", users)).toBe("u2");
    expect(matchOwner("Nobody", users)).toBeNull();
    expect(matchOwner("", users)).toBeNull();
  });
  it("lists distinct owner names with auto matches", () => {
    const plan = buildImportPlan(
      [A([{ name: "X", owner: "Ann Lee" }, { name: "Y", owner: "Ann Lee" }, { name: "Z", owner: "Ghost" }])],
      ctx({ users }),
      NOW
    );
    expect(plan.ownerNames).toEqual([
      { name: "Ann Lee", count: 2, autoUserId: "u1" },
      { name: "Ghost", count: 1, autoUserId: null },
    ]);
  });
});

describe("dedupe safety", () => {
  it("links A and B via a shared phone despite different names and keeps both names", () => {
    const plan = buildImportPlan(
      [
        A([{ name: "Alpha Trading", owner: "Ann", phone: "+31 20 555 1234" }]),
        B([{ name: "Beta Holdings", prevOwner: "Bob", phone: "020 555 1234" }]),
      ],
      ctx(),
      NOW
    );
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0].display.memberCount).toBe(2);
    expect(plan.rows[0].display.alsoKnownAs).toEqual(["Beta Holdings"]);
    expect(plan.rows[0].fields.description).toContain("Also imported as: Beta Holdings");
  });

  it("does not merge customers with empty name keys", () => {
    const plan = buildImportPlan([A([{ name: "***", phone: "+31 20 555 1234" }, { name: "---", phone: "+31 20 555 1234" }])], ctx(), NOW);
    expect(plan.rows).toHaveLength(2);
    expect(plan.rows.every((r) => r.error === "missingName")).toBe(true);
  });

  it("does not link via phone when countries differ", () => {
    const plan = buildImportPlan(
      [
        A([{ name: "One Ltd", phone: "+1 555 123 4567", country: "美国United States" }]),
        B([{ name: "Two Ltd", phone: "+1 555 123 4567", country: "德国Germany" }]),
      ],
      ctx(),
      NOW
    );
    expect(plan.rows).toHaveLength(2);
  });

  it("exposes truncation at plan level only", () => {
    const plan = buildImportPlan([A([{ name: "Solo" }])], ctx({ truncated: true }), NOW);
    expect(plan.truncated).toBe(true);
    expect(plan.rows[0].warnings.some((w) => w.code === "existingTruncated")).toBe(false);
  });
});
