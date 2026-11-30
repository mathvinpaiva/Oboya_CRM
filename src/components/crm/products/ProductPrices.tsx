import { useLocale, useTranslations } from "next-intl";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatPrice, priceEntries } from "@/lib/crm/products/format";

/** Prices per currency (the website catalog exposes no country-to-currency map). */
export function ProductPrices({ prices }: { prices: Record<string, number> | null }) {
  const t = useTranslations("products.detail");
  const locale = useLocale();
  const entries = priceEntries(prices);
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">{t("pricesEmpty")}</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-border/60">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("currency")}</TableHead>
            <TableHead className="text-right">{t("amount")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map(([currency, amount]) => (
            <TableRow key={currency}>
              <TableCell className="font-medium">{currency}</TableCell>
              <TableCell className="text-right tabular-nums">{formatPrice(amount, currency, locale)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
