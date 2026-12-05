import type { XbbFormat } from "./types";
import { cellStr } from "./normalize";

export type HeaderInfo = {
  /** Index of the first data row. */
  firstDataRow: number;
  paths: string[];
  format: XbbFormat | null;
};

/** Drops required/format markers and every kind of whitespace. */
export const cleanHeader = (v: unknown) => cellStr(v).replace(/[*^\s]/g, "");

/** Finds the 客户名称 row among the first 10 rows and builds `a/b/c` column paths from the 3 header rows. */
export function findHeader(rows: unknown[][]): HeaderInfo | null {
  for (let i = 0; i < Math.min(10, rows.length); i++) {
    if (!rows[i].some((c) => cleanHeader(c) === "客户名称")) continue;
    const L = [rows[i], rows[i + 1] ?? [], rows[i + 2] ?? []];
    const width = Math.max(...L.map((r) => r.length));
    const paths: string[] = [];
    let p1 = "";
    let p2 = "";
    let p3 = "";
    for (let c = 0; c < width; c++) {
      const r1 = cleanHeader(L[0][c]);
      const r2 = cleanHeader(L[1][c]);
      const r3 = cleanHeader(L[2][c]);
      // merged cells arrive empty beyond the top-left cell: fill only while the parent is unchanged
      const l1 = r1 || p1;
      const ch1 = r1 !== "";
      let l2 = "";
      let ch2 = true;
      if (r2) l2 = r2;
      else if (!ch1) {
        l2 = p2;
        ch2 = false;
      }
      const l3 = r3 || (!ch2 ? p3 : "");
      paths.push([l1, l2, l3].filter(Boolean).join("/"));
      p1 = l1;
      p2 = l2;
      p3 = l3;
    }
    const set = new Set(paths);
    const format: XbbFormat | null =
      set.has("前负责人") || set.has("公海退回时间")
        ? "pool"
        : set.has("负责人") && set.has("分配时间")
          ? "mine"
          : null;
    return { firstDataRow: i + 3, paths, format };
  }
  return null;
}

const CONTACT = "添加联系人/";

/** Column lookup by path (never by index). Account-level lookups ignore the 添加联系人 group. */
export function makeColumns(paths: string[]) {
  const exact = new Map<string, number>();
  paths.forEach((p, i) => {
    if (p && !exact.has(p)) exact.set(p, i);
  });
  const account = (...keys: string[]): number => {
    for (const k of keys) {
      const i = exact.get(k);
      if (i !== undefined) return i;
    }
    for (const k of keys) {
      const i = paths.findIndex((p) => !p.startsWith(CONTACT) && p.endsWith(`/${k}`));
      if (i >= 0) return i;
    }
    return -1;
  };
  const contact = (...keys: string[]): number => {
    for (const k of keys) {
      const i = paths.findIndex((p) => p.startsWith(CONTACT) && (p === CONTACT + k || p.endsWith(`/${k}`)));
      if (i >= 0) return i;
    }
    return -1;
  };
  const contactGroup = (group: string): number[] =>
    paths.flatMap((p, i) => (p.startsWith(`${CONTACT}${group}/`) ? [i] : []));
  return { account, contact, contactGroup };
}
export type Columns = ReturnType<typeof makeColumns>;
