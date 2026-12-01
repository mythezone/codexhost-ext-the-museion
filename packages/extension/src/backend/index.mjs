import { randomUUID } from "node:crypto";
import { sanitizeJsonValue } from "../shared/json.ts";
import { createBackendEngine, methods } from "./rpc.ts";

export async function activate(ctx) {
  const engine = await createBackendEngine(ctx);
  const receipts = new Map();

  function toJsonReply(value) {
    const clean = sanitizeJsonValue(value);
    return clean === undefined ? null : clean;
  }

  function getReceipt(id) {
    const item = receipts.get(id);
    if (!item) throw new Error("Unknown or expired operation");
    if (item.status === "pending") return { operationId: id, status: "pending" };
    if (item.status === "failed") throw new Error(item.error);
    return toJsonReply(item.value);
  }

  for (const name of methods) {
    ctx.handle(name, async (params) => {
      for (const [k, v] of receipts) {
        if (v.expires < Date.now()) receipts.delete(k);
      }
      if (name === "museion/operations/get") {
        return getReceipt(params?.operationId);
      }
      const promise = engine.call(name, params ?? {}).then(toJsonReply);
      const id = randomUUID();
      let timer;
      try {
        return await Promise.race([
          promise,
          new Promise((resolve) => {
            timer = setTimeout(() => {
              const job = { status: "pending", expires: Date.now() + 5 * 60_000 };
              receipts.set(id, job);
              promise
                .then(
                  (value) => Object.assign(job, { status: "completed", value }),
                  (err) =>
                    Object.assign(job, {
                      status: "failed",
                      error: err instanceof Error ? err.message : String(err),
                    }),
                )
                .finally(() => {
                  job.expires = Date.now() + 5 * 60_000;
                });
              resolve({ operationId: id, status: "pending" });
            }, 1400);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    });
  }

  return {
    async dispose() {
      receipts.clear();
      await engine.dispose();
    },
  };
}
