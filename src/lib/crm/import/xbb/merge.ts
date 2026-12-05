import { XBB_CONTACTS_MAX } from "../contract";
import { phoneKey } from "./normalize";
import type { XbbContact, XbbCustomer, XbbWarning } from "./types";

export type MergedCustomer = {
  members: XbbCustomer[];
  name: string;
  nameKey: string;
  type: XbbCustomer["type"];
  ownerName: string;
  countryCode: string | null;
  website: string | null;
  domainKey: string | null;
  phones: string[];
  emails: string[];
  billingStreet: string | null;
  billingCity: string | null;
  billingState: string | null;
  billingPostalCode: string | null;
  contacts: XbbContact[];
  warnings: XbbWarning[];
};

const MAX_SHARED_NAMES = 3;

function identifiers(c: XbbCustomer): string[] {
  if (!c.nameKey) return [];
  const ids = [`n:${c.nameKey}`];
  for (const e of c.emails) ids.push(`e:${e}`);
  if (c.domainKey) ids.push(`d:${c.domainKey}`);
  for (const p of c.phones) {
    const k = phoneKey(p);
    if (k) ids.push(`p:${k}`);
  }
  return ids;
}

/** Union-find over name key, email, website domain and phone key. Format A customers come first. */
export function groupCustomers(input: XbbCustomer[]): { members: XbbCustomer[]; warnings: XbbWarning[] }[] {
  const customers = [...input].sort((a, b) => (a.format === b.format ? 0 : a.format === "mine" ? -1 : 1));
  const parent = customers.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));

  const byId = new Map<string, number[]>();
  customers.forEach((c, i) => {
    for (const id of new Set(identifiers(c))) {
      const list = byId.get(id) ?? [];
      list.push(i);
      byId.set(id, list);
    }
  });
  const ignored = new Set<string>();
  const country = customers.map((c) => c.countryCode);
  const union = (x: number, y: number, guardCountry: boolean) => {
    const rx = find(x);
    const ry = find(y);
    if (rx === ry) return;
    if (guardCountry && country[rx] && country[ry] && country[rx] !== country[ry]) return;
    parent[ry] = rx;
    country[rx] = country[rx] ?? country[ry];
  };
  for (const [id, idxs] of byId) {
    if (id.startsWith("n:")) for (const j of idxs.slice(1)) union(idxs[0], j, false);
  }
  for (const [id, idxs] of byId) {
    if (id.startsWith("n:")) continue;
    const names = new Set(idxs.map((i) => customers[i].nameKey));
    if (names.size > MAX_SHARED_NAMES) ignored.add(id);
    else for (const j of idxs.slice(1)) union(idxs[0], j, true);
  }

  const groups = new Map<number, { members: XbbCustomer[]; warnings: XbbWarning[] }>();
  customers.forEach((c, i) => {
    const root = find(i);
    const g = groups.get(root) ?? { members: [], warnings: [] };
    g.members.push(c);
    for (const id of identifiers(c)) {
      if (ignored.has(id) && !g.warnings.some((w) => w.detail === id.slice(2))) {
        g.warnings.push({ code: "sharedIdentifier", row: c.rows[0], detail: id.slice(2) });
      }
    }
    groups.set(root, g);
  });
  return [...groups.values()];
}

const firstOf = <T>(members: XbbCustomer[], pick: (c: XbbCustomer) => T | null): T | null => {
  for (const m of members) {
    const v = pick(m);
    if (v) return v;
  }
  return null;
};

export function mergeGroup(g: { members: XbbCustomer[]; warnings: XbbWarning[] }): MergedCustomer {
  const { members } = g;
  const first = members[0];
  const phones: string[] = [];
  const seenPhones = new Set<string>();
  const emails: string[] = [];
  const contacts: XbbContact[] = [];
  for (const m of members) {
    for (const p of m.phones) {
      const d = p.replace(/\D/g, "");
      if (!seenPhones.has(d)) {
        seenPhones.add(d);
        phones.push(p);
      }
    }
    for (const e of m.emails) if (!emails.includes(e)) emails.push(e);
    for (const c of m.contacts) {
      if (contacts.length < XBB_CONTACTS_MAX && !contacts.some((x) => x.key === c.key)) contacts.push(c);
    }
  }
  const website = firstOf(members, (m) => m.website);
  return {
    members,
    name: first.name,
    nameKey: first.nameKey,
    // a format A source wins over a format B source (A sorts first)
    type: (members.find((m) => m.format === "mine") ?? first).type,
    ownerName: firstOf(members, (m) => m.ownerName) ?? "",
    countryCode: firstOf(members, (m) => m.countryCode),
    website,
    domainKey: members.find((m) => m.website === website)?.domainKey ?? null,
    phones,
    emails,
    billingStreet: firstOf(members, (m) => m.billingStreet),
    billingCity: firstOf(members, (m) => m.billingCity),
    billingState: firstOf(members, (m) => m.billingState),
    billingPostalCode: firstOf(members, (m) => m.billingPostalCode),
    contacts,
    warnings: [...members.flatMap((m) => m.warnings), ...g.warnings],
  };
}
