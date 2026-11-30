import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { ProductDetail } from "@/components/crm/products/ProductDetail";
import { getProduct } from "@/lib/crm/products/repository";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("products");
  return { title: t("singular") };
}

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { can, supabase } = await requireCrmAuth();
  if (!can("products", "view")) return <AccessDenied />;
  const { id } = await params;
  let productId: string;
  try {
    productId = decodeURIComponent(id); // docs do not guarantee params are decoded; ids are percent-encoded in links
  } catch {
    notFound();
  }
  const product = await getProduct(supabase, productId);
  if (!product) notFound();
  return <ProductDetail product={product} />;
}
