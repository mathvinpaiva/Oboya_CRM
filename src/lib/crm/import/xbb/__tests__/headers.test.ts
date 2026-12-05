import { describe, expect, it } from "vitest";
import { findHeader } from "../headers";
import { makeXbbRows } from "./fixtures";

describe("findHeader", () => {
  it("builds paths from the merged 3-level header and detects both formats", () => {
    const a = findHeader(makeXbbRows({ format: "mine", customers: [] }))!;
    expect(a.format).toBe("mine");
    expect(a.firstDataRow).toBe(4);
    expect(a.paths).toContain("客户电话/电话");
    expect(a.paths).toContain("客户地址/详细地址");
    expect(a.paths).toContain("添加联系人/联系电话/电话");
    expect(a.paths).toContain("添加联系人/邮箱");
    expect(a.paths).toContain("邮箱");

    const b = findHeader(makeXbbRows({ format: "pool", customers: [] }))!;
    expect(b.format).toBe("pool");
    expect(b.paths[0]).toBe("前负责人");
    expect(b.paths).toContain("客户电话/电话");
  });

  it("strips markers and rejects unknown header sets", () => {
    const rows = [["*客户名称", "^ 邮箱"], [null, null], [null, null]];
    const h = findHeader(rows)!;
    expect(h.paths).toEqual(["客户名称", "邮箱"]);
    expect(h.format).toBeNull();
    expect(findHeader([["x"], ["y"]])).toBeNull();
  });
});
