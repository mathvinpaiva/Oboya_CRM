import { z } from "zod";
import { ATLAS_REF_RE } from "./normalize";

const trimmed = (max: number) => z.string().trim().max(max);
const optional = (max: number) => trimmed(max).optional().transform((v) => (v ? v : undefined));
// The seeded entities use ids like 00000000-0000-4000-8000-000000000201; accept any canonical UUID.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EMAIL_RE = /^[^@\s*%_,()]+@[^@\s*%_,()]+\.[^@\s*%_,()]+$/;

/** Only http(s) sites are stored: a javascript: or data: value is dropped, a bare domain gets https://. */
function safeWebsite(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v.replace(/^\/+/, "")}`;
  try {
    const u = new URL(withScheme);
    return u.protocol === "http:" || u.protocol === "https:" ? withScheme : undefined;
  } catch {
    return undefined;
  }
}

export const COMPANY_LIMITS = { name: 200, field: 120, registration: 40, text: 500 } as const;

/** The company as Atlas knows it. Unknown keys are dropped. */
export const companySchema = z.object({
  name: trimmed(COMPANY_LIMITS.name).min(1),
  tradeName: optional(COMPANY_LIMITS.name),
  registration: optional(COMPANY_LIMITS.registration), // CNPJ, CIPC number... (empty when the source has none)
  website: optional(COMPANY_LIMITS.field).transform(safeWebsite),
  phone: optional(32),
  email: optional(254).transform((v) => (v && EMAIL_RE.test(v) ? v.toLowerCase() : undefined)),
  street: optional(COMPANY_LIMITS.field),
  city: optional(COMPANY_LIMITS.field),
  state: optional(COMPANY_LIMITS.field),
  postalCode: optional(20),
  activityCode: optional(20), // CNAE / ISIC code
  activityName: optional(COMPANY_LIMITS.field),
  lens: optional(60),
  segment: optional(COMPANY_LIMITS.field),
  fit: z.number().int().min(0).max(100).optional(),
  atlasUrl: optional(300),
});

export const lookupSchema = z.object({
  atlasRef: z.string().regex(ATLAS_REF_RE),
  company: companySchema.pick({ name: true, registration: true, city: true }),
});

export const sendSchema = z.object({
  atlasRef: z.string().regex(ATLAS_REF_RE),
  entityId: z.string().regex(UUID_RE),
  userEmail: z.string().trim().toLowerCase().max(254).regex(EMAIL_RE),
  confirmSimilar: z.boolean().optional().default(false),
  company: companySchema,
});

export type AtlasCompany = z.infer<typeof companySchema>;
export type LookupPayload = z.infer<typeof lookupSchema>;
export type SendPayload = z.infer<typeof sendSchema>;

export const accountsQuerySchema = z.object({
  cursor: z.string().regex(UUID_RE).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

export type ParseResult<T> = { ok: true; data: T } | { ok: false; issues: { path: string; code: string }[] };

function toResult<T>(r: { success: true; data: T } | { success: false; error: z.ZodError }): ParseResult<T> {
  if (r.success) return { ok: true, data: r.data };
  // paths and codes only, never the values
  return { ok: false, issues: r.error.issues.map((i) => ({ path: i.path.join("."), code: i.code })) };
}

export const parseSend = (input: unknown) => toResult(sendSchema.safeParse(input));
export const parseLookup = (input: unknown) => toResult(lookupSchema.safeParse(input));
export const parseAccountsQuery = (input: unknown) => toResult(accountsQuerySchema.safeParse(input));
