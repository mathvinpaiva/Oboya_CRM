"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { DataTable, type DataTableColumn } from "@/components/crm/data-table/DataTable";
import { FilterBar, FilterSelect, FilterTabs, SearchInput } from "@/components/crm/common/FilterBar";
import { EmptyState } from "@/components/crm/common/states";
import { ProductImage } from "@/components/crm/products/ProductImage";
import { StatusPill } from "@/components/crm/common/StatusPill";
import { formatDateTime, formatPrice, localized, priceEntries } from "@/lib/crm/products/format";
import {
  PRODUCTS_PAGE_SIZE,
  productsQueryString,
  type ProductsQuery,
} from "@/lib/crm/products/query";
import type { CategoryOption, ProductListRow } from "@/lib/crm/products/repository";

const SORT_KEYS = { name: "name", sku: "sku", updated: "updated" } as const;

export function ProductsListView({
  rows,
  total,
  query,
  categories,
}: {
  rows: ProductListRow[];
  total: number;
  query: ProductsQuery;
  categories: CategoryOption[];
}) {
  const t = useTranslations("products");
  const locale = useLocale();
  const router = useRouter();
  const [search, setSearch] = useState(query.q);

  const go = (patch: Partial<ProductsQuery>) => {
    const qs = productsQueryString({ ...query, page: 1, ...patch });
    router.replace(qs ? `/products?${qs}` : "/products");
  };

  useEffect(() => {
    if (search.trim() === query.q) return;
    const timer = setTimeout(() => {
      const qs = productsQueryString({ ...query, q: search.trim(), page: 1 });
      router.replace(qs ? `/products?${qs}` : "/products");
    }, 300);
    return () => clearTimeout(timer);
  }, [search, query, router]);

  const categoryIds = useMemo(
    () => [...new Set(categories.map((c) => c.category_id).filter((v): v is string => !!v))].sort(),
    [categories]
  );
  const subcategoryIds = useMemo(
    () =>
      [
        ...new Set(
          categories
            .filter((c) => c.category_id === query.category)
            .map((c) => c.subcategory_id)
            .filter((v): v is string => !!v)
        ),
      ].sort(),
    [categories, query.category]
  );

  const filtered =
    query.q !== "" || query.category !== "" || query.subcategory !== "" || query.active !== "active";

  const columns: DataTableColumn<ProductListRow>[] = [
    {
      key: "image",
      header: t("fields.image"),
      className: "w-14",
      cell: (p) => <ProductImage url={p.image_url} alt="" className="size-10" />,
    },
    {
      key: "name",
      header: t("fields.name"),
      sortable: true,
      cell: (p) => (
        <Link
          href={`/products/${encodeURIComponent(p.id)}`}
          className="font-medium text-oboya-blue hover:underline"
          onClick={(e) => e.stopPropagation()}
        >
          {localized(p.name, locale, p.sku ?? p.id)}
        </Link>
      ),
    },
    { key: "sku", header: t("fields.sku"), sortable: true, cell: (p) => p.sku ?? "—" },
    {
      key: "category",
      header: t("fields.category"),
      cell: (p) => (
        <span className="break-all text-xs">
          {[p.category_id, p.subcategory_id].filter(Boolean).join(" / ") || "—"}
        </span>
      ),
    },
    {
      key: "saleMode",
      header: t("fields.saleMode"),
      cell: (p) => (p.sale_mode === "stock" || p.sale_mode === "quote" ? t(`saleMode.${p.sale_mode}`) : "—"),
    },
    {
      key: "status",
      header: t("filters.active"),
      cell: (p) => (
        <StatusPill tone={p.is_active ? "success" : "neutral"}>
          {p.is_active ? t("status.active") : t("status.inactive")}
        </StatusPill>
      ),
    },
    {
      key: "prices",
      header: t("fields.prices"),
      cell: (p) => {
        const entries = priceEntries(p.prices);
        if (entries.length === 0) return <span className="text-muted-foreground">{t("list.noPrices")}</span>;
        return (
          <span className="space-x-2 whitespace-nowrap">
            {entries.slice(0, 2).map(([cur, amount]) => (
              <span key={cur}>{formatPrice(amount, cur, locale)}</span>
            ))}
            {entries.length > 2 ? (
              <span className="text-xs text-muted-foreground">{t("list.morePrices", { count: entries.length - 2 })}</span>
            ) : null}
          </span>
        );
      },
    },
    {
      key: "updated",
      header: t("fields.syncedAt"),
      sortable: true,
      cell: (p) => formatDateTime(p.synced_at, locale),
    },
  ];

  return (
    <div className="space-y-3">
      <FilterBar
        showReset={filtered}
        onReset={() => {
          setSearch("");
          router.replace("/products");
        }}
      >
        <SearchInput value={search} onChange={setSearch} placeholder={t("list.searchPlaceholder")} />
        <FilterSelect
          label={t("filters.category")}
          allLabel={t("filters.allCategories")}
          value={query.category}
          onChange={(category) => go({ category, subcategory: "" })}
          options={categoryIds.map((id) => ({ value: id, label: id }))}
        />
        {query.category && subcategoryIds.length > 0 ? (
          <FilterSelect
            label={t("filters.subcategory")}
            allLabel={t("filters.allSubcategories")}
            value={query.subcategory}
            onChange={(subcategory) => go({ subcategory })}
            options={subcategoryIds.map((id) => ({ value: id, label: id }))}
          />
        ) : null}
        <FilterTabs
          value={query.active}
          onChange={(active) => go({ active: active as ProductsQuery["active"] })}
          options={[
            { value: "active", label: t("filters.activeOnly") },
            { value: "inactive", label: t("filters.inactiveOnly") },
            { value: "all", label: t("filters.all") },
          ]}
        />
      </FilterBar>
      <p className="text-xs text-muted-foreground">{t("list.count", { count: total })}</p>
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(p) => p.id}
        onRowClick={(p) => router.push(`/products/${encodeURIComponent(p.id)}`)}
        emptyState={<EmptyState title={filtered ? t("list.emptyFiltered") : t("list.empty")} />}
        server={{
          total,
          page: query.page - 1,
          pageSize: PRODUCTS_PAGE_SIZE,
          sortKey: query.sort,
          sortDir: query.dir,
          onChange: (next) => {
            const sort = next.sortKey && next.sortKey in SORT_KEYS ? (next.sortKey as ProductsQuery["sort"]) : query.sort;
            const sortChanged = sort !== query.sort || next.sortDir !== query.dir;
            go({ sort, dir: next.sortDir, page: sortChanged ? 1 : next.page + 1 });
          },
        }}
      />
    </div>
  );
}
