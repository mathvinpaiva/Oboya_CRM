import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient, isServiceRoleConfigured } from "@/lib/supabase/admin";
import { MAX_BODY_BYTES, decodeUtf8Strict } from "@/lib/crm/inbound/signature";
import { COUNTRY_HEADER, SIGNATURE_HEADER, authenticateAtlas } from "@/lib/crm/atlas/signature";

/**
 * Shared by the Oboya Atlas endpoints (contract in docs/ATLAS-INTEGRATION.md). No user session: the caller is an Atlas
 * installation, authenticated by an HMAC signature with the secret of its country, and the work is done with the service
 * role (allowed here by AGENTS.md rule 7). Every handler gets the country that signed the request and must stay inside it.
 */

export const json = (body: Record<string, unknown>, status: number) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

class BodyTooLarge extends Error {}

/** Raw request bytes, capped at MAX_BODY_BYTES (the HMAC is computed over these). */
async function readBody(request: Request): Promise<Buffer> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw new BodyTooLarge();
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export type AtlasContext = {
  db: SupabaseClient;
  country: string;
  siteUrl: string;
  /** Decoded body ("" for a GET). */
  body: string;
  url: URL;
};

export async function atlasRoute(request: Request, method: "GET" | "POST", handler: (ctx: AtlasContext) => Promise<Response>): Promise<Response> {
  // without the public site URL the "open in CRM" links would be broken
  if (!isServiceRoleConfigured() || !process.env.NEXT_PUBLIC_SITE_URL?.trim()) return json({ error: "Service unavailable" }, 503);

  let raw: Buffer;
  try {
    raw = await readBody(request);
  } catch (error) {
    if (error instanceof BodyTooLarge) return json({ error: "Payload too large" }, 413);
    return json({ error: "Bad request" }, 400);
  }

  const url = new URL(request.url);
  const auth = authenticateAtlas({
    env: process.env,
    method,
    pathWithQuery: url.pathname + url.search,
    countryHeader: request.headers.get(COUNTRY_HEADER),
    signatureHeader: request.headers.get(SIGNATURE_HEADER),
    rawBody: raw,
  });
  if (!auth.ok) {
    return json({ error: auth.status === 503 ? "Service unavailable" : auth.status === 400 ? "Bad request" : "Unauthorized" }, auth.status);
  }

  const body = decodeUtf8Strict(raw);
  if (body === null) return json({ error: "Invalid encoding" }, 400);

  try {
    return await handler({ db: createServiceClient(), country: auth.country, siteUrl: process.env.NEXT_PUBLIC_SITE_URL ?? "", body, url });
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    console.error("[inbound/atlas] failed", code ?? (error instanceof Error ? error.message : "unknown"));
    return json({ error: "Internal error" }, 500);
  }
}

/** Parses a JSON body; null when it is not JSON. */
export function parseJson(body: string): { ok: true; data: unknown } | { ok: false } {
  try {
    return { ok: true, data: JSON.parse(body) };
  } catch {
    return { ok: false };
  }
}
