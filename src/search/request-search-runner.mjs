import { Worker } from "node:worker_threads";
import { currentPersonId } from "../person-context.mjs";

export class RequestSearchRunner {
  constructor(databaseTarget, { timeoutMs = 15_000, traceOnly = false } = {}) {
    this.databaseTarget = databaseTarget;
    this.timeoutMs = timeoutMs;
    this.traceOnly = traceOnly;
    this.worker = null;
    this.pending = null;
  }

  search({ query, nowUtc }) {
    if (this.pending) return Promise.resolve({ skipped: "A previous lookup is still running." });
    if (!this.worker) {
      const worker = new Worker(new URL("./request-search-worker.mjs", import.meta.url), {
        workerData: { databaseTarget: this.databaseTarget, traceOnly: this.traceOnly },
      });
      this.worker = worker;
      worker.on("message", (result) => {
        if (this.worker === worker) this.finish(result);
      });
      const unavailable = () => {
        if (this.worker !== worker) return;
        this.worker = null;
        this.finish({ unavailable: "The request search worker stopped." });
      };
      worker.on("error", unavailable);
      worker.on("exit", unavailable);
      worker.unref();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.finish({ unavailable: "The request search timed out." });
        void this.close();
      }, this.timeoutMs).unref();
      this.pending = { resolve, timer };
      try {
        this.worker.postMessage({ personId: currentPersonId(), query, nowUtc });
      } catch {
        this.finish({ unavailable: "The request search could not start." });
        void this.close();
      }
    });
  }

  finish(result) {
    if (!this.pending) return;
    const { timer, resolve } = this.pending;
    this.pending = null;
    clearTimeout(timer);
    resolve(result);
  }

  async close() {
    const worker = this.worker;
    this.worker = null;
    this.finish({ unavailable: "The request search worker stopped." });
    await worker?.terminate();
  }
}
