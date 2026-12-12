import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { nodeRegistration } from "./underwriting.js";

it("keeps settlement credentials and the private file locator out of the registration process", async () => {
  const dir = mkdtempSync(join(tmpdir(), "k0ngo-registration-"));
  const script = join(dir, "observe.py");
  const hash = "ab".repeat(32);
  try {
    writeFileSync(script, [
      "import json, os, sys",
      "assert not {'INDEXER_URL', 'DEMETER_API_KEY', 'K0NGO_PREPROD_PROJECT_ID', 'K0NGO_TEST_PREPROD_ENV_FILE'} & os.environ.keys()",
      "print(json.dumps(dict(registered=sys.argv[7], coveredReset=sys.argv[3], pointSlot='3', pointHash=sys.argv[5])))",
    ].join("\n"));
    vi.stubEnv("K0NGO_REGISTRATION_CLI", script);
    for (const name of ["INDEXER_URL", "DEMETER_API_KEY", "K0NGO_PREPROD_PROJECT_ID", "K0NGO_TEST_PREPROD_ENV_FILE"]) {
      vi.stubEnv(name, "test-only");
    }
    const result = await nodeRegistration(dir, "0")(
      { coveredReset: hash, systemStartMs: 0n, checkpointSlot: 0n, checkpointHash: hash }, "cd".repeat(28));
    expect(result).toEqual({ pointSlot: 3n, pointHash: hash });
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
