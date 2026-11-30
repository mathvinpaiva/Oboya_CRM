import { describe, expect, it } from "vitest";
import { parseCatalogPage } from "../catalog-schema";

const TS = "2026-11-30T12:00:00.123456+00:00";
const item = (id: string, over: Record<string, unknown> = {}) => ({
  id, sku: `S-${id}`, status: "published", deletedAt: null, updatedAt: TS,
  name: { en: "N", "pt-BR": "", es: "", "zh-CN": "" },
  shortDescription: { en: "", "pt-BR": "", es: "", "zh-CN": "" },
  brandId: null, categoryId: "c", subcategoryId: "", saleMode: "stock", moq: 1,
  prices: { BRL: 1.5 }, enabledCountries: { BR: true }, availability: { BR: true },
  stockStatus: "in_stock", stockQuantity: null, unlimitedStock: true,
  colorVariants: [{ id: "v", name: { en: "R", "pt-BR": "", es: "", "zh-CN": "" } }], tags: ["t"], imageUrl: "https://x.test/a.png",
  ...over,
});
const HOSTS = ["x.test"];
const ok = (r: ReturnType<typeof parseCatalogPage>) => {
  if ("error" in r) throw new Error(r.error);
  return r;
};

describe("parseCatalogPage", () => {
  it("parses a valid page and keeps updatedAt byte-identical", () => {
    const r = ok(parseCatalogPage({ items: [item("a")], nextCursor: "abc" }));
    expect(r.items).toHaveLength(1);
    expect(r.items[0].updatedAt).toBe(TS);
    expect(r.nextCursor).toBe("abc");
  });

  it("skips bad items, counts them, keeps their ids as seen, never stores values", () => {
    const r = ok(parseCatalogPage({
      items: [
        item("good"),
        item("ts", { updatedAt: "yesterday" }),
        item("tag", { tags: ["x".repeat(101)] }),
        { nope: true },
      ],
      nextCursor: null,
    }));
    expect(r.items.map((i) => i.id)).toEqual(["good"]);
    expect(r.skipped).toBe(3);
    expect(r.seenIds).toEqual(["ts", "tag"]);
    expect(r.samples).toHaveLength(3);
    expect(JSON.stringify(r.samples)).not.toContain("yesterday");
  });

  it("skips duplicate ids and skus", () => {
    const r = ok(parseCatalogPage({ items: [item("a"), item("a"), item("b", { sku: "S-a" })], nextCursor: null }));
    expect(r.items.map((i) => i.id)).toEqual(["a"]);
    expect(r.skipped).toBe(2);
    expect(r.seenIds).toEqual(["b"]);
  });

  it("rejects a bad envelope or cursor", () => {
    for (const bad of [null, [], { items: "x", nextCursor: null }, { items: [], nextCursor: "a b" }, { items: [], nextCursor: "x".repeat(701) }, { items: Array(201).fill({}), nextCursor: null }]) {
      expect(parseCatalogPage(bad)).toEqual({ error: "invalid_response" });
    }
  });

  it("drops invalid price entries but keeps the item", () => {
    const r = ok(parseCatalogPage({ items: [item("a", { prices: { BRL: 2, USD: -1, eur: 1, GBP: "x", JPY: null } })], nextCursor: null }));
    expect(r.items[0].prices).toEqual({ BRL: 2 });
    expect(r.skipped).toBe(0);
  });

  it("keeps images only on allowed hosts with https, else null (item kept)", () => {
    const p = (url: string) => ok(parseCatalogPage({ items: [item("a", { imageUrl: url })], nextCursor: null }, HOSTS));
    expect(p("https://x.test/a.png").items[0].imageUrl).toBe("https://x.test/a.png");
    for (const bad of ["http://x.test/a.png", "https://evil.test/a.png", "javascript:alert(1)", "not a url"]) {
      const r = p(bad);
      expect([r.items[0].imageUrl, r.skipped]).toEqual([null, 0]);
    }
    expect(ok(parseCatalogPage({ items: [item("a")], nextCursor: null })).items[0].imageUrl).toBeNull();
  });

  it("rejects NUL and control characters in ids and strings", () => {
    const r = ok(parseCatalogPage({
      items: [
        item("nul\u0000"),
        item("c0\u0001"),
        item("c1\u0085"),
        item("n1", { name: { en: "a\u0000b", "pt-BR": "", es: "", "zh-CN": "" } }),
        item("n2", { tags: ["x\u009fy"] }),
        item("n3", { sku: "a\u0007" }),
        item("ok", { shortDescription: { en: "line1\nline2\ttab", "pt-BR": "", es: "", "zh-CN": "" } }),
      ],
      nextCursor: null,
    }));
    expect(r.items.map((i) => i.id)).toEqual(["ok"]);
    expect(r.skipped).toBe(6);
    expect(r.seenIds).toEqual(["n1", "n2", "n3"]);
  });

  it("requires timestamps that are real instants", () => {
    const bad = ["2026-02-30T00:00:00Z", "2026-13-01T00:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:60:00Z", "2026-01-01T00:00:00+99:00", "2025-02-29 00:00:00+00"];
    const r = ok(parseCatalogPage({ items: [...bad.map((u, i) => item(`b${i}`, { updatedAt: u })), item("d", { deletedAt: "2026-04-31T00:00:00Z" }), item("g1", { updatedAt: "2028-02-29 10:00:00.5+0530" }), item("g2", { updatedAt: "2026-01-01T00:00:00Z" })], nextCursor: null }));
    expect(r.items.map((i) => i.id)).toEqual(["g1", "g2"]);
    expect(r.skipped).toBe(7);
  });

  it("skips an item whose serialized size exceeds the DB limit", () => {
    const big = Array.from({ length: 100 }, () => "x".repeat(100));
    const huge = item("big", { tags: big, colorVariants: Array.from({ length: 100 }, (_, i) => ({ id: `v${i}`, name: { en: "e".repeat(500), "pt-BR": "p".repeat(500), es: "", "zh-CN": "" } })) });
    const r = ok(parseCatalogPage({ items: [huge, item("small")], nextCursor: null }));
    expect(r.items.map((i) => i.id)).toEqual(["small"]);
    expect(r.samples[0]).toEqual({ id: "big", issue: "item:too_large" });
    // multi-byte text counts in bytes, not characters
    const cjk = item("cjk", { colorVariants: Array.from({ length: 100 }, (_, i) => ({ id: `v${i}`, name: { en: "中".repeat(160), "pt-BR": "", es: "", "zh-CN": "" } })) });
    expect(ok(parseCatalogPage({ items: [cjk], nextCursor: null })).skipped).toBe(1);
  });
});
