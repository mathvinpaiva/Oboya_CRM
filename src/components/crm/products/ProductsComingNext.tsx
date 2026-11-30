import { useTranslations } from "next-intl";
import { Clock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { roadmap } from "@/lib/crm/roadmap";

export function ProductsComingNext() {
  const t = useTranslations("products.comingNext");
  const tr = useTranslations("roadmap.modules.products.capabilities");
  const keys = roadmap.find((entry) => entry.id === "products")?.plannedCapabilityKeys ?? [];
  if (keys.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base text-oboya-blue-dark">{t("title")}</CardTitle>
        <p className="text-sm text-muted-foreground">{t("description")}</p>
      </CardHeader>
      <CardContent>
        <ul className="space-y-2">
          {keys.map((key) => (
            <li key={key} className="flex items-start gap-2.5 text-sm text-oboya-blue-dark">
              <Clock className="mt-0.5 size-4 shrink-0 text-oboya-blue-light" aria-hidden />
              <span>{tr(key)}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
