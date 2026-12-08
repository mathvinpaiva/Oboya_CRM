/**
 * How the CRM decides that an Atlas company is one it already has. Pure functions, no I/O.
 *
 *   exact     the same registration number (CNPJ, CIPC...) in the same country: blocks the send;
 *   similar   a close name (and the same city when both sides have one): a warning, the seller decides.
 */

const LEGAL_WORDS = new Set([
  "pty", "ltd", "limited", "proprietary", "ltda", "sa", "cc", "inc", "npc", "me", "epp", "eireli", "llc", "gmbh", "bv", "co", "the",
]);

/** Lower case, no accents, "&" as "and", no punctuation, no legal suffix ("Flores (Pty) Ltd" = "flores"). */
export function normalizeName(value: string | null | undefined): string {
  if (!value) return "";
  const plain = value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/(?<=\b[a-z])\.(?=[a-z]\b)/g, "") // "s.a." is "sa", not two words
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return plain
    .split(" ")
    .filter((w) => w && !LEGAL_WORDS.has(w))
    .join(" ");
}

/** Registration number without punctuation, in upper case: "2015/123456/07" and "201512345607" are the same. */
export function normalizeRegistration(value: string | null | undefined): string {
  return (value ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

/** true / false when both cities are known, null when one of them is missing (no evidence either way). */
export function sameCity(a: string | null | undefined, b: string | null | undefined): boolean | null {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (!x || !y) return null;
  return x === y;
}

/** The external_ref of an Atlas company: `atlas:<country>:<key>` (key = the Atlas row id). */
export const ATLAS_REF_RE = /^atlas:[A-Z]{2}:[A-Za-z0-9._:-]{1,120}$/;

export function atlasRefCountry(ref: string): string | null {
  const m = /^atlas:([A-Z]{2}):/.exec(ref);
  return m ? m[1] : null;
}
