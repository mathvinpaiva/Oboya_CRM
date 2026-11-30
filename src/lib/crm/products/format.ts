export type LocalizedText = Partial<Record<string, string>> | null | undefined;

/** Locale, then en, then any non-empty value, then the fallback (the sku). */
export function localized(text: LocalizedText, locale: string, fallback = ""): string {
  if (!text) return fallback;
  return text[locale]?.trim() || text.en?.trim() || Object.values(text).find((v) => v?.trim())?.trim() || fallback;
}

export function formatPrice(amount: number, currency: string, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function countryLabel(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

export function formatDateTime(iso: string | null | undefined, locale: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(d);
}

/** Currency entries sorted by code, valid numbers only. */
export function priceEntries(prices: Record<string, unknown> | null | undefined): Array<[string, number]> {
  return Object.entries(prices ?? {})
    .filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]))
    .sort(([a], [b]) => a.localeCompare(b));
}
