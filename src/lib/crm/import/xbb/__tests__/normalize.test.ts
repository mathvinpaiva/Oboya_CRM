import { describe, expect, it } from "vitest";
import { dateCell, nameKey, normalizeWebsite, phoneKey, splitEmails, splitPhones } from "../normalize";

describe("normalize", () => {
  it("splits emails on spaces and separators", () => {
    expect(splitEmails("info@pabst.ie   plants@pabst.ie").valid).toHaveLength(2);
    expect(splitEmails("A@B.com;a@b.com, x").invalid).toEqual(["x"]);
  });
  it("splits and validates phones", () => {
    expect(splitPhones("+593 2 123 4567/099 765 4321").phones).toHaveLength(2);
    expect(splitPhones("Azur Roses").rejected).toEqual(["Azur Roses"]);
    expect(splitPhones("no tel No. 43").rejected).toHaveLength(1);
    expect(phoneKey("+593 2 123 4567")).toBe("21234567");
    expect(phoneKey("12345")).toBeNull();
  });
  it("normalizes websites", () => {
    expect(normalizeWebsite("www.x.com")).toEqual({ url: "https://www.x.com", domainKey: "x.com" });
    expect(normalizeWebsite("not a url")).toBeNull();
    expect(normalizeWebsite("ftp://x.com")).toBeNull();
    expect(normalizeWebsite("https://gmail.com")?.domainKey).toBeNull();
  });
  it("name key ignores case, spacing and punctuation", () => {
    expect(nameKey("ACME, Ltd.")).toBe(nameKey("acme ltd"));
  });
  it("normalizes dates", () => {
    expect(dateCell(new Date(Date.UTC(2025, 0, 2, 3, 4)))).toBe("2025-01-02 03:04");
    expect(dateCell("2025/1/2")).toBe("2025-01-02 00:00");
    expect(dateCell(45658)).toBe("2025-01-01 00:00");
    expect(dateCell("一周内")).toBe("一周内");
  });
});
