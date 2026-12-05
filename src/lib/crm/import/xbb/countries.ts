const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const ALIASES: Record<string, string> = {
  england: "GB", scotland: "GB", wales: "GB", britain: "GB", greatbritain: "GB", uk: "GB",
  holand: "NL", holland: "NL", netherlands: "NL", thenetherlands: "NL",
  america: "US", usa: "US", us: "US", unitedstatesofamerica: "US",
  tunis: "TN", uae: "AE", korea: "KR", southkorea: "KR", czechrepublic: "CZ", turkey: "TR",
  ivorycoast: "CI", hongkong: "HK", macau: "MO", macao: "MO", russia: "RU", vietnam: "VN",
  burma: "MM", laos: "LA", espana: "ES", deutschland: "DE", brasil: "BR", columbia: "CO",
  italia: "IT", swaziland: "SZ", palestine: "PS", taiwan: "TW", singapura: "SG",
};

let reverse: Map<string, string> | null = null;
function reverseNames(): Map<string, string> {
  if (reverse) return reverse;
  const map = new Map<string, string>();
  const skip = new Set(["EU", "UN", "ZZ", "EZ", "QO", "DD", "AN", "BU", "CS", "FX", "NT", "SU", "TP", "YD", "YU", "ZR"]);
  for (const locale of ["en", "zh"]) {
    let dn: Intl.DisplayNames;
    try {
      dn = new Intl.DisplayNames(locale, { type: "region", fallback: "none" });
    } catch {
      continue;
    }
    for (let a = 65; a <= 90; a++) {
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        if (skip.has(code)) continue;
        const name = dn.of(code);
        if (name && name !== code) {
          const k = locale === "en" ? fold(name) : name;
          if (!map.has(k)) map.set(k, code);
        }
      }
    }
  }
  reverse = map;
  return map;
}

const LATIN = /[A-Za-z][A-Za-z .&'-]*/g;

/** `厄瓜多尔Ecuador`, `阿拉伯联合酋长国（阿联酋）United Arab Emirates` -> ISO alpha-2 (or null) plus the two name parts. */
export function resolveCountry(raw: string): { code: string | null; cjk: string; latin: string } {
  const text = raw.normalize("NFKC").replace(/\([^)]*\)/g, " ");
  const latin = (text.match(LATIN)?.[0] ?? "").trim();
  const cjk = text.replace(LATIN, " ").replace(/\s+/g, " ").trim();
  const map = reverseNames();
  const lk = fold(latin);
  let code: string | null = null;
  if (lk) code = ALIASES[lk] ?? map.get(lk) ?? null;
  if (!code && cjk) code = map.get(cjk.replace(/\s/g, "")) ?? null;
  if (!code && /^[A-Z]{2}$/.test(raw.trim()) && [...map.values()].includes(raw.trim())) code = raw.trim();
  return { code, cjk, latin };
}
