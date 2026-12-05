import type {
  ImportAccountFields,
  ImportBatchRequest,
  ImportBatchResponse,
  ImportContact,
  ImportContextResponse,
} from "../contract";

export type XbbFormat = "mine" | "pool";

export type XbbWarningCode =
  | "continuationWithoutCustomer"
  | "invalidEmail"
  | "nonPhoneValue"
  | "invalidWebsite"
  | "urlInAddress"
  | "unknownCountry"
  | "contactWithoutName"
  | "sharedIdentifier"
  | "ambiguousMatch"
  | "existingTruncated"
  | "descriptionTruncated";

export type XbbErrorCode = "sheetNotFound" | "headerNotFound" | "unsupportedFormat" | "fileTooLarge";

export type XbbWarning = { code: XbbWarningCode; row?: number; detail?: string };

export type XbbContact = ImportContact & { key: string };

export type XbbCustomer = {
  fileName: string;
  format: XbbFormat;
  /** 1-based spreadsheet row numbers that fed this customer (first row + continuations). */
  rows: number[];
  name: string;
  nameKey: string;
  type: "customer" | "prospect" | "distributor";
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
  descriptionLines: string[];
  contacts: XbbContact[];
  warnings: XbbWarning[];
};

export type ParsedXbbFile = {
  fileName: string;
  format: XbbFormat | null;
  dataRows: number;
  emptyRowsSkipped: number;
  continuationRows: number;
  customers: XbbCustomer[];
  warnings: XbbWarning[];
  error?: XbbErrorCode;
};

export type MatchBy = "externalRef" | "name" | "email" | "phone" | "domain";
export type PlanAction = "create" | "merge" | "skip";

export type PlanRow = {
  clientKey: string;
  display: {
    name: string;
    country: string | null;
    ownerName: string;
    sources: string[];
    memberCount: number;
    alsoKnownAs: string[];
  };
  match: { accountId: string; by: MatchBy } | null;
  action: PlanAction;
  filledFieldsPreview: string[];
  contactsCount: number;
  warnings: XbbWarning[];
  error?: string;
  /** Standardized payload; ownerId is resolved by toBatches from the owner map. */
  externalRef: string;
  fields: ImportAccountFields;
  contacts: ImportContact[];
};

export type ImportPlan = {
  rows: PlanRow[];
  /** True when the existing-accounts context was truncated (matching may miss duplicates). */
  truncated: boolean;
  counts: {
    customers: number;
    new: number;
    merge: number;
    inFileMerged: number;
    contacts: number;
    errors: number;
  };
  ownerNames: { name: string; count: number; autoUserId: string | null }[];
};

export type RunProgress = {
  batchesDone: number;
  batchesTotal: number;
  rowsDone: number;
  rowsTotal: number;
  retrying?: boolean;
};

export type RunReport = {
  results: ImportBatchResponse["results"];
  cancelled: boolean;
  /** Set when the run stopped on 401/403 (session expired or no permission). */
  authFailed?: boolean;
  /** clientKey -> error code for rows of batches that failed at transport/4xx level. */
  batchErrors: Record<string, string>;
};

/** HTTP-ish result returned by the injected `post` used by runImport. */
export type PostBatchResult = {
  status: number;
  retryAfterSeconds?: number;
  body?: ImportBatchResponse | { error?: string; code?: string };
};

// Signatures implemented by task 2 (exported from src/lib/crm/import/xbb/index.ts), called by task 3.
export type ReadXbbWorkbook = (file: File) => Promise<unknown[][]>;
export type ParseXbbSheet = (rows: unknown[][], fileName: string) => ParsedXbbFile;
export type BuildImportPlan = (
  files: ParsedXbbFile[],
  ctx: ImportContextResponse,
  now: Date
) => ImportPlan;
export type ToBatches = (
  plan: ImportPlan,
  ownerMap: Record<string, string>,
  overrides: Record<string, "create" | "merge" | "skip">,
  entityId: string | null,
  meId: string
) => ImportBatchRequest[];
export type RunImport = (
  batches: ImportBatchRequest[],
  opts: {
    post: (batch: ImportBatchRequest) => Promise<PostBatchResult>;
    onProgress?: (p: RunProgress) => void;
    signal?: AbortSignal;
  }
) => Promise<RunReport>;
export type ReportToCsv = (plan: ImportPlan, report: RunReport) => string;
