import { z } from "zod";
import { CURSOR_RE } from "./signing";

// Same pattern as the website's catalog-export.server.ts (TS_RE). Timestamps stay strings.
const TS_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
const ID_RE = /^[^"\\,()\u0000-\u001f\u007f]+$/;
const KEY_RE = /^[A-Za-z0-9_-]{1,40}$/;
// DB limit is pg_column_size <= 65536; stay well under it (jsonb is a little larger than its text).
const MAX_ITEM_BYTES = 48_000;

// NUL (rejected by jsonb/text) and C0/C1 controls, except tab, LF and CR in free text.
const BAD_TEXT_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const str = (max: number) => z.string().max(max).refine((v) => !BAD_TEXT_RE.test(v), "control");
const idSchema = z.string().min(1).max(200).regex(ID_RE).regex(/^[^\u0080-\u009f]+$/);
const loc = (max: number) => z.object({ en: str(max), "pt-BR": str(max), es: str(max), "zh-CN": str(max) });

/** Matches the website's TS_RE and must be a real instant that Postgres accepts (no 2026-02-30). */
function validTs(v: string): boolean {
  if (!TS_RE.test(v)) return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-](\d{2}):?(\d{2})?)$/.exec(v);
  if (!m) return false;
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number);
  if (y < 1 || mo < 1 || mo > 12 || h > 23 || mi > 59 || se > 59) return false;
  if (d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return false;
  const oh = m[7] === undefined ? 0 : Number(m[7]);
  const om = m[8] === undefined ? 0 : Number(m[8]);
  return oh <= 15 && om <= 59;
}
const ts = z.string().refine(validTs, "timestamp");

/** The image is kept only for https (or http://localhost outside production) on an allowed host. */
function safeImage(v: string | null, hosts: ReadonlySet<string>): string | null {
  if (!v) return null;
  try {
    const u = new URL(v);
    const local = process.env.NODE_ENV !== "production" && u.protocol === "http:" && u.hostname === "localhost";
    return (u.protocol === "https:" || local) && hosts.has(u.host) ? v : null;
  } catch {
    return null;
  }
}

/** Valid currency entries only; a bad entry is dropped, not the item. */
const pricesSchema = z.record(z.string(), z.unknown()).transform((r) => {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(r)) {
    if (/^[A-Z]{3}$/.test(k) && typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
});

export const CatalogItemSchema = z.object({
  id: idSchema,
  sku: str(200),
  status: str(32),
  deletedAt: ts.nullable(),
  updatedAt: ts,
  name: loc(500),
  shortDescription: loc(5000),
  brandId: str(200).nullable(),
  categoryId: str(200),
  subcategoryId: str(200),
  saleMode: z.enum(["stock", "quote"]),
  moq: z.number().int().min(1).max(2_147_483_647),
  prices: pricesSchema,
  enabledCountries: z.record(z.string().regex(KEY_RE), z.boolean()),
  availability: z.record(z.string().regex(KEY_RE), z.boolean()),
  stockStatus: str(32),
  stockQuantity: z.number().int().min(-2_147_483_648).max(2_147_483_647).nullable(),
  unlimitedStock: z.boolean(),
  colorVariants: z.array(z.object({ id: str(200), name: loc(500) })).max(100),
  tags: z.array(str(100)).max(100),
  imageUrl: z.string().max(2000).nullable().catch(null),
});
export type CatalogItem = z.infer<typeof CatalogItemSchema>;

const EnvelopeSchema = z.object({
  items: z.array(z.unknown()).max(200),
  nextCursor: z.string().regex(CURSOR_RE).nullable(),
});

export type SkipSample = { id?: string; issue: string };
export type ParsedPage = {
  items: CatalogItem[];
  /** Ids of skipped items that still carry a valid id (kept alive in sweeps). */
  seenIds: string[];
  skipped: number;
  /** Issue codes only (field and zod code), never values; at most 5. */
  samples: SkipSample[];
  nextCursor: string | null;
};

export function parseCatalogPage(json: unknown, imageHosts: readonly string[] = []): ParsedPage | { error: "invalid_response" } {
  const hosts = new Set(imageHosts);
  const env = EnvelopeSchema.safeParse(json);
  if (!env.success) return { error: "invalid_response" };

  const items: CatalogItem[] = [];
  const seenIds: string[] = [];
  const samples: SkipSample[] = [];
  const ids = new Set<string>();
  const skus = new Set<string>();
  let skipped = 0;
  const skip = (issue: string, id?: string) => {
    skipped++;
    if (id && !ids.has(id) && !seenIds.includes(id)) seenIds.push(id);
    if (samples.length < 5) samples.push(id ? { id, issue } : { issue });
  };

  for (const raw of env.data.items) {
    const rawId = raw && typeof raw === "object" ? idSchema.safeParse((raw as { id?: unknown }).id) : null;
    const validId = rawId?.success ? rawId.data : undefined;
    const parsed = CatalogItemSchema.safeParse(raw);
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      skip(`${String(i?.path[0] ?? "item")}:${i?.code ?? "invalid"}`, validId);
      continue;
    }
    const it = { ...parsed.data, imageUrl: safeImage(parsed.data.imageUrl, hosts) };
    if (ids.has(it.id)) skip("id:duplicate");
    else if (it.sku && skus.has(it.sku)) skip("sku:duplicate", it.id);
    else if (new TextEncoder().encode(JSON.stringify(it)).length > MAX_ITEM_BYTES) skip("item:too_large", it.id);
    else {
      ids.add(it.id);
      if (it.sku) skus.add(it.sku);
      items.push(it);
    }
  }
  return { items, seenIds: seenIds.filter((id) => !ids.has(id)), skipped, samples, nextCursor: env.data.nextCursor };
}
