import { createHmac, timingSafeEqual } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCatalogSearch, signCatalogRequest } from "../signing";

// Verbatim from the website: src/lib/security/signed-request.ts (verifyCatalogSignature).
function parseSignatureHeader(header: string | null | undefined): { t: number; v1: string } | null {
  if (!header) return null;
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header);
  if (!match) return null;
  return { t: Number(match[1]), v1: match[2] };
}
function verifyCatalogSignature(input: { header: string | null | undefined; secret: string; pathname: string; search: string; nowSeconds: number }): boolean {
  const parsed = parseSignatureHeader(input.header);
  if (!parsed) return false;
  if (Math.abs(input.nowSeconds - parsed.t) > 300) return false;
  const expected = Buffer.from(createHmac("sha256", input.secret).update(`${parsed.t}.GET.${input.pathname}${input.search}`).digest("hex"), "hex");
  const received = Buffer.from(parsed.v1, "hex");
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

const secret = "s".repeat(32);
const now = 1_800_000_000;
const path = "/api/integrations/crm/products";

describe("signCatalogRequest", () => {
  it("matches the website vector", () => {
    const hex = createHmac("sha256", secret).update(`${now}.GET./p?limit=10`).digest("hex");
    expect(signCatalogRequest(secret, "/p?limit=10", now)).toBe(`t=${now},v1=${hex}`);
  });

  it("is accepted by the website verifier for cursor and empty searches", () => {
    const search = buildCatalogSearch(200, "abc_-123");
    expect(search).toBe("?limit=200&cursor=abc_-123");
    const h = signCatalogRequest(secret, path + search, now);
    expect(verifyCatalogSignature({ header: h, secret, pathname: path, search, nowSeconds: now })).toBe(true);
    const h2 = signCatalogRequest(secret, path, now);
    expect(verifyCatalogSignature({ header: h2, secret, pathname: path, search: "", nowSeconds: now })).toBe(true);
  });

  it("a one-byte change of search or path fails", () => {
    const h = signCatalogRequest(secret, `${path}?limit=200`, now);
    const v = (pathname: string, search: string) => verifyCatalogSignature({ header: h, secret, pathname, search, nowSeconds: now });
    expect(v(path, "?limit=200")).toBe(true);
    expect(v(path, "?limit=201")).toBe(false);
    expect(v(`${path}x`, "?limit=200")).toBe(false);
  });

  it("rejects bad cursors and limits", () => {
    expect(() => buildCatalogSearch(200, "a b")).toThrow();
    expect(() => buildCatalogSearch(200, "a&limit=1")).toThrow();
    expect(() => buildCatalogSearch(0, null)).toThrow();
  });
});
