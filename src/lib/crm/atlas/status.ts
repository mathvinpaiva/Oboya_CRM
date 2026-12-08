/** What Atlas shows about a company that is in the CRM. Pure builders over rows already read. */

export type StageKind = "open" | "won" | "lost";

export type AtlasStatus = {
  match: "exact" | "similar";
  accountId: string;
  accountName: string;
  ownerName: string | null;
  stage: { label: string; kind: StageKind } | null;
  opportunityId: string | null;
  lastActivityAt: string | null;
  url: string;
  score?: number;
};

export type OpportunityRow = {
  id: string;
  account_id: string;
  owner_id: string | null;
  updated_at: string;
  stage: { label: string; kind: StageKind } | null;
};

export function accountUrl(siteUrl: string, accountId: string): string {
  return `${siteUrl.replace(/\/+$/, "")}/accounts/${accountId}`;
}

/** The opportunity that tells where the company is: an open one (the latest), else the latest closed one. */
export function pickOpportunity(opps: OpportunityRow[]): OpportunityRow | null {
  if (opps.length === 0) return null;
  const byRecent = (a: OpportunityRow, b: OpportunityRow) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0);
  const open = opps.filter((o) => o.stage?.kind === "open").sort(byRecent);
  if (open[0]) return open[0];
  return [...opps].sort(byRecent)[0];
}

/** Latest of the timestamps given (ISO strings), or null. */
export function latestTimestamp(values: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  for (const v of values) {
    if (v && (best === null || v > best)) best = v;
  }
  return best;
}

export function buildStatus(args: {
  match: "exact" | "similar";
  account: { id: string; name: string; owner_id: string | null };
  opportunities: OpportunityRow[];
  ownerNames: Map<string, string>;
  lastActivityAt: string | null;
  siteUrl: string;
  score?: number;
}): AtlasStatus {
  const opp = pickOpportunity(args.opportunities);
  const ownerId = opp?.owner_id ?? args.account.owner_id;
  return {
    match: args.match,
    accountId: args.account.id,
    accountName: args.account.name,
    ownerName: ownerId ? (args.ownerNames.get(ownerId) ?? null) : null,
    stage: opp?.stage ?? null,
    opportunityId: opp?.id ?? null,
    lastActivityAt: args.lastActivityAt,
    url: accountUrl(args.siteUrl, args.account.id),
    ...(args.score === undefined ? {} : { score: Math.round(args.score * 100) / 100 }),
  };
}
