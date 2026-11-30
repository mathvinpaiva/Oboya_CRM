import { describe, expect, it } from "vitest";
import { DEFAULT_PRODUCTS_QUERY, likePattern, parseProductsQuery, productsQueryString } from "../query";

describe("parseProductsQuery", () => {
  it("returns defaults for empty input", () => {
    expect(parseProductsQuery({})).toEqual(DEFAULT_PRODUCTS_QUERY);
  });
  it("parses valid values and takes the first of arrays", () => {
    const q = parseProductsQuery({ q: [" Rose ", "x"], active: "all", page: "3", sort: "sku", dir: "desc", category: "c1" });
    expect(q).toMatchObject({ q: "Rose", active: "all", page: 3, sort: "sku", dir: "desc", category: "c1" });
  });
  it("falls back on invalid values", () => {
    const q = parseProductsQuery({ q: "x".repeat(101), active: "nope", page: "0", sort: "id; drop", dir: "up" });
    expect(q).toEqual(DEFAULT_PRODUCTS_QUERY);
    expect(parseProductsQuery({ page: "1001" }).page).toBe(1);
  });
});

describe("likePattern", () => {
  it("escapes wildcards and lowercases", () => {
    expect(likePattern("A_B%C\\")).toBe("%a\\_b\\%c\\\\%");
  });
});

describe("productsQueryString", () => {
  it("omits defaults and round-trips", () => {
    expect(productsQueryString(DEFAULT_PRODUCTS_QUERY)).toBe("");
    const q = { ...DEFAULT_PRODUCTS_QUERY, q: "rose", page: 2, active: "all" as const };
    const sp = Object.fromEntries(new URLSearchParams(productsQueryString(q)));
    expect(parseProductsQuery(sp)).toEqual(q);
  });
});
