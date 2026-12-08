import { parseLookup } from "@/lib/crm/atlas/schema";
import { lookup } from "@/lib/crm/atlas/service";
import { atlasRefCountry } from "@/lib/crm/atlas/normalize";
import { atlasRoute, json, parseJson } from "../_shared";

/** POST /api/inbound/atlas/lookup: is this company already in the CRM? (exact = same registration number, similar = close name). */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return atlasRoute(request, "POST", async ({ db, country, siteUrl, body }) => {
    const input = parseJson(body);
    if (!input.ok) return json({ error: "Invalid JSON" }, 400);
    const parsed = parseLookup(input.data);
    if (!parsed.ok) return json({ error: "Invalid payload", issues: parsed.issues }, 400);
    if (atlasRefCountry(parsed.data.atlasRef) !== country) return json({ error: "country_mismatch" }, 400);
    return json(await lookup(db, country, parsed.data, siteUrl), 200);
  });
}
