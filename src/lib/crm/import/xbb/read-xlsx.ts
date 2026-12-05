// The only module that imports `read-excel-file`; always reached through `await import()`.
import { readSheet } from "read-excel-file/browser";
import { XBB_FILE_BYTES_MAX } from "../contract";

const SHEET = "导入文档";

/** Reads the 导入文档 sheet (falling back to the first sheet) as a raw 2D array. */
export async function readXbbWorkbook(file: File): Promise<unknown[][]> {
  if (file.size > XBB_FILE_BYTES_MAX) throw new Error("fileTooLarge");
  let data: unknown[][];
  try {
    data = (await readSheet(file, SHEET)) as unknown[][];
  } catch {
    try {
      data = (await readSheet(file, 1)) as unknown[][];
    } catch {
      throw new Error("sheetNotFound");
    }
  }
  return data;
}
