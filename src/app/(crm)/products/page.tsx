import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import { ProductsListView } from "@/components/crm/products/ProductsListView";
import { ProductSyncCard } from "@/components/crm/products/ProductSyncCard";
import { ProductsComingNext } from "@/components/crm/products/ProductsComingNext";
import { getCatalogEnv } from "@/lib/crm/products/env.server";
import { parseProductsQuery } from "@/lib/crm/products/query";
import { listCategories, listProducts } from "@/lib/crm/products/repository";
import { getSyncStatus } from "@/lib/crm/products/sync-status";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("products");
  return { title: t("title") };
}

/** Products list: server-rendered from the URL, read through the user client (RLS = products.view). */
export default async function ProductsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { can, supabase } = await requireCrmAuth();
  if (!can("products", "view")) return <AccessDenied />;

  const t = await getTranslations("products");
  const query = parseProductsQuery(await searchParams);
  const [{ rows, total }, categories, status] = await Promise.all([
    listProducts(supabase, query),
    listCategories(supabase),
    getSyncStatus(supabase),
  ]);
  const env = getCatalogEnv();

  return (
    <div className="mx-auto max-w-7xl">
      <CrmPageHeader title={t("title")} description={t("description")} />
      <div className="space-y-4">
        <ProductSyncCard
          configured={env.ok}
          reason={env.ok ? undefined : env.reason}
          status={status}
          canSync={can("products", "edit")}
        />
        <ProductsListView rows={rows} total={total} query={query} categories={categories} />
        <ProductsComingNext />
      </div>
    </div>
  );
}
