// Products module through the real UI (needs the demo seed, DEMO_PASSWORD and the
// products migration applied). A fixture product (e2e-product-1) is upserted with
// the service role and kept (the catalog mirror is never deleted by the app).
// Rep Lucas finds it by SKU, opens the detail and sees both prices, no edit button
// and no "Sync now". A temporary super_admin sees the sync card with "Sync now".
// Repeated at 375px.
import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_EMAILS, requireEnv } from "../tests/support/env";

const RAND = randomBytes(4).toString("hex");
const ADMIN_EMAIL = `e2e-products-admin-${RAND}@example.com`;
const ADMIN_PASSWORD = `Pw-${randomBytes(9).toString("hex")}`;
const SKU = "E2E-PRODUCT-1";
const NAME = "E2E Product One";

let db: SupabaseClient;
let adminId: string | null = null;

async function login(page: Page, baseURL: string | undefined, email: string, password: string) {
  await page.context().clearCookies();
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "en", url: baseURL ?? "http://127.0.0.1:3100" }]);
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/dashboard/);
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

async function repFindsProduct(page: Page, baseURL: string | undefined) {
  await login(page, baseURL, DEMO_EMAILS.lucas, requireEnv("DEMO_PASSWORD"));
  await page.goto("/products");
  await expect(page.getByRole("heading", { name: "Products", level: 1 })).toBeVisible();
  await page.getByPlaceholder("Search by SKU or name").fill(SKU);
  await page.waitForURL(/q=E2E-PRODUCT-1/i);
  const link = page.getByRole("link", { name: NAME }).filter({ visible: true }).first();
  await expect(link).toBeVisible();
  await expect(page.getByRole("heading", { name: "Catalog sync" })).toBeVisible();
  await expect(page.getByText(/Sync is disabled|Last successful sync/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Sync now" })).toHaveCount(0);
  await link.click();
  await page.waitForURL(/\/products\/e2e-product-1/);
  await expect(page.getByText(/R\$\s?10/).first()).toBeVisible();
  await expect(page.getByText(/\$\s?2\.00/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /edit|delete/i })).toHaveCount(0);
}

test.beforeAll(async () => {
  db = createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const now = new Date().toISOString();
  const product = {
    id: "e2e-product-1",
    sku: SKU,
    name: { en: NAME, "pt-BR": NAME, es: NAME, "zh-CN": NAME },
    short_description: { en: "", "pt-BR": "", es: "", "zh-CN": "" },
    sale_mode: "stock",
    moq: 1,
    prices: { BRL: 10, USD: 2 },
    enabled_countries: { BR: true },
    availability: { BR: true },
    stock_status: "in_stock",
    unlimited_stock: true,
    color_variants: [],
    tags: [],
    website_status: "published",
    website_deleted_at: null,
    missing_since: null,
    website_updated_at: now,
    synced_at: now,
    raw_payload: { id: "e2e-product-1" },
  };
  const up = await db.from("crm_products").upsert(product, { onConflict: "id" });
  if (up.error) throw new Error(`product fixture: ${up.error.message}`);
  const created = await db.auth.admin.createUser({
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: "E2E Products Admin" },
  });
  if (created.error || !created.data.user) throw new Error(`temp admin: ${created.error?.message}`);
  adminId = created.data.user.id;
  const profile = await db.from("crm_users").upsert(
    { id: adminId, email: ADMIN_EMAIL, full_name: "E2E Products Admin", role: "super_admin", status: "active", locale: "en" },
    { onConflict: "id" },
  );
  if (profile.error) throw new Error(`temp admin profile: ${profile.error.message}`);
});

test.afterAll(async () => {
  if (adminId) await db.from("crm_users").delete().eq("id", adminId);
  if (adminId) await db.auth.admin.deleteUser(adminId);
});

test.describe.serial("products", () => {
  test("rep browses the catalog read-only; admin sees Sync now", async ({ page, baseURL }) => {
    await repFindsProduct(page, baseURL);
    await login(page, baseURL, ADMIN_EMAIL, ADMIN_PASSWORD);
    await page.goto("/products");
    await expect(page.getByRole("heading", { name: "Catalog sync" })).toBeVisible();
    const syncNow = page.getByRole("button", { name: "Sync now" });
    await expect(syncNow).toBeVisible();
    if (await page.getByText("Sync is disabled").isVisible()) await expect(syncNow).toBeDisabled();
  });

  test("works at 375px", async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await repFindsProduct(page, baseURL);
    await expectNoHorizontalScroll(page);
    await page.goto("/products");
    await expectNoHorizontalScroll(page);
  });
});
