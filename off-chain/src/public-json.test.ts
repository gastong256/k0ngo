import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseCertificate, parseCertificateV2 } from "./policy-files.js";
import { eventMessage } from "./protocol.js";
import { eventMessageV2 } from "./protocol-v2.js";
import { publicFileLimits, readPublicJson, type PublicFileKind } from "./public-json.js";

it("checks decoded property names within each object and preserves literal strings", () => {
  for (const raw of ['{"version":2,"version":2}', '{"result":1,"result":0}',
    '{"nested":[{"version":2,"\\u0076ersion":2}]}', '{"__proto__":1,"__proto__":0}']) {
    expect(() => readPublicJson(raw, "certificate")).toThrow("Invalid public JSON");
  }
  const distinct = { rows: [{ version: 1 }, { version: 2 }], literal: '"version":2,"version":2' };
  expect(readPublicJson(JSON.stringify(distinct), "policy")).toEqual(distinct);
  const names = readPublicJson('{"__proto__":{"x":1},"constructor":"text"}', "policy");
  expect(Object.hasOwn(names, "__proto__")).toBe(true);
  expect(Object.getPrototypeOf(names)).toBe(Object.prototype);
});

it("requires strict UTF-8 JSON and canonical safe integer tokens within each file's byte limit", () => {
  for (const raw of ['null', '[]', '{"x":1,}', '{"x":/*comment*/1}', '{"x":1}{}', '{"v":2.0}', '{"v":2e0}',
    '{"v":-0}', '{"v":9007199254740992}', '{"s":"\u0001"}', new Uint8Array([123, 34, 0xff, 34, 58, 48, 125])]) {
    expect(() => readPublicJson(raw, "certificate")).toThrow("Invalid public JSON");
  }
  expect(readPublicJson('{"applyDelay":9007199254740991}', "release").applyDelay).toBe(Number.MAX_SAFE_INTEGER);
  for (const [kind, limit] of Object.entries(publicFileLimits)) {
    const raw = '{"s":"' + "é".repeat((limit - 8) / 2) + '"}';
    expect(new TextEncoder().encode(raw)).toHaveLength(limit);
    expect(() => readPublicJson(raw, kind as PublicFileKind)).not.toThrow();
    expect(() => readPublicJson(raw + " ", kind as PublicFileKind)).toThrow("limit");
    expect(() => readPublicJson(Buffer.from(raw + " "), kind as PublicFileKind)).toThrow("limit");
  }
});

it("preserves the signed v1 and v2 golden bytes through the public text reader", () => {
  const v1 = JSON.parse(readFileSync(new URL("../../protocol/v1/vectors.json", import.meta.url), "utf8"));
  const v2 = JSON.parse(readFileSync(new URL("../../protocol/v2/vectors.json", import.meta.url), "utf8"));
  for (const item of [...v1.cases, ...v2.profiles.flatMap((p: typeof v1) => p.cases)]) {
    const wire = readPublicJson(JSON.stringify({ event: item.event, signature: item.signature }), "certificate");
    const msg = item.event.version === 1 ? eventMessage(parseCertificate(wire).event) : eventMessageV2(parseCertificateV2(wire).event);
    expect(Buffer.from(msg).toString("hex")).toBe(item.messageHex);
  }
});

it("rejects duplicate release, pins, policy and certificate files in the policy CLI before a provider read", () => {
  const dir = mkdtempSync(join(tmpdir(), "k0ngo-wire-"));
  const valid = {
    release: '{"settlement":{"name":"yaci"},"deployment":{"version":2}}',
    pins: '{"profile":1}', policy: '{"seed":{}}', certificate: '{"event":{}}',
  };
  try {
    for (const kind of Object.keys(valid) as (keyof typeof valid)[]) {
      const args = ["--import", "tsx", "src/policy-cli.ts", "claim", "--network", "yaci", "--payer", "unused"];
      for (const [name, json] of Object.entries(valid)) {
        const path = join(dir, name + ".json");
        writeFileSync(path, name === kind ? '{"field":0,"field":1}' : json);
        args.push("--" + name, path);
      }
      const cli = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, INDEXER_URL: "", YACI_ADMIN_URL: "" } });
      expect(cli.status).toBe(1);
      expect(cli.stderr.trim()).toBe("Invalid public JSON");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);
