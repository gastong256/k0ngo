// Node adapter for the public immutable-node registration command. The browser
// builder takes an operator reader and has no filesystem or process dependency.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { resolvePoolId } from "@meshsdk/core";
import type { RegistrationReader } from "./transactions.js";

export function nodeRegistration(node: string, boot: string): RegistrationReader {
  return async (deployment, pool) => {
    if (!node || !/^(0|[1-9][0-9]*)$/.test(boot)) throw new Error("Configure the covered node and its immutable boot slot");
    const script = process.env.K0NGO_REGISTRATION_CLI || fileURLToPath(new URL("../../evidence/registration.py", import.meta.url));
    const bech32 = resolvePoolId(pool);
    // Registration queries only the covered node. The settlement endpoint may contain a credential.
    const env = { ...process.env };
    for (const name of ["INDEXER_URL", "DEMETER_API_KEY", "K0NGO_PREPROD_PROJECT_ID", "K0NGO_TEST_PREPROD_ENV_FILE",
      "K0NGO_TEST_WALLET", "K0NGO_ATTESTOR_KEY"]) delete env[name];
    const { stdout } = await promisify(execFile)("python3", ["-B", script, node, boot, deployment.coveredReset,
      String(deployment.checkpointSlot), deployment.checkpointHash, String(deployment.systemStartMs), bech32],
    { env, timeout: 12000, maxBuffer: 8192 }).catch(() => { throw new Error("Cannot establish pool registration on the covered lineage"); });
    const obs = JSON.parse(stdout);
    if (obs.registered !== bech32 || obs.coveredReset !== deployment.coveredReset ||
        typeof obs.pointSlot !== "string" || !/^(0|[1-9][0-9]*)$/.test(obs.pointSlot) ||
        !/^[a-f0-9]{64}$/.test(obs.pointHash)) throw new Error("Invalid registration observation");
    return { pointSlot: BigInt(obs.pointSlot), pointHash: obs.pointHash };
  };
}
