import { splitContactName } from "@/lib/crm/inbound/map";
import { XBB_CONTACTS_MAX } from "../contract";
import { resolveCountry } from "./countries";
import { findHeader, makeColumns, type Columns } from "./headers";
import {
  URL_IN_TEXT,
  cellRaw,
  cellStr,
  dateCell,
  nameKey,
  normalizeWebsite,
  splitEmails,
  splitPhones,
} from "./normalize";
import type { ParsedXbbFile, XbbContact, XbbCustomer, XbbWarning } from "./types";

export const XBB_MAX_ROWS = 50_000;
export const XBB_MAX_COLUMNS = 200;

const GRID: [string, string[]][] = [
  ["Status", ["客户状态"]],
  ["Stage", ["客户阶段"]],
  ["Loss reason", ["流失原因"]],
  ["Loss note", ["流失备注"]],
  ["Customer type", ["客户类型"]],
  ["Nature", ["客户性质"]],
  ["Grade", ["客户分级"]],
  ["Industry", ["客户行业"]],
  ["Importance", ["客户重要程度", "重要程度"]],
  ["Source", ["客户来源"]],
  ["Tags", ["标签"]],
  ["Short name", ["客户简称"]],
];

const CONTACT_DESC: [string, string][] = [
  ["WeChat", "微信"],
  ["QQ", "QQ"],
  ["Skype", "Skype"],
  ["Gender", "性别"],
  ["Birthday", "生日"],
  ["Hobbies", "爱好"],
  ["Level", "级别"],
  ["Importance", "重要程度"],
  ["Decision role", "决策关系"],
  ["Closeness", "亲密度"],
  ["Postal code", "邮编"],
  ["Notes", "备注"],
  ["XBB owner", "负责人"],
  ["Collaborators", "协同人"],
];

type Draft = {
  customer: XbbCustomer;
  unparsedPhones: string[];
  invalidEmails: string[];
  unrecognizedCountry: string;
  pending: { lines: string[] };
};

function blank(row: unknown[]) {
  for (const c of row) if (c != null && cellStr(c) !== "") return false;
  return true;
}

function extractContact(row: unknown[], cols: Columns, rowNo: number, warnings: XbbWarning[]): XbbContact | null {
  const at = (i: number) => (i >= 0 ? cellStr(row[i]) : "");
  const nameCol = cols.contact("姓名");
  const name = at(nameCol);
  const phoneCol = cols.contact("电话", "联系电话");
  const typeCol = cols.contact("类型");
  const mobileCol = cols.contact("手机");
  const emailCol = cols.contact("邮箱", "电子邮箱");
  const titleCol = cols.contact("职务");
  const deptCol = cols.contact("部门");
  const phoneRaw = phoneCol >= 0 ? cellRaw(row[phoneCol]) : "";
  const mobileRaw = mobileCol >= 0 ? cellRaw(row[mobileCol]) : "";
  const emailRaw = at(emailCol);
  const title = at(titleCol);
  const any = phoneRaw || mobileRaw || emailRaw || title;
  if (!name) {
    if (any) warnings.push({ code: "contactWithoutName", row: rowNo });
    return null;
  }
  const split = splitContactName(name);
  const mobiles = splitPhones(mobileRaw).phones;
  const others = splitPhones(phoneRaw).phones;
  let mobile: string | undefined;
  let phone: string | undefined;
  let rest: string[];
  if (/手机|mobile|cell/i.test(at(typeCol))) {
    const all = [...mobiles, ...others];
    mobile = all[0];
    rest = all.slice(1);
  } else {
    mobile = mobiles[0];
    phone = others[0];
    rest = [...mobiles.slice(1), ...others.slice(1)];
  }
  const emails = splitEmails(emailRaw);
  if (emails.invalid.length) warnings.push({ code: "invalidEmail", row: rowNo, detail: emails.invalid.join(" ") });

  const lines: string[] = [];
  for (const [label, key] of CONTACT_DESC) {
    const v = at(cols.contact(key));
    if (v) lines.push(`${label}: ${v}`);
  }
  const addr = cols
    .contactGroup("地址")
    .map((i) => cellStr(row[i]))
    .filter(Boolean)
    .join(", ");
  if (addr) lines.push(`Address: ${addr}`);
  if (rest.length) lines.push(`Other phones: ${rest.join(", ")}`);
  if (emails.invalid.length) lines.push(`Invalid emails: ${emails.invalid.join(" ")}`);
  if (emails.valid.length > 1) lines.push(`Other emails: ${emails.valid.slice(1).join(", ")}`);

  const email = emails.valid[0];
  const lastName = split.lastName.slice(0, 120);
  const c: XbbContact = {
    key: email ? `e:${email}` : `n:${nameKey(name)}`,
    lastName,
    ...(split.firstName ? { firstName: split.firstName.slice(0, 120) } : {}),
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
    ...(mobile ? { mobile } : {}),
    ...(title ? { title: title.slice(0, 120) } : {}),
    ...(at(deptCol) ? { department: at(deptCol).slice(0, 120) } : {}),
    ...(lines.length ? { description: lines.join("\n").slice(0, 4000) } : {}),
  };
  return c;
}

function addContact(d: Draft, c: XbbContact | null) {
  if (!c) return;
  if (d.customer.contacts.some((x) => x.key === c.key)) return;
  if (d.customer.contacts.length < XBB_CONTACTS_MAX) d.customer.contacts.push(c);
}

function addPhones(d: Draft, raw: string) {
  const { phones, rejected } = splitPhones(raw);
  const have = new Set(d.customer.phones.map((p) => p.replace(/\D/g, "")));
  for (const p of phones) {
    if (!have.has(p.replace(/\D/g, ""))) {
      d.customer.phones.push(p);
      have.add(p.replace(/\D/g, ""));
    }
  }
  for (const r of rejected) {
    d.unparsedPhones.push(r);
    d.customer.warnings.push({ code: "nonPhoneValue", row: d.customer.rows.at(-1), detail: r });
  }
}

function finalize(d: Draft) {
  const c = d.customer;
  if (d.unparsedPhones.length) c.descriptionLines.push(`Unparsed phone values: ${d.unparsedPhones.join(" | ")}`);
  if (d.invalidEmails.length) c.descriptionLines.push(`Invalid emails: ${d.invalidEmails.join(" ")}`);
  if (d.unrecognizedCountry) c.descriptionLines.push(`Unrecognized country: ${d.unrecognizedCountry}`);
  c.descriptionLines.push(...d.pending.lines);
}

export function parseXbbSheet(rows: unknown[][], fileName: string): ParsedXbbFile {
  const out: ParsedXbbFile = {
    fileName,
    format: null,
    dataRows: 0,
    emptyRowsSkipped: 0,
    continuationRows: 0,
    customers: [],
    warnings: [],
  };
  const header = findHeader(rows);
  if (!header) return { ...out, error: "headerNotFound" };
  if (header.paths.length > XBB_MAX_COLUMNS) return { ...out, error: "fileTooLarge" };
  if (!header.format) return { ...out, error: "unsupportedFormat" };
  const format = header.format;
  out.format = format;
  const cols = makeColumns(header.paths);
  const col = {
    name: cols.account("客户名称"),
    owner: cols.account("负责人"),
    prevOwner: cols.account("前负责人"),
    collab: cols.account("协同人"),
    prevCollab: cols.account("前协同人"),
    phone: cols.account("客户电话/电话", "客户电话"),
    email: cols.account("邮箱", "客户邮箱", "电子邮箱"),
    website: cols.account("网址", "客户网址", "官网", "网站"),
    street: cols.account("客户地址/详细地址", "详细地址"),
    state: cols.account("省"),
    city: cols.account("市"),
    district: cols.account("区"),
    postal: cols.account("邮编"),
    country: cols.account("国家"),
    stage: cols.account("客户阶段"),
    status: cols.account("客户状态"),
    type: cols.account("客户类型"),
    parent: cols.account("上级客户", "上级客户/客户名称", "上级客户/名称"),
    parentPhone: cols.account("上级客户/电话", "上级客户/客户电话"),
    createdBy: cols.account("创建人"),
    createdAt: cols.account("创建时间"),
    updatedAt: cols.account("更新时间"),
    lastFollow: cols.account("最后跟进时间"),
    assigned: cols.account("分配时间"),
    returned: cols.account("公海退回时间"),
    archived: cols.account("已归档", "是否归档", "归档"),
    intro: cols.account("客户简介"),
    notes: cols.account("备注"),
  };
  const grid = GRID.map(([label, keys]) => [label, cols.account(...keys)] as const);

  let current: Draft | null = null;
  const drafts: Draft[] = [];

  for (let r = header.firstDataRow; r < rows.length; r++) {
    const row = rows[r] ?? [];
    if (blank(row)) {
      out.emptyRowsSkipped++;
      continue;
    }
    out.dataRows++;
    if (out.dataRows > XBB_MAX_ROWS) return { ...out, customers: [], error: "fileTooLarge" };
    const rowNo = r + 1;
    const at = (i: number) => (i >= 0 ? cellStr(row[i]) : "");
    const name = at(col.name);

    if (!name) {
      out.continuationRows++;
      if (!current) {
        out.warnings.push({ code: "continuationWithoutCustomer", row: rowNo });
        continue;
      }
      current.customer.rows.push(rowNo);
      if (col.phone >= 0) addPhones(current, cellRaw(row[col.phone]));
      addContact(current, extractContact(row, cols, rowNo, current.customer.warnings));
      continue;
    }

    const c: XbbCustomer = {
      fileName,
      format,
      rows: [rowNo],
      name: name.slice(0, 200),
      nameKey: nameKey(name),
      type: "prospect",
      ownerName: "",
      countryCode: null,
      website: null,
      domainKey: null,
      phones: [],
      emails: [],
      billingStreet: null,
      billingCity: null,
      billingState: null,
      billingPostalCode: null,
      descriptionLines: [],
      contacts: [],
      warnings: [],
    };
    const d: Draft = { customer: c, unparsedPhones: [], invalidEmails: [], unrecognizedCountry: "", pending: { lines: [] } };
    current = d;
    drafts.push(d);

    // owner and type
    const owner = at(col.owner);
    const prevOwner = at(col.prevOwner);
    c.ownerName = format === "mine" ? owner || prevOwner : prevOwner || owner;
    if (format === "mine") {
      const kinds = [at(col.type), at(col.status), at(col.stage)].map((v) => v.split("-")[0].trim());
      c.type = kinds.includes("渠道客户") ? "distributor" : kinds.includes("成交客户") ? "customer" : "prospect";
    }

    addPhones(d, col.phone >= 0 ? cellRaw(row[col.phone]) : "");

    const emails = splitEmails(col.email >= 0 ? cellRaw(row[col.email]) : "");
    c.emails = emails.valid;
    for (const bad of emails.invalid) {
      d.invalidEmails.push(bad);
      c.warnings.push({ code: "invalidEmail", row: rowNo, detail: bad });
    }

    // country
    const countryRaw = at(col.country);
    const country = countryRaw ? resolveCountry(countryRaw) : null;
    if (country?.code) c.countryCode = country.code;
    else if (countryRaw) {
      d.unrecognizedCountry = countryRaw;
      c.warnings.push({ code: "unknownCountry", row: rowNo, detail: countryRaw });
    }

    // address and website
    let street = at(col.street);
    let websiteRaw = at(col.website);
    const urlInAddress = URL_IN_TEXT.exec(street)?.[0];
    if (urlInAddress) {
      street = street.replace(urlInAddress, "").replace(/\s{2,}/g, " ").replace(/^[\s,，;；-]+|[\s,，;；-]+$/g, "");
      c.warnings.push({ code: "urlInAddress", row: rowNo, detail: urlInAddress });
      if (!websiteRaw) websiteRaw = urlInAddress;
    }
    for (const cand of [countryRaw, country?.cjk, country?.latin]) {
      if (cand && street.toLowerCase().startsWith(cand.toLowerCase())) {
        street = street.slice(cand.length).replace(/^[\s,，.;；-]+/, "");
        break;
      }
    }
    if (websiteRaw) {
      const w = normalizeWebsite(websiteRaw);
      if (w) {
        c.website = w.url;
        c.domainKey = w.domainKey;
      } else {
        c.warnings.push({ code: "invalidWebsite", row: rowNo, detail: websiteRaw });
        d.pending.lines.push(`Invalid website: ${websiteRaw}`);
      }
    }
    const city = at(col.city);
    const district = at(col.district);
    if (city && district && street) street = `${street}, ${district}`;
    else if (city && district) street = district;
    c.billingStreet = street.slice(0, 500) || null;
    c.billingCity = (city || district).slice(0, 120) || null;
    c.billingState = at(col.state).slice(0, 120) || null;
    c.billingPostalCode = at(col.postal).slice(0, 20) || null;

    // description lines
    const own = [
      owner && `XBB owner: ${owner}`,
      prevOwner && `Previous owner: ${prevOwner}`,
      (at(col.collab) || at(col.prevCollab)) && `Collaborators: ${at(col.collab) || at(col.prevCollab)}`,
    ].filter(Boolean);
    if (own.length) c.descriptionLines.push(own.join(" | "));
    const meta = grid.flatMap(([label, i]) => (at(i) ? [`${label}: ${at(i)}`] : []));
    if (meta.length) c.descriptionLines.push(meta.join(" | "));
    if (at(col.parent)) c.descriptionLines.push(`Parent customer: ${at(col.parent)}${at(col.parentPhone) ? ` (${at(col.parentPhone)})` : ""}`);
    const dt = (i: number) => (i >= 0 ? dateCell(row[i]) : "");
    const times = [
      (at(col.createdBy) || dt(col.createdAt)) &&
        `Created by ${at(col.createdBy) || "?"}${dt(col.createdAt) ? ` at ${dt(col.createdAt)}` : ""}`,
      dt(col.updatedAt) && `updated ${dt(col.updatedAt)}`,
      at(col.lastFollow) && `last follow-up ${dt(col.lastFollow)}`,
      dt(col.assigned) && `assigned ${dt(col.assigned)}`,
      dt(col.returned) && `returned to pool ${dt(col.returned)}`,
      /^(是|yes|true|1|已归档)$/i.test(at(col.archived)) && "archived: yes",
    ].filter(Boolean);
    if (times.length) c.descriptionLines.push(times.join("; "));
    if (at(col.intro)) c.descriptionLines.push(`Intro: ${at(col.intro)}`);
    if (col.notes >= 0 && cellRaw(row[col.notes])) c.descriptionLines.push(`Notes: ${cellRaw(row[col.notes])}`);

    addContact(d, extractContact(row, cols, rowNo, c.warnings));
  }

  for (const d of drafts) {
    finalize(d);
    out.customers.push(d.customer);
  }
  return out;
}
