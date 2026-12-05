// XBB customer import through the real UI (needs the xbb-import migration applied).
// A temporary super_admin uploads two synthetic workbooks (format A "My customers" and
// format B "Public pool", built in memory; no real export is used), reviews the plan,
// imports, then re-imports and sees 0 created. Repeated at 375px for the preview cards.
// Created accounts (named "E2E Import <rand>") and their contacts are removed in afterAll.
import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test, type Page } from "@playwright/test";
import writeExcelFile from "write-excel-file/node";
import { requireEnv } from "../tests/support/env";

const RAND = randomBytes(4).toString("hex");
const ADMIN_EMAIL = `e2e-import-admin-${RAND}@example.com`;
const ADMIN_PASSWORD = `Pw-${randomBytes(9).toString("hex")}`;
const NAMES = [`E2E Import ${RAND} Alpha`, `E2E Import ${RAND} Beta`, `E2E Import ${RAND} Gamma`];
const REF_PREFIX = `xbb:e2eimport${RAND}`;

let db: SupabaseClient;
let adminId: string | null = null;

async function login(page: Page, baseURL: string | undefined) {
  await page.context().clearCookies();
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "en", url: baseURL ?? "http://127.0.0.1:3100" }]);
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Email").fill(ADMIN_EMAIL);
  await page.getByLabel("Password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/dashboard/);
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

type Cell = string | null;

/** Title row + 3-level header (nulls where cells would be merged) + customer rows. */
async function workbook(format: "mine" | "pool", customers: { name: string; phone: string }[]) {
  const ownerHeader = format === "mine" ? "负责人" : "前负责人";
  const dateHeader = format === "mine" ? "分配时间" : "公海退回时间";
  const level1: Cell[] = ["客户名称", "客户电话", null, "国家", ownerHeader, dateHeader, "添加联系人"];
  const level2: Cell[] = [null, "类型", "电话", null, null, null, "姓名"];
  const empty: Cell[] = level1.map(() => null);
  const data: Cell[][] = [
    ["XBB export (synthetic)", ...level1.slice(1).map(() => null)],
    level1,
    level2,
    empty,
    ...customers.map((c): Cell[] => [c.name, "手机", c.phone, "厄瓜多尔Ecuador", "Unknown Owner", "2026-01-02 10:00", "Test Person"]),
  ];
  return writeExcelFile([{ sheet: "导入文档", data }]).toBuffer();
}

async function files() {
  const xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return [
    { name: "mine.xlsx", mimeType: xlsx, buffer: await workbook("mine", [
      { name: NAMES[0], phone: "+593 2 111 2233" },
      { name: NAMES[1], phone: "+593 2 444 5566" },
    ]) },
    { name: "pool.xlsx", mimeType: xlsx, buffer: await workbook("pool", [
      { name: NAMES[0], phone: "+593 2 111 2233" },
      { name: NAMES[2], phone: "+593 2 777 8899" },
    ]) },
  ];
}

async function uploadAndReview(page: Page) {
  await page.goto("/setup/import");
  await expect(page.getByRole("heading", { name: "Data import", level: 1 })).toBeVisible();
  await page.getByTestId("xbb-file-input").setInputFiles(await files());
  await expect(page.getByText("My customers (我的客户)").first()).toBeVisible();
  await expect(page.getByText("Public pool (公海池)").first()).toBeVisible();
  await page.getByRole("button", { name: "Review import" }).click();
  await expect(page.getByTestId("xbb-counts")).toBeVisible();
}

async function runImport(page: Page) {
  await page.getByRole("button", { name: "Start import" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start import" }).click();
  await expect(page.getByTestId("xbb-result")).toBeVisible({ timeout: 60_000 });
}

test.beforeAll(async () => {
  db = createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const created = await db.auth.admin.createUser({
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: "E2E Import Admin" },
  });
  if (created.error || !created.data.user) throw new Error(`temp admin: ${created.error?.message}`);
  adminId = created.data.user.id;
  const profile = await db.from("crm_users").upsert(
    { id: adminId, email: ADMIN_EMAIL, full_name: "E2E Import Admin", role: "super_admin", status: "active", locale: "en" },
    { onConflict: "id" },
  );
  if (profile.error) throw new Error(`temp admin profile: ${profile.error.message}`);
});

test.afterAll(async () => {
  const accounts = await db.from("crm_accounts").select("id").like("external_ref", `${REF_PREFIX}%`);
  const ids = (accounts.data ?? []).map((a) => a.id as string);
  if (ids.length) {
    await db.from("crm_contacts").delete().in("account_id", ids);
    await db.from("crm_account_entities").delete().in("account_id", ids);
    await db.from("crm_accounts").delete().in("id", ids);
  }
  if (adminId) await db.from("crm_users").delete().eq("id", adminId);
  if (adminId) await db.auth.admin.deleteUser(adminId);
});

test.describe.serial("xbb import", () => {
  test("imports both formats, then a re-import creates nothing", async ({ page, baseURL }) => {
    await login(page, baseURL);
    await uploadAndReview(page);
    const counts = page.getByTestId("xbb-counts");
    await expect(counts).toContainText(/Customers\s*3/);
    await expect(counts).toContainText(/New\s*3/);
    await expect(counts).toContainText(/Merged in files\s*1/);
    await runImport(page);
    await expect(page.getByTestId("xbb-result")).toContainText(/Created\s*3/);

    await page.getByRole("button", { name: "Start over" }).click();
    await uploadAndReview(page);
    await expect(page.getByTestId("xbb-counts")).toContainText(/Merge into existing\s*3/);
    await runImport(page);
    await expect(page.getByTestId("xbb-result")).toContainText(/Created\s*0/);
  });

  test("preview renders as cards at 375px", async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await login(page, baseURL);
    await uploadAndReview(page);
    await expect(page.getByTestId("xbb-preview-cards")).toBeVisible();
    await expect(page.getByTestId("xbb-preview-table")).toBeHidden();
    await expectNoHorizontalScroll(page);
  });
});
