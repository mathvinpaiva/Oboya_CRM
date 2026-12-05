import { XBB_BATCH_BYTES_MAX, XBB_DESCRIPTION_MAX, type ImportAccountFields, type ImportContact, type ImportContextResponse } from "../contract";
import { buildIndex, matchAccount } from "./match";
import { groupCustomers, mergeGroup, type MergedCustomer } from "./merge";
import { matchOwner } from "./owners";
import type { ImportPlan, ParsedXbbFile, PlanRow, XbbWarning } from "./types";

const TRUNCATED = "…(truncated)";
const SOURCE_LABEL = { mine: "My customers (我的客户)", pool: "Public pool (公海池)" } as const;

function sourcesOf(m: MergedCustomer): string[] {
  const by = new Map<string, number[]>();
  for (const c of m.members) by.set(c.fileName, [...(by.get(c.fileName) ?? []), ...c.rows]);
  return [...by].map(([file, rows]) => `${file}:${rows.slice(0, 5).join(",")}${rows.length > 5 ? ",…" : ""}`);
}

function buildDescription(m: MergedCustomer, now: Date): { text: string; truncated: boolean } {
  const formats = (["mine", "pool"] as const).filter((f) => m.members.some((c) => c.format === f));
  const lines = [
    `Imported from XBB (销帮帮) on ${now.toISOString().slice(0, 10)} — source: ${formats.map((f) => SOURCE_LABEL[f]).join(", ")}`,
    `Sources: ${sourcesOf(m)
      .map((s) => s.replace(/:(.*)$/, " rows $1"))
      .join("; ")}`,
  ];
  m.members.forEach((c, i) => {
    for (const l of c.descriptionLines) {
      const line = i === 0 ? l : `[${c.fileName} row ${c.rows[0]}] ${l}`;
      if (!lines.includes(line)) lines.push(line);
    }
  });
  for (const c of m.members) {
    if (c.nameKey !== m.nameKey) lines.push(`Also imported as: ${c.name}${c.countryCode ? ` (${c.countryCode})` : ""}`);
  }
  if (m.phones.length > 1) lines.push(`Other phones: ${m.phones.slice(1).join(", ")}`);
  if (m.emails.length > 1) lines.push(`Other emails: ${m.emails.slice(1).join(", ")}`);
  const text = lines.join("\n");
  if (text.length <= XBB_DESCRIPTION_MAX) return { text, truncated: false };
  return { text: text.slice(0, XBB_DESCRIPTION_MAX - TRUNCATED.length) + TRUNCATED, truncated: true };
}

const opt = <T>(v: T | null | undefined | ""): T | undefined => (v ? v : undefined);

export function buildImportPlan(files: ParsedXbbFile[], ctx: ImportContextResponse, now: Date): ImportPlan {
  const groups = groupCustomers(files.filter((f) => !f.error).flatMap((f) => f.customers));
  const idx = buildIndex(ctx.accounts);
  const existing = new Map(ctx.accounts.map((a) => [a.id, a]));
  const rows: PlanRow[] = [];

  groups.forEach((g, i) => {
    const m = mergeGroup(g);
    const { match, warnings: matchWarnings } = matchAccount(m, idx);
    const warnings: XbbWarning[] = [...m.warnings, ...matchWarnings];
    const desc = buildDescription(m, now);
    if (desc.truncated) warnings.push({ code: "descriptionTruncated" });

    const fields: ImportAccountFields = {
      name: m.name,
      type: m.type,
      countryCode: opt(m.countryCode),
      billingCountryCode: opt(m.countryCode),
      website: opt(m.website),
      phone: opt(m.phones[0]),
      email: opt(m.emails[0]),
      billingStreet: opt(m.billingStreet),
      billingCity: opt(m.billingCity),
      billingState: opt(m.billingState),
      billingPostalCode: opt(m.billingPostalCode),
      description: desc.text,
    };
    for (const k of Object.keys(fields) as (keyof ImportAccountFields)[]) if (fields[k] === undefined) delete fields[k];

    const contacts: ImportContact[] = m.contacts.map(({ key: _key, ...c }) => c);
    const ex = match ? existing.get(match.accountId) : undefined;
    const empty = (v: string | null | undefined) => !v || !v.trim();
    const filledFieldsPreview = ex
      ? (["website", "phone", "email"] as const).filter((k) => fields[k] && empty(ex[k]))
      : [];

    rows.push({
      clientKey: `r${i + 1}`,
      display: { name: m.name, country: m.countryCode, ownerName: m.ownerName, sources: sourcesOf(m),
        memberCount: m.members.length,
        alsoKnownAs: [...new Set(m.members.filter((c) => c.nameKey !== m.nameKey).map((c) => c.name))],
      },
      match,
      action: m.nameKey ? (match ? "merge" : "create") : "skip",
      filledFieldsPreview: [...filledFieldsPreview],
      contactsCount: contacts.length,
      warnings,
      ...(!m.nameKey
        ? { error: "missingName" }
        : new TextEncoder().encode(JSON.stringify({ fields, contacts })).length + 1024 > XBB_BATCH_BYTES_MAX
          ? { error: "rowTooLarge" }
          : {}),
      externalRef: `xbb:${m.nameKey}`,
      fields,
      contacts,
    });
  });

  const live = rows.filter((r) => !r.error);
  const owners = new Map<string, number>();
  for (const r of rows) owners.set(r.display.ownerName, (owners.get(r.display.ownerName) ?? 0) + 1);

  return {
    rows,
    truncated: !!ctx.truncated,
    counts: {
      customers: rows.length,
      new: live.filter((r) => r.action === "create").length,
      merge: live.filter((r) => r.action === "merge").length,
      inFileMerged: groups.reduce((n, g) => n + g.members.length - 1, 0),
      contacts: live.reduce((n, r) => n + r.contactsCount, 0),
      errors: rows.length - live.length,
    },
    ownerNames: [...owners]
      .map(([name, count]) => ({ name, count, autoUserId: matchOwner(name, ctx.users) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}
