import type { ImportContextResponse } from "../../contract";
import type { XbbFormat } from "../types";

// Synthetic data only. Never put real XBB export content in here.

export type FxContact = { name?: string; phone?: string; phoneType?: string; email?: string; title?: string };
export type FxCustomer = {
  name?: string;
  owner?: string;
  prevOwner?: string;
  phone?: string;
  email?: string;
  website?: string;
  street?: string;
  state?: string;
  city?: string;
  district?: string;
  country?: string;
  stage?: string;
  lastFollow?: unknown;
  notes?: string;
  contact?: FxContact;
  /** Continuation rows (empty 客户名称) */
  extra?: { phone?: string; contact?: FxContact }[];
};

type Col = { path: [string, string?, string?]; get: (c: FxCustomer, k: FxContact | undefined) => unknown };

const common: Col[] = [
  { path: ["客户名称"], get: (c) => c.name },
  { path: ["客户电话", "类型"], get: (c) => (c.phone ? "座机" : null) },
  { path: ["客户电话", "电话"], get: (c) => c.phone },
  { path: ["邮箱"], get: (c) => c.email },
  { path: ["网址"], get: (c) => c.website },
  { path: ["客户地址", "详细地址"], get: (c) => c.street },
  { path: ["客户地址", "省"], get: (c) => c.state },
  { path: ["客户地址", "市"], get: (c) => c.city },
  { path: ["客户地址", "区"], get: (c) => c.district },
  { path: ["国家"], get: (c) => c.country },
  { path: ["客户阶段"], get: (c) => c.stage },
  { path: ["最后跟进时间"], get: (c) => c.lastFollow },
  { path: ["备注"], get: (c) => c.notes },
  { path: ["添加联系人", "姓名"], get: (_, k) => k?.name },
  { path: ["添加联系人", "联系电话", "类型"], get: (_, k) => k?.phoneType },
  { path: ["添加联系人", "联系电话", "电话"], get: (_, k) => k?.phone },
  { path: ["添加联系人", "邮箱"], get: (_, k) => k?.email },
  { path: ["添加联系人", "职务"], get: (_, k) => k?.title },
];

function columns(format: XbbFormat): Col[] {
  return format === "mine"
    ? [
        common[0],
        { path: ["负责人"], get: (c) => c.owner },
        { path: ["协同人"], get: () => null },
        ...common.slice(1, 12),
        { path: ["分配时间"], get: () => "2025-03-04 10:00" },
        ...common.slice(12),
      ]
    : [
        { path: ["前负责人"], get: (c) => c.prevOwner },
        { path: ["前协同人"], get: () => null },
        common[0],
        ...common.slice(1, 12),
        { path: ["公海退回时间"], get: () => "2025-05-06 08:30" },
        ...common.slice(12),
      ];
}

/** Title row + 3 merged-style header rows (null where merged) + data rows + trailing empty rows. */
export function makeXbbRows(opts: {
  format: XbbFormat;
  customers: FxCustomer[];
  trailingEmptyRows?: number;
}): unknown[][] {
  const cols = columns(opts.format);
  const h: unknown[][] = [[], [], []];
  cols.forEach((c, i) => {
    const prev = cols[i - 1]?.path;
    const [l1, l2, l3] = c.path;
    h[0].push(prev?.[0] === l1 && c.path.length > 1 ? null : l1);
    h[1].push(l2 && !(prev && prev[0] === l1 && prev[1] === l2) ? l2 : null);
    h[2].push(l3 ?? null);
  });
  const row = (c: FxCustomer, k: FxContact | undefined) => cols.map((col) => col.get(c, k) ?? null);
  const data: unknown[][] = [];
  for (const c of opts.customers) {
    data.push(row(c, c.contact));
    for (const e of c.extra ?? []) {
      data.push(row({ phone: e.phone }, e.contact));
    }
  }
  const empty = Array.from({ length: opts.trailingEmptyRows ?? 0 }, () => cols.map(() => null));
  return [["客户列表导出"], ...h, ...data, ...empty];
}

export const ctx = (over: Partial<ImportContextResponse> = {}): ImportContextResponse => ({
  me: { id: "00000000-0000-4000-8000-0000000000aa" },
  users: [],
  entities: [],
  defaultEntityId: "00000000-0000-4000-8000-000000000201",
  accounts: [],
  truncated: false,
  ...over,
});
