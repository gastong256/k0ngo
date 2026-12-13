import type { YaciProvider } from "@meshsdk/core";

// A single faucet services the whole throwaway chain. Wait for each requested
// output and a subsequent indexed block before asking it to spend its change.
export async function fundFromFaucet(provider: YaciProvider, address: string, amounts: number[]) {
  for (const amount of amounts) {
    const before = await provider.fetchAddressUTxOs(address);
    const refs = new Set(before.map(u => u.input.txHash + "#" + u.input.outputIndex));
    const lovelace = String(BigInt(amount) * 1_000_000n);
    // A transport failure can follow a successful delivery. Reconcile the
    // unique new output. Never send the same request twice on that assumption.
    try { await provider.addressTopup(address, String(amount)); } catch { /* inspect the index below */ }
    const deadline = Date.now() + 45_000;
    let seenAt: number | undefined;
    for (;;) {
      const rows = await provider.fetchAddressUTxOs(address);
      const matching = rows.filter(u => !refs.has(u.input.txHash + "#" + u.input.outputIndex) &&
        u.output.address === address && u.output.amount.length === 1 &&
        u.output.amount[0].unit === "lovelace" && u.output.amount[0].quantity === lovelace);
      if (matching.length > 1) throw new Error("Ambiguous disposable faucet funding");
      if (matching.length === 1) {
        const tip = await provider.get("blocks/latest");
        if (Number.isSafeInteger(tip.height)) {
          if (seenAt !== undefined && tip.height > seenAt) break;
          seenAt ??= tip.height;
        }
      }
      if (Date.now() >= deadline) throw new Error("Disposable faucet output or subsequent block unavailable");
      await new Promise(resolve => setTimeout(resolve, 600));
    }
  }
}
