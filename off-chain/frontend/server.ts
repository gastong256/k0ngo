import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BlockfrostProvider, type UTxO } from "@meshsdk/core";
import { config as dotenv } from "dotenv";
import { readPublicJson } from "k0ngo-off-chain";
import { nodeRegistration, nodeSettlementSources } from "k0ngo-off-chain/node";
import { createFrontendApi, PublicError } from "./api.js";
import { hash, json, notFound } from "./ledger.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(here, "../..");
const dist = join(here, "dist");

class FrontendProvider extends BlockfrostProvider {
  constructor(project: string, private readonly endpoint: string, private readonly projectId?: string) {
    super(project);
  }
  private async request(path: string, init?: RequestInit) {
    const headers: Record<string, string> = {};
    if (this.projectId) headers.project_id = this.projectId;
    if (init?.method === "POST") headers["Content-Type"] = "application/cbor";
    const response = await fetch(this.endpoint + "/" + path, { ...init, headers, redirect: "error",
      signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw JSON.stringify({ status: response.status });
    return response.json();
  }
  override get(path: string) { return this.request(path); }

  override async submitTx(tx: string) {
    const id = await this.request("tx/submit", { method: "POST", body: Buffer.from(tx, "hex") });
    if (!hash(id)) throw new Error("Provider acknowledgement unavailable");
    return id;
  }

  override async fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]> {
    // Mesh 2.0.1 maps all failures on this route to []. A provider outage must
    // propagate to the UI and builders, including when reading an empty wallet.
    const results: UTxO[] = [];
    const refs = new Set<string>();
    for (let page = 1; page <= 20; page++) {
      let rows;
      try { rows = await this.get(`addresses/${address}/utxos${asset ? "/" + asset : ""}?count=100&page=${page}&order=asc`); }
      catch (error) {
        if (page === 1 && !asset && notFound(error)) return [];
        // Some providers omit an empty asset-filtered index. Read the complete
        // address index in that case so a route failure cannot appear as a spend.
        if (page === 1 && asset && notFound(error)) {
          return (await this.fetchAddressUTxOs(address)).filter(u => u.output.amount.some(a => a.unit === asset));
        }
        throw error;
      }
      if (!Array.isArray(rows) || rows.length > 100) throw new Error("Invalid address index response");
      if (!rows.length) return results;
      for (const row of rows) {
        const id = row.tx_hash + "#" + row.output_index;
        if (!hash(row.tx_hash) || row.address !== address || !Number.isInteger(row.output_index) ||
            row.output_index < 0 || !Array.isArray(row.amount) || !row.amount.length || refs.has(id) ||
            new Set(row.amount.map((a: { unit: string }) => a.unit)).size !== row.amount.length ||
            row.amount.some((a: { unit: string; quantity: string }) => typeof a.unit !== "string" ||
              !/^(lovelace|[a-f0-9]{56,120})$/.test(a.unit) || typeof a.quantity !== "string" ||
              !/^[1-9][0-9]*$/.test(a.quantity)) ||
            !row.amount.some((a: { unit: string }) => a.unit === "lovelace")) throw new Error("Invalid address index result");
        refs.add(id);
        if (row.reference_script_hash) {
          const [withScript] = await this.fetchUTxOs(row.tx_hash, row.output_index);
          if (!withScript?.output.scriptRef) throw new Error("Reference script unavailable");
          results.push(withScript);
        } else {
          results.push({ input: { txHash: row.tx_hash, outputIndex: row.output_index },
            output: { address, amount: row.amount, dataHash: row.data_hash ?? undefined,
              plutusData: row.inline_datum ?? undefined } });
        }
      }
    }
    throw new Error("Address index page limit reached");
  }
}

async function publicFile(path: string, max: number) {
  const data = await readFile(path);
  if (data.length > max) throw new Error("Configured public input exceeds the file limit");
  return data;
}

async function optionalPublicFile(path: string, max: number) {
  try { return await publicFile(path, max); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function deploymentFiles(directory: string, env: NodeJS.ProcessEnv) {
  const manifest = env.K0NGO_FRONTEND_RELEASE;
  const pins = env.K0NGO_FRONTEND_PINS;
  if (!!manifest !== !!pins) throw new Error("Configure both release and independent pins");
  const [manifestData, pinData] = await Promise.all([
    manifest ? publicFile(manifest, 65536) : optionalPublicFile(join(directory, "release.json"), 65536),
    pins ? publicFile(pins, 2048) : optionalPublicFile(join(directory, "pins.json"), 2048),
  ]);
  if (!!manifestData !== !!pinData) throw new Error("The published release and independent pins must both be present");
  const release = manifestData && pinData ? {
    manifest: readPublicJson(manifestData, "release"),
    pins: readPublicJson(pinData, "pins"),
  } : undefined;
  const catalog = async () => {
    const data = env.K0NGO_FRONTEND_CATALOG ? await publicFile(env.K0NGO_FRONTEND_CATALOG, 512 * 1024) :
      !manifest && release ? await optionalPublicFile(join(directory, "catalog.json"), 512 * 1024) : undefined;
    return data ? JSON.parse(data.toString("utf8")) : [];
  };
  return { release, catalog };
}

async function loadApi() {
  dotenv({ path: join(root, ".env.local"), quiet: true });
  const key = process.env.DEMETER_API_KEY;
  const project = process.env.K0NGO_PREPROD_PROJECT_ID || process.env.BLOCKFROST_PROJECT_ID;
  let provider;
  if (key) {
    if (!/^[A-Za-z0-9_-]{8,63}$/.test(key)) throw new Error("Invalid Demeter configuration");
    const endpoint = `https://${key}.cardano-preprod.blockfrost-m1.dmtr.host/api/v0`;
    provider = new FrontendProvider(endpoint, endpoint);
  } else if (project) {
    if (!/^preprod[A-Za-z0-9]+$/.test(project)) throw new Error("A preprod Blockfrost project is required");
    provider = new FrontendProvider(project, "https://cardano-preprod.blockfrost.io/api/v0", project);
  }
  const { release, catalog } = await deploymentFiles(join(root, "deployment/preprod"), process.env);
  const node = process.env.K0NGO_FRONTEND_NATIVE, boot = process.env.K0NGO_FRONTEND_BOOT_SLOT;
  return createFrontendApi({
    provider, release, sources: nodeSettlementSources("preprod"),
    registration: node && boot ? nodeRegistration(node, boot) : undefined,
    stateDir: resolve(process.env.K0NGO_FRONTEND_STATE || join(here, ".state")),
    catalog,
  });
}

const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "application/javascript",
  ".css": "text/css; charset=utf-8" };

export function frontendServer(api: ReturnType<typeof createFrontendApi>, port: number) {
  const host = "127.0.0.1:" + port;
  function reply(res: ServerResponse, status: number, data: unknown) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(json(data));
  }
  async function body(req: IncomingMessage) {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of req) {
      size += part.length;
      if (size > 768 * 1024) throw new PublicError("Request exceeds the supported size.");
      parts.push(part);
    }
    try { return JSON.parse(Buffer.concat(parts).toString("utf8")); }
    catch { throw new PublicError("Invalid request JSON."); }
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", csp);
    const actualHost = req.headers.host;
    if ((port && actualHost !== host) || !actualHost || !/^127\.0\.0\.1:[0-9]+$/.test(actualHost)) {
      reply(res, 403, { error: "Open this app through its loopback URL." }); return;
    }
    const url = req.url ?? "";
    if (url.startsWith("/api/")) {
      if ((req.headers.origin && req.headers.origin !== "http://" + actualHost) ||
          (req.method === "POST" && (req.headers.origin !== "http://" + actualHost ||
            req.headers["content-type"] !== "application/json"))) {
        reply(res, 403, { error: "Use the frontend in its original tab." }); return;
      }
      try {
        if (req.method === "GET" && url === "/api/overview") return reply(res, 200, await api.overview());
        if (req.method === "GET" && /^\/api\/status\/[a-f0-9]{64}$/.test(url)) {
          return reply(res, 200, await api.status(url.slice(12)));
        }
        if (req.method === "POST") {
          const input = await body(req);
          if (url === "/api/wallet") return reply(res, 200, await api.wallet(input));
          if (url === "/api/import") return reply(res, 200, await api.importLocator(input));
          if (url === "/api/evidence") return reply(res, 200, await api.evidence(input.source, input.policyId, input.locator));
          if (url === "/api/prepare") return reply(res, 200, await api.prepare(input));
          if (url === "/api/submit") return reply(res, 200, await api.submit(input.token, input.witness, input.wallet));
        }
        reply(res, 404, { error: "Request route is unavailable." });
      } catch (err) {
        // Errors from providers may contain environment data. Send only messages owned by the application.
        reply(res, err instanceof PublicError ? 400 : 503, { error: err instanceof PublicError ? err.message :
          "Current preprod data, release pins or configuration could not be verified. Check the provider and try again." });
      }
      return;
    }
    if (req.method === "GET" && (url === "/" || /^\/assets\/[a-zA-Z0-9._-]+\.(js|css)$/.test(url))) {
      const file = url === "/" ? "/index.html" : url;
      try {
        const bytes = await readFile(dist + file);
        res.writeHead(200, { "Content-Type": types[file.slice(file.lastIndexOf("."))]! }).end(bytes);
      } catch { reply(res, 404, { error: "Run the frontend build before starting the server." }); }
    } else reply(res, 404, { error: "Page unavailable." });
  });
  server.requestTimeout = 30_000;
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.K0NGO_FRONTEND_PORT || 4173);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid K0NGO_FRONTEND_PORT");
  loadApi().then(api => frontendServer(api, port).listen(port, "127.0.0.1", () => {
    console.log("K0NGO frontend · http://127.0.0.1:" + port);
  })).catch(() => {
    console.error("Could not start K0NGO. Check the preprod provider, release and pins configuration.");
    process.exitCode = 1;
  });
}
