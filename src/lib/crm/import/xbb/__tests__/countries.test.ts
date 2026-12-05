import { describe, expect, it } from "vitest";
import { resolveCountry } from "../countries";

describe("resolveCountry", () => {
  it.each([
    ["厄瓜多尔Ecuador", "EC"],
    ["英国England", "GB"],
    ["荷兰Holand", "NL"],
    ["阿拉伯联合酋长国（阿联酋）United Arab Emirates", "AE"],
    ["突尼斯Tunis", "TN"],
    ["美国America", "US"],
    ["中国", "CN"],
    ["Germany", "DE"],
  ])("%s -> %s", (raw, code) => {
    expect(resolveCountry(raw).code).toBe(code);
  });
  it("returns null for unknown", () => {
    expect(resolveCountry("Atlantis").code).toBeNull();
  });
});
