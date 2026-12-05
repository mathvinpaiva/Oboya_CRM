import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { XbbImportWizard } from "@/components/crm/import/XbbImportWizard";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav");
  return { title: t("dataImport") };
}

export default async function Page() {
  const { can, user } = await requireCrmAuth();
  if (!can("setup_import", "create") || user.visibilityScope !== "all") return <AccessDenied />;
  return <XbbImportWizard />;
}
