import { listEntities } from "@/lib/crm/atlas/service";
import { atlasRoute, json } from "../_shared";

/** GET /api/inbound/atlas/entities: the group entities an Atlas of this country can send a company to. */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return atlasRoute(request, "GET", async ({ db, country }) => json({ entities: await listEntities(db, country) }, 200));
}
