import "server-only";

import { DEFAULT_ENTITY_ID } from "@/lib/crm/inbound/map";
import type { CrmSupabaseClient } from "@/lib/supabase/server";
import type { ImportContextResponse } from "./contract";

const PAGE = 1000;
const MAX_ACCOUNTS = 20_000;

type AccountRow = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  external_ref: string | null;
};

/** Everything the browser needs to match and map an import. Reads use the user client (RLS). */
export async function loadImportContext(
  supabase: CrmSupabaseClient,
  meId: string
): Promise<ImportContextResponse> {
  const [users, entities] = await Promise.all([
    supabase.from("crm_users").select("id, full_name, email").eq("status", "active").order("full_name"),
    supabase.from("crm_entities").select("id, name").eq("active", true).order("sort_order").order("name"),
  ]);
  if (users.error) throw users.error;
  if (entities.error) throw entities.error;

  const accounts: ImportContextResponse["accounts"] = [];
  let truncated = false;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("crm_accounts")
      .select("id, name, phone, email, website, external_ref")
      .is("deleted_at", null)
      .order("id")
      .range(from, from + PAGE - 1)
      .returns<AccountRow[]>();
    if (error) throw error;
    for (const a of data) {
      accounts.push({
        id: a.id,
        name: a.name,
        phone: a.phone,
        email: a.email,
        website: a.website,
        externalRef: a.external_ref,
      });
    }
    if (accounts.length >= MAX_ACCOUNTS) {
      truncated = data.length === PAGE;
      break;
    }
    if (data.length < PAGE) break;
  }

  const entityList = entities.data ?? [];
  return {
    me: { id: meId },
    users: (users.data ?? []).map((u) => ({ id: u.id, fullName: u.full_name, email: u.email })),
    entities: entityList,
    defaultEntityId: entityList.some((e) => e.id === DEFAULT_ENTITY_ID)
      ? DEFAULT_ENTITY_ID
      : (entityList[0]?.id ?? DEFAULT_ENTITY_ID),
    accounts,
    truncated,
  };
}
