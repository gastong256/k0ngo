import { visit } from "jsonc-parser";

export const publicFileLimits = Object.freeze({
  release: 65536, pins: 2048, policy: 8192, deployment: 8192, certificate: 8192,
});
export type PublicFileKind = keyof typeof publicFileLimits;
export type JsonSource = string | Uint8Array;

/** Decode a public wire file before passing the resulting object to its semantic validator. */
export function readPublicJson(source: JsonSource, kind: PublicFileKind) {
  if (typeof source !== "string" && !(source instanceof Uint8Array)) throw new Error("Invalid public JSON");
  const limit = publicFileLimits[kind];
  if (!Object.hasOwn(publicFileLimits, kind) || source.length > limit) {
    throw new Error("Public input exceeds the supported file limit");
  }
  if (typeof source === "string" && new TextEncoder().encode(source).length > limit) {
    throw new Error("Public input exceeds the supported file limit");
  }
  try {
    const text = typeof source === "string" ? source : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(source);
    const objects: Set<string>[] = [];
    visit(text, {
      onObjectBegin() { objects.push(new Set()); },
      onObjectProperty(key) {
        const names = objects[objects.length - 1];
        if (names.has(key)) throw new Error();
        names.add(key);
      },
      onObjectEnd() { objects.pop(); },
      onLiteralValue(value, offset, length) {
        // Only small unsigned integer literals occur as JSON numbers in the public file formats.
        if (typeof value === "number" && (!Number.isSafeInteger(value) || value < 0 ||
            String(value) !== text.slice(offset, offset + length))) throw new Error();
      },
      onError() { throw new Error(); },
    }, { disallowComments: true, allowTrailingComma: false });
    const value = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new Error("Invalid public JSON");
  }
}
