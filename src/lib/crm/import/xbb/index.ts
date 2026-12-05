import type { ReadXbbWorkbook } from "./types";

/** Lazy: `read-excel-file` is only loaded when a file is actually read. */
export const readXbbWorkbook: ReadXbbWorkbook = async (file) => (await import("./read-xlsx")).readXbbWorkbook(file);

export { parseXbbSheet } from "./parse";
export { buildImportPlan } from "./plan";
export { toBatches } from "./batches";
export { runImport } from "./runner";
export { reportToCsv } from "./csv";
export type * from "./types";
