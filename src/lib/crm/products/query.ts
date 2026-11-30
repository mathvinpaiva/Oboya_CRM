import { z } from "zod";

export const PRODUCTS_PAGE_SIZE = 50;
export const PRODUCT_SORTS = ["name", "sku", "updated"] as const;
export const PRODUCT_ACTIVE = ["active", "inactive", "all"] as const;

export type ProductsQuery = {
  q: string;
  category: string;
  subcategory: string;
  active: (typeof PRODUCT_ACTIVE)[number];
  page: number;
  sort: (typeof PRODUCT_SORTS)[number];
  dir: "asc" | "desc";
};

export const DEFAULT_PRODUCTS_QUERY: ProductsQuery = {
  q: "",
  category: "",
  subcategory: "",
  active: "active",
  page: 1,
  sort: "name",
  dir: "asc",
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const idField = z.string().trim().min(1).max(200);

/** Lenient: an invalid value falls back to its default instead of failing the page. */
function pick<T>(schema: z.ZodType<T>, raw: unknown, fallback: T): T {
  const r = schema.safeParse(raw);
  return r.success ? r.data : fallback;
}

export function parseProductsQuery(sp: Record<string, string | string[] | undefined>): ProductsQuery {
  const d = DEFAULT_PRODUCTS_QUERY;
  return {
    q: pick(z.string().trim().max(100), first(sp.q), d.q),
    category: pick(idField, first(sp.category), d.category),
    subcategory: pick(idField, first(sp.subcategory), d.subcategory),
    active: pick(z.enum(PRODUCT_ACTIVE), first(sp.active), d.active),
    page: pick(z.coerce.number().int().min(1).max(1000), first(sp.page), d.page),
    sort: pick(z.enum(PRODUCT_SORTS), first(sp.sort), d.sort),
    dir: pick(z.enum(["asc", "desc"]), first(sp.dir), d.dir),
  };
}

/** Escapes LIKE wildcards and lowercases (search_text is stored lowercase). */
export function likePattern(q: string): string {
  return `%${q.toLowerCase().replace(/[\\%_*]/g, (c) => `\\${c}`)}%`;
}

/** Query string for a query, omitting defaults. */
export function productsQueryString(q: ProductsQuery): string {
  const p = new URLSearchParams();
  const d = DEFAULT_PRODUCTS_QUERY;
  for (const k of ["q", "category", "subcategory", "active", "sort", "dir"] as const) {
    if (q[k] !== d[k]) p.set(k, q[k]);
  }
  if (q.page !== d.page) p.set("page", String(q.page));
  return p.toString();
}
