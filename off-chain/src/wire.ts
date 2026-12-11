import { mConStr, mConStr0, mConStr1, serializeData, type Data } from "@meshsdk/core";

const maxInt = (1n << 63n) - 1n;

export type Payee = {
  paymentKey: string;
  stake: { kind: "key" | "script"; hash: string } | null;
};

export function hex(value: string, size: number): string {
  if (typeof value !== "string" || value.length !== 2 * size || /[^a-f0-9]/.test(value)) {
    throw new Error(`Expected ${size} bytes of lowercase hex`);
  }
  return value;
}

export function uint(value: bigint, max = maxInt): bigint {
  if (typeof value !== "bigint" || value < 0n || value > max) throw new Error("Integer outside protocol bounds");
  return value;
}

export function epochNumber(epoch: bigint): bigint {
  if (epoch < 3n) throw new Error("Epoch has no purchase window");
  return uint(epoch, 0xffffffffn);
}

export function payeeData(p: Payee): Data {
  const payment = mConStr0([hex(p.paymentKey, 28)]);
  if (p.stake === null) return mConStr0([payment, mConStr1([])]);
  const { kind, hash } = p.stake;
  if (kind !== "key" && kind !== "script") throw new Error("Unsupported stake credential");
  const credential = mConStr(kind === "key" ? 0 : 1, [hex(hash, 28)]);
  return mConStr0([payment, mConStr0([mConStr0([credential])])]);
}

export function taggedBytes(prefix: string, data: Data): Uint8Array<ArrayBuffer> {
  const cbor = serializeData(data);
  const bytes = new Uint8Array(prefix.length + cbor.length / 2);
  bytes.set(new TextEncoder().encode(prefix));
  bytes.set(rawBytes(cbor), prefix.length);
  return bytes;
}

export function rawBytes(raw: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(raw.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}
