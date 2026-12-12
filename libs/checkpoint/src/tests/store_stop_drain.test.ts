import { describe, expect, it, vi } from "vitest";
import { InMemoryStore } from "../store/memory.js";
import { AsyncBatchedStore } from "../store/batch.js";

describe("AsyncBatchedStore shutdown", () => {
  it.each([false, true])(
    "settles queued operations after an in-flight batch (fails: %s)",
    async (failFirst) => {
      const underlying = new InMemoryStore();
      const originalBatch = underlying.batch.bind(underlying);
      let release!: () => void;
      let entered!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const error = new Error("first batch failed");
      vi.spyOn(underlying, "batch").mockImplementationOnce(async (ops) => {
        entered();
        await gate;
        if (failFirst) throw error;
        return originalBatch(ops);
      });
      const store = new AsyncBatchedStore(underlying);
      store.start();
      const first = store.put(["docs"], "first", { n: 1 });
      // Observe rejection before releasing the batch to avoid an unhandled rejection.
      const firstResult = first.catch((reason) => reason);
      await started;
      const queued = store.put(["docs"], "queued", { n: 2 });
      const settled = vi.fn();
      void queued.then(settled);
      const stopped = store.stop();
      release();
      await stopped;
      if (failFirst) expect(await firstResult).toBe(error);
      else await firstResult;
      expect(settled).toHaveBeenCalledOnce();
      expect((await underlying.get(["docs"], "queued"))?.value).toEqual({
        n: 2,
      });
      expect(store.isRunning).toBe(false);
    }
  );
});
