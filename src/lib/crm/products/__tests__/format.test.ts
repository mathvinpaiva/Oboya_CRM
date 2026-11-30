import { describe, expect, it } from "vitest";
import { countryLabel, formatDateTime, formatPrice, localized, priceEntries } from "../format";

describe("localized", () => {
  const name = { en: "Rose", "pt-BR": "", es: "Rosa", "zh-CN": "" };
  it("prefers the locale, then en, then any value, then fallback", () => {
    expect(localized(name, "es")).toBe("Rosa");
    expect(localized(name, "pt-BR")).toBe("Rose");
    expect(localized({ en: "", es: "Rosa" }, "pt-BR")).toBe("Rosa");
    expect(localized({ en: " " }, "en", "SKU-1")).toBe("SKU-1");
    expect(localized(null, "en", "SKU-1")).toBe("SKU-1");
  });
});

describe("formatPrice", () => {
  it("formats known currencies", () => {
    expect(formatPrice(10, "USD", "en")).toBe("$10.00");
  });
  it("falls back for an unknown code", () => {
    expect(formatPrice(10, "??", "en")).toBe("?? 10.00");
  });
});

describe("misc", () => {
  it("countryLabel", () => {
    expect(countryLabel("br", "en")).toBe("Brazil");
    expect(countryLabel("zz!", "en")).toBeTruthy();
  });
  it("formatDateTime handles null and invalid", () => {
    expect(formatDateTime(null, "en")).toBe("");
    expect(formatDateTime("nope", "en")).toBe("");
    expect(formatDateTime("2026-11-30T12:00:00Z", "en")).toContain("2026");
  });
  it("priceEntries sorts and drops invalid", () => {
    expect(priceEntries({ USD: 1, BRL: 2, EUR: "x", GBP: NaN })).toEqual([["BRL", 2], ["USD", 1]]);
  });
});
