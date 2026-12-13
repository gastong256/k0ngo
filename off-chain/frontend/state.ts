import { mkdir, open, readdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import type { Action, Locator } from "./model.js";
import { hash, json } from "./ledger.js";

export type Attempt = {
  txid: string; action: Action; deployment: string; payer: string; locator: Locator; body: string;
  acknowledged: boolean;
};

export function transactionStore(dir: string) {
  const path = (txid: string) => join(dir, txid + ".json");
  return {
    async get(txid: string): Promise<Attempt | undefined> {
      if (!hash(txid)) return;
      try { return JSON.parse(await readFile(path(txid), "utf8")); }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
    },
    async all(): Promise<Attempt[]> {
      const files = await readdir(dir).catch(err => {
        if (err.code === "ENOENT") return [];
        throw err;
      });
      return Promise.all(files.filter(f => f.endsWith(".json") && hash(f.slice(0, -5))).sort()
        .map(async f => JSON.parse(await readFile(join(dir, f), "utf8")) as Attempt));
    },
    async save(item: Attempt) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = path(item.txid) + ".tmp";
      const file = await open(tmp, "w", 0o600);
      try { await file.writeFile(json(item) + "\n"); await file.sync(); }
      finally { await file.close(); }
      await rename(tmp, path(item.txid));
      const directory = await open(dir, "r");
      try { await directory.sync(); }
      finally { await directory.close(); }
    },
  };
}
