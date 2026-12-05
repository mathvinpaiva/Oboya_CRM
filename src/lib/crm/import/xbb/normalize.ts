import { z } from "zod";

const emailSchema = z.string().email();
export const isValidEmail = (v: string) => v.length <= 254 && emailSchema.safeParse(v).success;

function pad(n: number) {
  return String(n).padStart(2, "0");
}

/** `YYYY-MM-DD HH:mm` from a Date, using UTC fields (spreadsheet readers return wall time as UTC). */
export function formatDate(d: Date): string {
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** Cell to string: NFKC, trimmed, inner whitespace collapsed but newlines kept as "\n". */
export function cellRaw(v: unknown): string {
  if (v == null) return "";
  let s: string;
  if (v instanceof Date) s = formatDate(v);
  else if (typeof v === "number") s = Number.isFinite(v) ? String(v) : "";
  else s = String(v);
  return s
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

export const cellStr = (v: unknown) => cellRaw(v).replace(/\s+/g, " ").trim();

/** Date-ish cell: Date, Excel serial or `YYYY-MM-DD[ HH:mm]` text become `YYYY-MM-DD HH:mm`; other text is kept. */
export function dateCell(v: unknown): string {
  if (typeof v === "number" && v > 20000 && v < 80000) {
    return formatDate(new Date(Math.round((v - 25569) * 86400000)));
  }
  const s = cellStr(v);
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(s);
  if (!m) return s;
  return `${m[1]}-${pad(+m[2])}-${pad(+m[3])} ${pad(+(m[4] ?? 0))}:${m[5] ?? "00"}`;
}

export function nameKey(name: string): string {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "")
    .slice(0, 190);
}

export function splitEmails(raw: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const t of raw.split(/[\s;,，；/]+/)) {
    if (!t) continue;
    const e = t.toLowerCase();
    if (isValidEmail(e)) {
      if (!valid.includes(e)) valid.push(e);
    } else invalid.push(t);
  }
  return { valid, invalid };
}

const digitsOf = (s: string) => s.replace(/\D/g, "");

/** Last 8 digits when the number has at least 8 digits. */
export function phoneKey(phone: string): string | null {
  const d = digitsOf(phone);
  return d.length >= 8 ? d.slice(-8) : null;
}

export function splitPhones(raw: string): { phones: string[]; rejected: string[] } {
  const phones: string[] = [];
  const rejected: string[] = [];
  for (const part of raw.split(/[/;,、\n]+/)) {
    const t = part.trim();
    if (!t) continue;
    const digits = digitsOf(t).length;
    const chars = t.replace(/\s/g, "").length;
    if (digits >= 6 && digits / chars >= 0.6) {
      if (!phones.some((p) => digitsOf(p) === digitsOf(t))) phones.push(t.slice(0, 60));
    } else rejected.push(t);
  }
  return { phones, rejected };
}

const GENERIC_LABELS = new Set(
  "gmail googlemail hotmail outlook live yahoo icloud aol msn qq 163 126 sina sohu protonmail proton gmx yandex mail facebook instagram linkedin wechat weibo alibaba taobao tmall google".split(
    " "
  )
);

export function normalizeWebsite(raw: string): { url: string; domainKey: string | null } | null {
  let s = raw.trim().split(/\s+/)[0]?.replace(/[,;。]+$/, "") ?? "";
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname.includes(".")) return null;
  let url = u.href;
  if (u.pathname === "/" && !u.search && !u.hash) url = url.replace(/\/$/, "");
  if (url.length > 500) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const generic = host.split(".").some((l) => GENERIC_LABELS.has(l));
  return { url, domainKey: generic ? null : host };
}

export const URL_IN_TEXT = /(?:https?:\/\/|www\.)[^\s,;，；]+/i;
