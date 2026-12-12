import { writeFile } from "node:fs/promises";
import { build } from "esbuild";

// Mesh 2 re-exports the server wallets and providers from its core entry. Their
// initialization is unnecessary when no one imports those exports. Resolve ordinary
// package exports so a future real reference will still appear in the output graph.
const unusedSdkImports = {
  name: "mesh-browser-imports",
  setup(builder) {
    builder.onResolve({ filter: /^(@meshsdk\/(wallet|provider)|bip39)$/ }, async args => {
      if (args.pluginData === "resolved") return;
      const result = await builder.resolve(args.path, {
        kind: args.kind, resolveDir: args.resolveDir, pluginData: "resolved",
      });
      return { ...result, sideEffects: false };
    });
  },
};

const result = await build({
  entryPoints: ["dist/index.js"], outfile: "dist/browser.js",
  bundle: true, write: false, minify: true, metafile: true, platform: "browser", format: "esm", target: "es2022",
  alias: { buffer: "buffer/", crypto: "crypto-browserify", events: "events/", stream: "stream-browserify", vm: "vm-browserify" },
  inject: ["scripts/browser-globals.mjs"], define: { global: "globalThis", "process.env.NODE_ENV": '"production"' },
  plugins: [unusedSdkImports],
});
const output = result.metafile.outputs["dist/browser.js"];
const forbidden = /(?:^|\/)(?:@meshsdk\/(?:wallet|provider)|bip39|dotenv)(?:\/|$)|^dist\/(?:node|cli|policy-cli|underwriting|settlement-files)\.js$/;
const unexpected = Object.entries(output.inputs).filter(([path, size]) => size.bytesInOutput > 0 && forbidden.test(path));
if (output.imports.length || unexpected.length) {
  throw new Error("Unexpected browser dependencies: " + [...output.imports.map(i => i.path), ...unexpected.map(([p]) => p)].join(", "));
}
await writeFile("dist/browser.js", result.outputFiles[0].contents);
console.log(`Browser financial API: ${output.bytes} bytes, self-contained, no operator, SDK wallet/provider or BIP39 modules emitted.`);
