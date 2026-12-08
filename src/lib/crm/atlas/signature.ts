import {
  SIGNATURE_HEADER,
  computeSignature,
  verifySignature,
  type SignatureCheck,
} from "@/lib/crm/inbound/signature";

/**
 * Requests from Oboya Atlas. Same HMAC scheme as the website's inbound leads, with two additions:
 *   - the signed message also names the method, the path with its query and the country, so a signature cannot be
 *     replayed on another route, with other parameters, or for another country;
 *   - the secret is per country (ATLAS_INTEGRATION_SECRET_<CC>): an Atlas installation can only read and write the
 *     accounts of its own country.
 *
 *   X-Atlas-Country: ZA
 *   X-Oboya-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + METHOD + "\n" + path?query + "\n" + CC + "\n" + rawBody)>
 */
export const COUNTRY_HEADER = "x-atlas-country";
export { SIGNATURE_HEADER };

const COUNTRY_RE = /^[A-Z]{2}$/;

/** The bytes that are signed after `t.`: method, path and query, country, then the raw body. */
export function signedBytes(method: string, pathWithQuery: string, country: string, rawBody: Uint8Array | string): Buffer {
  const head = Buffer.from(`${method.toUpperCase()}\n${pathWithQuery}\n${country}\n`, "utf8");
  const body = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : Buffer.from(rawBody);
  return Buffer.concat([head, body]);
}

export function atlasSignatureHeader(
  secret: string,
  method: string,
  pathWithQuery: string,
  country: string,
  rawBody: Uint8Array | string = "",
  timestamp = Math.floor(Date.now() / 1000)
): string {
  const v1 = computeSignature(secret, timestamp, signedBytes(method, pathWithQuery, country, rawBody));
  return `t=${timestamp},v1=${v1}`;
}

/**
 * The secret of a country, from the environment: ATLAS_INTEGRATION_SECRET_<CC> when that country has its own, else the shared
 * ATLAS_INTEGRATION_SECRET used by every Atlas installation. Null when neither is set (the request is refused).
 */
export function secretForCountry(env: Record<string, string | undefined>, country: string): string | null {
  if (!COUNTRY_RE.test(country)) return null;
  const own = env[`ATLAS_INTEGRATION_SECRET_${country}`]?.trim();
  if (own) return own;
  const shared = env.ATLAS_INTEGRATION_SECRET?.trim();
  return shared ? shared : null;
}

export type AtlasAuth =
  | { ok: true; country: string }
  | { ok: false; status: 400 | 401 | 503 };

export function authenticateAtlas(args: {
  env: Record<string, string | undefined>;
  method: string;
  pathWithQuery: string;
  countryHeader: string | null;
  signatureHeader: string | null;
  rawBody: Uint8Array;
  nowSeconds?: number;
}): AtlasAuth {
  const country = (args.countryHeader ?? "").trim().toUpperCase();
  if (!COUNTRY_RE.test(country)) return { ok: false, status: 400 };
  const secret = secretForCountry(args.env, country);
  // a country without a secret answers like a bad signature, so the response does not tell which countries are configured
  if (!secret) return { ok: false, status: 401 };
  const check: SignatureCheck = verifySignature(
    secret,
    args.signatureHeader,
    signedBytes(args.method, args.pathWithQuery, country, args.rawBody),
    args.nowSeconds
  );
  return check.ok ? { ok: true, country } : { ok: false, status: 401 };
}
