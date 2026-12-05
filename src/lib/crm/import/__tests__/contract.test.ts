import { describe, expect, it } from "vitest";
import { ImportBatchRequestSchema, XBB_BATCH_MAX, XBB_CONTACTS_MAX } from "../contract";

const uuid = "00000000-0000-4000-8000-000000000001";
const row = (key: string, over: Record<string, unknown> = {}) => ({
  clientKey: key,
  action: "create",
  matchId: null,
  externalRef: `xbb:${key}`,
  ownerId: uuid,
  fields: { name: "Acme", type: "prospect" },
  contacts: [],
  ...over,
});
const ok = (rows: unknown[]) => ImportBatchRequestSchema.safeParse({ entityId: null, rows }).success;

describe("ImportBatchRequestSchema", () => {
  it("accepts a valid row", () => expect(ok([row("a1")])).toBe(true));
  it("rejects a bad externalRef", () => {
    expect(ok([row("a1", { externalRef: "abc" })])).toBe(false);
    expect(ok([row("a1", { externalRef: "xbb:a b" })])).toBe(false);
  });
  it("rejects an oversized name", () => {
    expect(ok([row("a1", { fields: { name: "x".repeat(201), type: "prospect" } })])).toBe(false);
  });
  it("rejects more than the max rows", () => {
    expect(ok(Array.from({ length: XBB_BATCH_MAX + 1 }, (_, i) => row(`k${i}`)))).toBe(false);
  });
  it("rejects too many contacts", () => {
    const contacts = Array.from({ length: XBB_CONTACTS_MAX + 1 }, () => ({ lastName: "L" }));
    expect(ok([row("a1", { contacts })])).toBe(false);
  });
  it("rejects duplicate clientKeys", () => expect(ok([row("a1"), row("a1")])).toBe(false));
  it("rejects merge without matchId", () => {
    expect(ok([row("a1", { action: "merge", matchId: null })])).toBe(false);
    expect(ok([row("a1", { action: "merge", matchId: uuid })])).toBe(true);
  });
});
