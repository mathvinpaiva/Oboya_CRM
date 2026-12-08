import { parseSend } from "@/lib/crm/atlas/schema";
import { sendCompany } from "@/lib/crm/atlas/service";
import { atlasRoute, json, parseJson } from "../_shared";

/**
 * POST /api/inbound/atlas/send: creates the account and an opportunity in the first open stage for a company chosen in
 * Atlas. 201 created, 200 already sent by this same Atlas reference (replay), 409 the company is already in the CRM
 * (`exists`, or `similar` until `confirmSimilar` is true), 422 no owner could be found.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return atlasRoute(request, "POST", async ({ db, country, siteUrl, body }) => {
    const input = parseJson(body);
    if (!input.ok) return json({ error: "Invalid JSON" }, 400);
    const parsed = parseSend(input.data);
    if (!parsed.ok) return json({ error: "Invalid payload", issues: parsed.issues }, 400);
    const result = await sendCompany(db, country, parsed.data, siteUrl);
    return json(result.body, result.status);
  });
}
