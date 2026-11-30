import type { SupabaseClient } from "@supabase/supabase-js";
import type { SyncStatus } from "./api-contract";

/** Last sync summary through the user-scoped client (RPC enforces products.view). Never throws. */
export async function getSyncStatus(client: SupabaseClient): Promise<SyncStatus | null> {
  try {
    const { data, error } = await client.rpc("crm_products_sync_status");
    if (error || !data || typeof data !== "object") return null;
    return data as SyncStatus;
  } catch {
    return null;
  }
}
