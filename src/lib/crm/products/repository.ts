import type { CrmSupabaseClient } from "@/lib/supabase/server";
import { RepositoryError } from "@/lib/crm/objects/errors";
import type { LocalizedText } from "./format";
import { PRODUCTS_PAGE_SIZE, likePattern, type ProductsQuery } from "./query";

/** Read-only through the user-scoped client: RLS (products.view) decides visibility. */
export type ProductListRow = {
  id: string;
  sku: string | null;
  name: LocalizedText;
  category_id: string | null;
  subcategory_id: string | null;
  sale_mode: string | null;
  prices: Record<string, number> | null;
  is_active: boolean;
  image_url: string | null;
  synced_at: string;
  website_updated_at: string;
};

export type ProductDetailRow = ProductListRow & {
  short_description: LocalizedText;
  brand_id: string | null;
  moq: number | null;
  enabled_countries: Record<string, boolean> | null;
  availability: Record<string, boolean> | null;
  stock_status: string | null;
  stock_quantity: number | null;
  unlimited_stock: boolean | null;
  color_variants: Array<{ id: string; name: LocalizedText }> | null;
  tags: string[] | null;
  website_status: string | null;
  website_deleted_at: string | null;
  missing_since: string | null;
};

export type CategoryOption = { category_id: string | null; subcategory_id: string | null; n: number };

const LIST_COLUMNS =
  "id, sku, name, category_id, subcategory_id, sale_mode, prices, is_active, image_url, synced_at, website_updated_at";
const DETAIL_COLUMNS = `${LIST_COLUMNS}, short_description, brand_id, moq, enabled_countries, availability, stock_status, stock_quantity, unlimited_stock, color_variants, tags, website_status, website_deleted_at, missing_since`;

export async function listProducts(client: CrmSupabaseClient, query: ProductsQuery) {
  let req = client.from("crm_products").select(LIST_COLUMNS, { count: "exact" });
  if (query.q) req = req.ilike("search_text", likePattern(query.q));
  if (query.category) req = req.eq("category_id", query.category);
  if (query.subcategory) req = req.eq("subcategory_id", query.subcategory);
  if (query.active !== "all") req = req.eq("is_active", query.active === "active");

  const asc = query.dir === "asc";
  const col = query.sort === "name" ? "name->>en" : query.sort === "sku" ? "sku" : "synced_at";
  const from = (query.page - 1) * PRODUCTS_PAGE_SIZE;
  const { data, count, error } = await req
    .order(col, { ascending: asc, nullsFirst: false })
    .order("id", { ascending: true })
    .range(from, from + PRODUCTS_PAGE_SIZE - 1);
  if (error) throw new RepositoryError(error, "products");
  return { rows: (data ?? []) as unknown as ProductListRow[], total: count ?? 0 };
}

export async function getProduct(client: CrmSupabaseClient, id: string): Promise<ProductDetailRow | null> {
  const { data, error } = await client.from("crm_products").select(DETAIL_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new RepositoryError(error, "products");
  return (data as unknown as ProductDetailRow | null) ?? null;
}

export async function listCategories(client: CrmSupabaseClient): Promise<CategoryOption[]> {
  const { data, error } = await client.rpc("crm_product_categories");
  if (error) throw new RepositoryError(error, "products");
  return (data ?? []) as CategoryOption[];
}
