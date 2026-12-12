// Node-only adapters for operator-installed public chain files and the local Ogmios service.
import { constants, open } from "node:fs/promises";
import type { SettlementSourcesV2 } from "./settlement-v2.js";

async function readBytes(path: string | undefined, max: number) {
  if (!path) throw new Error("Configure the settlement genesis source");
  const fd = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const st = await fd.stat();
    if (!st.isFile() || st.size > max) throw new Error("Invalid settlement configuration file");
    const bytes = await fd.readFile();
    if (bytes.length > max) throw new Error("Settlement configuration exceeds supported size");
    return bytes;
  } finally { await fd.close(); }
}
export function nodeSettlementSources(network: string): SettlementSourcesV2 {
  if (network === "preprod") {
    const path = process.env.K0NGO_PREPROD_CONFIG;
    return { name: network, readConfig: async () => JSON.parse((await readBytes(path, 131072)).toString("utf8")) };
  }
  if (network !== "yaci") throw new Error("Unsupported settlement network");
  const path = process.env.K0NGO_YACI_GENESIS;
  const endpoint = new URL(process.env.OGMIOS_URL || "about:blank");
  if (!["ws:", "http:"].includes(endpoint.protocol) ||
      !["127.0.0.1", "[::1]", "localhost"].includes(endpoint.hostname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error("Configure local OGMIOS_URL");
  endpoint.protocol = "http:";
  return { name: network, readGenesis: () => readBytes(path, 2097152), queryOgmios: async method => {
    const id = "k0ngo-era";
    const res = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method }) });
    if (!res.ok) throw new Error("Local Ogmios unavailable");
    const msg = await res.json() as { jsonrpc?: string; id?: string; error?: unknown; result?: unknown };
    if (msg.jsonrpc !== "2.0" || msg.id !== id || "error" in msg || !("result" in msg)) throw new Error("Local era query failed");
    return msg.result;
  } };
}
