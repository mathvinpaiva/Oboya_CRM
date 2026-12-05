import { z } from "zod";

export const XBB_BATCH_MAX = 25;
export const XBB_CONTACTS_MAX = 30;
/** Max serialized request body of one batch call; clients split batches by this. */
export const XBB_BATCH_BYTES_MAX = 1024 * 1024;
export const XBB_FILES_MAX = 2;
export const XBB_FILE_BYTES_MAX = 10 * 1024 * 1024;
export const XBB_DESCRIPTION_MAX = 8000;
export const XBB_EXTERNAL_REF_RE = /^xbb:[\p{L}\p{N}]{1,190}$/u;

const countryCode = z.string().regex(/^[A-Z]{2}$/);
const httpUrl = z
  .string()
  .max(500)
  .refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  });

export const ImportContactSchema = z.object({
  firstName: z.string().max(120).optional(),
  lastName: z.string().min(1).max(120),
  email: z.string().email().max(254).optional(),
  phone: z.string().max(60).optional(),
  mobile: z.string().max(60).optional(),
  title: z.string().max(120).optional(),
  department: z.string().max(120).optional(),
  description: z.string().max(4000).optional(),
});
export type ImportContact = z.infer<typeof ImportContactSchema>;

export const ImportAccountFieldsSchema = z.object({
  name: z.string().min(1).max(200),
  type: z.enum(["customer", "prospect", "distributor"]),
  countryCode: countryCode.optional(),
  billingCountryCode: countryCode.optional(),
  website: httpUrl.optional(),
  phone: z.string().max(60).optional(),
  email: z.string().email().max(254).optional(),
  billingStreet: z.string().max(500).optional(),
  billingCity: z.string().max(120).optional(),
  billingState: z.string().max(120).optional(),
  billingPostalCode: z.string().max(20).optional(),
  description: z.string().max(XBB_DESCRIPTION_MAX).optional(),
});
export type ImportAccountFields = z.infer<typeof ImportAccountFieldsSchema>;

export const ImportAccountRowSchema = z
  .object({
    clientKey: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    action: z.enum(["create", "merge"]),
    matchId: z.string().uuid().nullable(),
    externalRef: z.string().regex(XBB_EXTERNAL_REF_RE),
    ownerId: z.string().uuid(),
    fields: ImportAccountFieldsSchema,
    contacts: z.array(ImportContactSchema).max(XBB_CONTACTS_MAX),
  })
  .refine((r) => r.action !== "merge" || r.matchId !== null, {
    path: ["matchId"],
    message: "matchId required for merge",
  });
export type ImportAccountRow = z.infer<typeof ImportAccountRowSchema>;

export const ImportBatchRequestSchema = z
  .object({
    entityId: z.string().uuid().nullable(),
    rows: z.array(ImportAccountRowSchema).min(1).max(XBB_BATCH_MAX),
  })
  .refine((b) => new Set(b.rows.map((r) => r.clientKey)).size === b.rows.length, {
    path: ["rows"],
    message: "duplicate clientKey",
  });
export type ImportBatchRequest = z.infer<typeof ImportBatchRequestSchema>;

export type ImportRowStatus = "created" | "updated" | "unchanged" | "error";
export type ImportErrorCode =
  | "invalid_owner"
  | "match_not_found"
  | "forbidden"
  | "constraint"
  | "duplicate"
  | "failed";

export type ImportRowResult = {
  clientKey: string;
  status: ImportRowStatus;
  accountId: string | null;
  contactsCreated: number;
  contactsSkipped: number;
  filledFields: string[];
  errorCode: ImportErrorCode | null;
};
export type ImportBatchResponse = { results: ImportRowResult[] };

export type ImportContextResponse = {
  me: { id: string };
  users: { id: string; fullName: string; email: string }[];
  entities: { id: string; name: string }[];
  defaultEntityId: string;
  accounts: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    website: string | null;
    externalRef: string | null;
  }[];
  truncated: boolean;
};
