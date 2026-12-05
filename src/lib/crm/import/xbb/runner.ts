import type { ImportBatchRequest } from "../contract";
import type { PostBatchResult, RunImport, RunReport } from "./types";

const RETRY_5XX = 2;
const RETRY_429 = 3;
const DEFAULT_429_WAIT_S = 10;

type Opts = Parameters<RunImport>[1] & { sleep?: (ms: number) => Promise<void> };

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const runImport = async (batches: ImportBatchRequest[], opts: Opts): Promise<RunReport> => {
  const sleep = opts.sleep ?? defaultSleep;
  const report: RunReport = { results: [], cancelled: false, batchErrors: {} };
  const rowsTotal = batches.reduce((n, b) => n + b.rows.length, 0);
  let rowsDone = 0;
  const progress = (batchesDone: number, retrying = false) =>
    opts.onProgress?.({ batchesDone, batchesTotal: batches.length, rowsDone, rowsTotal, retrying });
  progress(0);

  for (let i = 0; i < batches.length; i++) {
    if (opts.signal?.aborted) {
      report.cancelled = true;
      break;
    }
    const batch = batches[i];
    let tries5xx = 0;
    let tries429 = 0;
    let failure = "failed";
    for (;;) {
      let res: PostBatchResult;
      try {
        res = await opts.post(batch);
      } catch {
        res = { status: 0 };
      }
      if (res.status >= 200 && res.status < 300 && res.body && "results" in res.body) {
        report.results.push(...res.body.results);
        break;
      }
      if (res.status === 429) {
        failure = "rate_limited";
        if (tries429++ >= RETRY_429) break;
        progress(i, true);
        await sleep((res.retryAfterSeconds ?? DEFAULT_429_WAIT_S) * 1000);
        continue;
      }
      if (res.status === 0 || res.status >= 500) {
        failure = res.status === 0 ? "network" : "failed";
        if (tries5xx++ >= RETRY_5XX) break;
        progress(i, true);
        await sleep(1000 * tries5xx);
        continue;
      }
      if (res.status === 401 || res.status === 403) report.authFailed = true;
      failure = (res.body && "code" in res.body && res.body.code) || (res.body && "error" in res.body && res.body.error) || "failed";
      break;
    }
    const answered = new Set(report.results.map((r) => r.clientKey));
    for (const row of batch.rows) {
      if (!answered.has(row.clientKey)) report.batchErrors[row.clientKey] = failure;
    }
    rowsDone += batch.rows.length;
    progress(i + 1);
    if (report.authFailed) {
      report.cancelled = true;
      break;
    }
  }
  return report;
};
