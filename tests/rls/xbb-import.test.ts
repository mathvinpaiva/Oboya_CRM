// XBB import RPC: real user JWTs. Only super_admin holds setup_import; the RPC itself re-checks it.
import { afterAll, describe, expect, it } from "vitest";
import { as, ctx } from "./context";

const claimRef = () => `${ref()}c`;
const ref = () => `xbb:rls${ctx().run.replace(/[^A-Za-z0-9]/g, "").slice(0, 40)}`;
const payload = (ownerId: string, externalRef = ref()) => [
  {
    clientKey: "r1",
    action: "create",
    matchId: null,
    externalRef,
    ownerId,
    fields: { name: "RLS import fixture", type: "prospect" },
    contacts: [],
  },
];

afterAll(async () => {
  for (const r of [ref(), claimRef()]) {
    await as("admin").from("crm_accounts").update({ deleted_at: new Date().toISOString() }).eq("external_ref", r);
  }
});

describe("crm_import_accounts_batch", () => {
  it.each(["ricardo", "lucas", "wei"] as const)("%s is refused (no setup_import)", async (actor) => {
    const { error } = await as(actor).rpc("crm_import_accounts_batch", {
      p_rows: payload(ctx().users[actor]),
      p_entity_id: null,
    });
    expect(error?.code).toBe("42501");
  });

  it("admin creates, then re-sending is unchanged", async () => {
    const admin = ctx().users.admin;
    const first = await as("admin").rpc("crm_import_accounts_batch", { p_rows: payload(admin), p_entity_id: null });
    expect(first.error).toBeNull();
    expect(first.data[0].status).toBe("created");
    const again = await as("admin").rpc("crm_import_accounts_batch", { p_rows: payload(admin), p_entity_id: null });
    expect(again.data[0].status).toBe("unchanged");
  });

  it("a rep cannot claim an xbb: ref by insert or by retargeting an owned account", async () => {
    const lucas = ctx().users.lucas;
    const ins = await as("lucas")
      .from("crm_accounts")
      .insert({ name: "RLS pre-claim", owner_id: lucas, external_ref: claimRef() })
      .select("id")
      .single();
    expect(ins.error?.code).toBe("42501");
    const own = await as("lucas")
      .from("crm_accounts")
      .insert({ name: "RLS pre-claim own", owner_id: lucas })
      .select("id")
      .single();
    expect(own.error).toBeNull();
    const patch = await as("lucas")
      .from("crm_accounts")
      .update({ external_ref: claimRef() })
      .eq("id", own.data!.id)
      .select("id");
    expect(patch.error?.code).toBe("42501");
    await as("admin").from("crm_accounts").update({ deleted_at: new Date().toISOString() }).eq("id", own.data!.id);
  });

  it("crm_rate_limit_retry_after is null for a bucket the caller never hit", async () => {
    const { data, error } = await as("lucas").rpc("crm_rate_limit_retry_after", {
      p_bucket: "import.xbb_never",
      p_window_seconds: 300,
    });
    expect(error).toBeNull();
    expect(data).toBeNull();
  });
});
