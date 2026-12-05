import { describe, expect, it } from "vitest";
import writeXlsxFile from "write-excel-file/node";
import { parseXbbSheet } from "../parse";
import { readXbbWorkbook } from "../read-xlsx";
import { makeXbbRows } from "./fixtures";

const cell = (v: unknown) => (v == null ? null : { value: typeof v === "number" ? v : String(v) });

async function workbook(sheets: { sheet: string; rows: unknown[][] }[]): Promise<File> {
  const buf = await writeXlsxFile(sheets.map((s) => ({ sheet: s.sheet, data: s.rows.map((r) => r.map(cell)) }))).toBuffer();
  return new File([new Uint8Array(buf)], "x.xlsx");
}

describe("readXbbWorkbook", () => {
  it("reads the 导入文档 sheet, not the first one", async () => {
    const rows = makeXbbRows({ format: "mine", customers: [{ name: "Acme", owner: "Ann", phone: "+31 20 123 4567" }] });
    const file = await workbook([
      { sheet: "hiddenSheet1", rows: [["junk"]] },
      { sheet: "导入文档", rows },
    ]);
    const parsed = parseXbbSheet(await readXbbWorkbook(file), "x.xlsx");
    expect(parsed.format).toBe("mine");
    expect(parsed.customers[0].name).toBe("Acme");
    expect(parsed.customers[0].phones).toEqual(["+31 20 123 4567"]);
  });

  it("falls back to the first sheet", async () => {
    const rows = makeXbbRows({ format: "pool", customers: [{ name: "Acme" }] });
    const parsed = parseXbbSheet(await readXbbWorkbook(await workbook([{ sheet: "Sheet1", rows }])), "x.xlsx");
    expect(parsed.format).toBe("pool");
  });
});
