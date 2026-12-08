import { parseAccountsQuery } from "@/lib/crm/atlas/schema";
import { accountsPage } from "@/lib/crm/atlas/service";
import { atlasRoute, json } from "../_shared";

/**
 * GET /api/inbound/atlas/accounts?cursor=<account id>&limit=<1-200>: one page of the accounts of the caller's country,
 * with the stage, the owner and the last activity Atlas shows. Atlas reads every page to refresh its copy.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return atlasRoute(request, "GET", async ({ db, country, siteUrl, url }) => {
    const parsed = parseAccountsQuery({
      cursor: url.searchParams.get("cursor") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    if (!parsed.ok) return json({ error: "Invalid query", issues: parsed.issues }, 400);
    const page = await accountsPage(db, country, parsed.data.cursor, parsed.data.limit, siteUrl);
    return json({ ...page, serverTime: new Date().toISOString() }, 200);
  });
}
