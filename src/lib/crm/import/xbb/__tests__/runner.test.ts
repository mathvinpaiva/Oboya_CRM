import { describe, expect, it, vi } from "vitest";
import type { ImportBatchRequest } from "../../contract";
import { runImport } from "../runner";
import type { PostBatchResult } from "../types";

const U = "00000000-0000-4000-8000-0000000000aa";
const batch = (...keys: string[]): ImportBatchRequest => ({
  entityId: null,
  rows: keys.map((clientKey) => ({
    clientKey,
    action: "create" as const,
    matchId: null,
    externalRef: "xbb:x",
    ownerId: U,
    fields: { name: "n", type: "prospect" as const },
    contacts: [],
  })),
});
const ok = (b: ImportBatchRequest): PostBatchResult => ({
  status: 200,
  body: {
    results: b.rows.map((r) => ({
      clientKey: r.clientKey,
      status: "created" as const,
      accountId: null,
      contactsCreated: 0,
      contactsSkipped: 0,
      filledFields: [],
      errorCode: null,
    })),
  },
});
const sleep = vi.fn(async () => {});

describe("runImport", () => {
  it("runs sequentially and reports progress", async () => {
    const progress = vi.fn();
    const r = await runImport([batch("a"), batch("b")], { post: async (b) => ok(b), onProgress: progress, sleep });
    expect(r.results).toHaveLength(2);
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ batchesDone: 2, rowsDone: 2, rowsTotal: 2 }));
  });

  it("retries a 5xx twice, then marks rows as error", async () => {
    const post = vi.fn(async () => ({ status: 503 }) as PostBatchResult);
    const r = await runImport([batch("a", "b")], { post, sleep });
    expect(post).toHaveBeenCalledTimes(3);
    expect(r.batchErrors).toEqual({ a: "failed", b: "failed" });
  });

  it("recovers after a transient network failure", async () => {
    const post = vi.fn().mockRejectedValueOnce(new Error("x")).mockImplementation(async (b) => ok(b));
    const r = await runImport([batch("a")], { post, sleep });
    expect(r.results).toHaveLength(1);
    expect(r.batchErrors).toEqual({});
  });

  it("honours Retry-After on 429", async () => {
    const wait = vi.fn(async () => {});
    const post = vi
      .fn()
      .mockResolvedValueOnce({ status: 429, retryAfterSeconds: 7 })
      .mockImplementation(async (b) => ok(b));
    const r = await runImport([batch("a")], { post, sleep: wait });
    expect(wait).toHaveBeenCalledWith(7000);
    expect(r.results).toHaveLength(1);
  });

  it("does not retry other 4xx", async () => {
    const post = vi.fn(async () => ({ status: 400, body: { error: "Invalid owner", code: "invalid_owner" } }) as PostBatchResult);
    const r = await runImport([batch("a")], { post, sleep });
    expect(post).toHaveBeenCalledTimes(1);
    expect(r.batchErrors).toEqual({ a: "invalid_owner" });
  });

  it("stops after the in-flight batch when aborted", async () => {
    const ac = new AbortController();
    const post = vi.fn(async (b: ImportBatchRequest) => {
      ac.abort();
      return ok(b);
    });
    const r = await runImport([batch("a"), batch("b")], { post, signal: ac.signal, sleep });
    expect(post).toHaveBeenCalledTimes(1);
    expect(r.cancelled).toBe(true);
    expect(r.results).toHaveLength(1);
  });
});

describe("runImport auth", () => {
  it("stops the run on 401 and flags it", async () => {
    const post = vi.fn(async () => ({ status: 401, body: { error: "Unauthorized" } }) as PostBatchResult);
    const r = await runImport([batch("a"), batch("b")], { post, sleep });
    expect(post).toHaveBeenCalledTimes(1);
    expect(r.cancelled).toBe(true);
    expect(r.authFailed).toBe(true);
    expect(r.batchErrors).toEqual({ a: "Unauthorized" });
  });
});
