import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ revoked: true, setAll: null as null | ((c: unknown[]) => void) }));

vi.mock("@/lib/auth/casdoor/revocation", () => ({
  isCasdoorSessionRevoked: async () => mocks.revoked,
}));
vi.mock("@/lib/supabase/env", () => ({ getSupabaseEnv: () => ({ url: "http://x", anonKey: "k" }) }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (_u: string, _k: string, opts: { cookies: { setAll: (c: unknown[]) => void } }) => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "u1", app_metadata: {} } } }),
      signOut: async () => {
        opts.cookies.setAll([{ name: "sb-x-auth-token", value: "", options: { maxAge: 0 } }]);
        return { error: null };
      },
    },
  }),
}));

import { updateSession } from "../proxy";

describe("updateSession with a revoked Casdoor session", () => {
  beforeEach(() => {
    mocks.revoked = true;
  });

  it("renders /login with cleared cookies instead of redirecting", async () => {
    const res = await updateSession(new NextRequest("http://localhost/login?error=signedout"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.cookies.get("sb-x-auth-token")?.value).toBe("");
  });

  it("redirects other pages to /login and carries the cookie deletions", async () => {
    const res = await updateSession(new NextRequest("http://localhost/leads"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login?error=signedout");
    expect(res.cookies.get("sb-x-auth-token")?.value).toBe("");
  });
});
