"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeft } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusPill } from "@/components/crm/common/StatusPill";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import { ProductImage } from "@/components/crm/products/ProductImage";
import { ProductPrices } from "@/components/crm/products/ProductPrices";
import { countryLabel, formatDateTime, localized } from "@/lib/crm/products/format";
import type { ProductDetailRow } from "@/lib/crm/products/repository";

const LOCALES = ["en", "pt-BR", "es", "zh-CN"] as const;
const KNOWN_STATUS = ["draft", "published", "archived"] as const;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm text-oboya-blue-dark">{children || "—"}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base text-oboya-blue-dark">{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function Chips({ map, locale, yes, no }: { map: Record<string, boolean> | null; locale: string; yes: string; no: string }) {
  const keys = Object.keys(map ?? {}).sort();
  if (keys.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {keys.map((k) => (
        <StatusPill key={k} tone={map?.[k] ? "success" : "muted"} title={map?.[k] ? yes : no}>
          {countryLabel(k, locale)}
        </StatusPill>
      ))}
    </div>
  );
}

/** Read-only product record: no edit actions anywhere. */
export function ProductDetail({ product: p }: { product: ProductDetailRow }) {
  const t = useTranslations("products");
  const locale = useLocale();
  const [descLocale, setDescLocale] = useState<string>(locale);
  const name = localized(p.name, locale, p.sku ?? p.id);
  const ws = p.website_status;
  const wsLabel = ws && (KNOWN_STATUS as readonly string[]).includes(ws) ? t(`status.${ws as (typeof KNOWN_STATUS)[number]}`) : ws || t("status.unknown");
  const dateOrEmpty = (v: string | null) => formatDateTime(v, locale);
  const description = p.short_description?.[descLocale]?.trim();

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <Link href="/products" className="inline-flex items-center gap-1 text-xs font-medium text-oboya-blue-light hover:underline">
        <ArrowLeft className="size-3.5" />
        {t("detail.back")}
      </Link>
      <CrmPageHeader
        title={name}
        description={
          <div className="flex flex-wrap items-center gap-2">
            {p.sku ? <span className="text-sm text-muted-foreground">{p.sku}</span> : null}
            <StatusPill tone={p.is_active ? "success" : "neutral"}>
              {p.is_active ? t("status.active") : t("status.inactive")}
            </StatusPill>
            <StatusPill tone="info">{wsLabel}</StatusPill>
            {p.website_deleted_at ? <StatusPill tone="danger">{t("status.deletedOnSite")}</StatusPill> : null}
            {p.missing_since ? <StatusPill tone="warning">{t("status.missingOnSite")}</StatusPill> : null}
          </div>
        }
      />

      <Section title={t("detail.overview")}>
        <div className="flex flex-col gap-4 sm:flex-row">
          <ProductImage url={p.image_url} alt={name} className="size-32 shrink-0" />
          <dl className="grid min-w-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={t("fields.brand")}>{p.brand_id}</Field>
            <Field label={t("fields.category")}>{p.category_id}</Field>
            <Field label={t("fields.subcategory")}>{p.subcategory_id}</Field>
            <Field label={t("fields.saleMode")}>
              {p.sale_mode === "stock" || p.sale_mode === "quote" ? t(`saleMode.${p.sale_mode}`) : null}
            </Field>
            <Field label={t("fields.moq")}>{p.moq}</Field>
            <Field label={t("fields.stockStatus")}>{p.stock_status}</Field>
            <Field label={t("fields.stockQuantity")}>
              {p.unlimited_stock ? t("detail.unlimited") : p.stock_quantity}
            </Field>
            <Field label={t("fields.tags")}>{p.tags?.join(", ")}</Field>
          </dl>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">{t("detail.idsNote")}</p>
      </Section>

      <Section title={t("detail.pricesTitle")}>
        <ProductPrices prices={p.prices} />
      </Section>

      <Section title={t("detail.marketsTitle")}>
        <dl className="space-y-3">
          <Field label={t("fields.enabledCountries")}>
            <Chips map={p.enabled_countries} locale={locale} yes={t("detail.available")} no={t("detail.unavailable")} />
          </Field>
          <Field label={t("fields.availability")}>
            <Chips map={p.availability} locale={locale} yes={t("detail.available")} no={t("detail.unavailable")} />
          </Field>
        </dl>
      </Section>

      {p.color_variants && p.color_variants.length > 0 ? (
        <Section title={t("detail.variantsTitle")}>
          <ul className="flex flex-wrap gap-1.5">
            {p.color_variants.map((v) => (
              <li key={v.id}>
                <StatusPill tone="neutral">{localized(v.name, locale, v.id)}</StatusPill>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title={t("detail.descriptionTitle")}>
        <div className="mb-3 flex flex-wrap gap-1">
          {LOCALES.map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={descLocale === l}
              onClick={() => setDescLocale(l)}
              className={`min-h-9 rounded-md px-3 text-xs font-medium ${descLocale === l ? "bg-oboya-blue text-white" : "bg-muted text-muted-foreground hover:text-foreground"}`}
            >
              {l}
            </button>
          ))}
        </div>
        <p className="whitespace-pre-wrap break-words text-sm text-oboya-blue-dark">{description || "—"}</p>
      </Section>

      <Section title={t("detail.syncTitle")}>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label={t("fields.websiteUpdatedAt")}>{dateOrEmpty(p.website_updated_at)}</Field>
          <Field label={t("fields.websiteDeletedAt")}>{dateOrEmpty(p.website_deleted_at)}</Field>
          <Field label={t("fields.missingSince")}>{dateOrEmpty(p.missing_since)}</Field>
          <Field label={t("fields.syncedAt")}>{dateOrEmpty(p.synced_at)}</Field>
          <Field label={t("fields.id")}>
            <span className="break-all font-mono text-xs">{p.id}</span>
          </Field>
        </dl>
      </Section>
    </div>
  );
}
