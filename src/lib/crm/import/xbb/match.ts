import type { ImportContextResponse } from "../contract";
import type { MergedCustomer } from "./merge";
import { nameKey, normalizeWebsite, phoneKey, splitEmails } from "./normalize";
import type { MatchBy, XbbWarning } from "./types";

type Existing = ImportContextResponse["accounts"][number];
type Index = Record<MatchBy, Map<string, string[]>>;

const ORDER: MatchBy[] = ["externalRef", "name", "email", "phone", "domain"];

export function buildIndex(accounts: Existing[]): Index {
  const idx: Index = {
    externalRef: new Map(),
    name: new Map(),
    email: new Map(),
    phone: new Map(),
    domain: new Map(),
  };
  const add = (by: MatchBy, k: string | null | undefined, id: string) => {
    if (!k) return;
    const list = idx[by].get(k) ?? [];
    if (!list.includes(id)) list.push(id);
    idx[by].set(k, list);
  };
  for (const a of accounts) {
    add("externalRef", a.externalRef, a.id);
    add("name", nameKey(a.name), a.id);
    for (const e of splitEmails(a.email ?? "").valid) add("email", e, a.id);
    add("phone", a.phone ? phoneKey(a.phone) : null, a.id);
    add("domain", a.website ? (normalizeWebsite(a.website)?.domainKey ?? null) : null, a.id);
  }
  return idx;
}

export function matchAccount(
  m: MergedCustomer,
  idx: Index
): { match: { accountId: string; by: MatchBy } | null; warnings: XbbWarning[] } {
  const keys: Record<MatchBy, string[]> = {
    externalRef: [`xbb:${m.nameKey}`],
    name: [m.nameKey],
    email: m.emails,
    phone: m.phones.map(phoneKey).filter((k): k is string => !!k),
    domain: m.domainKey ? [m.domainKey] : [],
  };
  const warnings: XbbWarning[] = [];
  const hits: { id: string; by: MatchBy }[] = [];
  for (const by of ORDER) {
    const ids = new Set<string>();
    for (const k of keys[by]) {
      const found = idx[by].get(k);
      if (!found) continue;
      if (found.length > 1) warnings.push({ code: "ambiguousMatch", detail: `${by}:${k}` });
      else ids.add(found[0]);
    }
    if (ids.size > 1) warnings.push({ code: "ambiguousMatch", detail: by });
    else if (ids.size === 1) hits.push({ id: [...ids][0], by });
  }
  if (!hits.length) return { match: null, warnings };
  const winner = hits[0];
  for (const h of hits.slice(1)) {
    if (h.id !== winner.id) warnings.push({ code: "ambiguousMatch", detail: `${h.by}:${h.id}` });
  }
  return { match: { accountId: winner.id, by: winner.by }, warnings };
}
