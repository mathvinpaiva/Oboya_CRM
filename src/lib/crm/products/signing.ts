import { createHmac } from "node:crypto";

export const CURSOR_RE = /^[A-Za-z0-9_-]{1,700}$/;

/** `t=<unix>,v1=<hex HMAC-SHA256 of "<t>.GET.<path><search>">` (website Contract B). */
export function signCatalogRequest(secret: string, pathAndSearch: string, unixSeconds: number): string {
  const sig = createHmac("sha256", secret).update(`${unixSeconds}.GET.${pathAndSearch}`).digest("hex");
  return `t=${unixSeconds},v1=${sig}`;
}

/** `?limit=N` plus `&cursor=<c>`; the cursor is validated so it needs no encoding. */
export function buildCatalogSearch(limit: number, cursor: string | null): string {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("invalid_limit");
  if (cursor === null) return `?limit=${limit}`;
  if (!CURSOR_RE.test(cursor)) throw new Error("invalid_cursor");
  return `?limit=${limit}&cursor=${cursor}`;
}
