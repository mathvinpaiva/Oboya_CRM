import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { getCatalogEnv, readCatalogConfig } from "../env.server";

const secret = "k".repeat(32);
const good = { WEBSITE_CATALOG_URL: "https://site.test/api/integrations/crm/products", CRM_CATALOG_SECRET: secret, NODE_ENV: "production" };

describe("catalog env", () => {
  it("accepts a valid configuration and exposes no secret on the page helper", () => {
    const r = readCatalogConfig(good);
    expect(r).toEqual({ ok: true, config: { origin: "https://site.test", pathname: "/api/integrations/crm/products", secret } });
    expect(getCatalogEnv(good)).toEqual({ ok: true });
  });

  it.each([
    [{ ...good, WEBSITE_CATALOG_URL: "" }, "missing_url"],
    [{ ...good, WEBSITE_CATALOG_URL: "http://site.test/p" }, "invalid_url"],
    [{ ...good, WEBSITE_CATALOG_URL: "http://localhost/p" }, "invalid_url"],
    [{ ...good, WEBSITE_CATALOG_URL: "https://u:p@site.test/p" }, "invalid_url"],
    [{ ...good, WEBSITE_CATALOG_URL: "https://site.test/p?x=1" }, "invalid_url"],
    [{ ...good, CRM_CATALOG_SECRET: "" }, "missing_secret"],
    [{ ...good, CRM_CATALOG_SECRET: "short" }, "secret_too_short"],
    [{ ...good, WEBSITE_CATALOG_URL: "https://site.test/api/products/" }, "invalid_url"],
    [{ ...good, CRON_SECRET: secret }, "secret_reused"],
    [{ ...good, INBOUND_LEADS_SECRET: ` ${secret} ` }, "secret_reused"],
  ])("rejects %#", (env, reason) => {
    expect(getCatalogEnv(env)).toEqual({ ok: false, reason });
  });

  it("allows http localhost outside production", () => {
    expect(getCatalogEnv({ ...good, NODE_ENV: "development", WEBSITE_CATALOG_URL: "http://localhost:3001/p" }).ok).toBe(true);
  });
});
