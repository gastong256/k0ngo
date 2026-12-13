import type { WalletInput } from "../model.js";

type Extension = { cip: number };
export type WalletApi = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUtxos(): Promise<string[] | null>;
  getExtensions?(): Promise<Extension[]>;
  cip142?: { getNetworkMagic(): Promise<number> };
  signTx(tx: string, partialSign: boolean): Promise<string>;
};
type WalletExtension = {
  name: string;
  supportedExtensions?: Extension[];
  enable(options?: { extensions: Extension[] }): Promise<WalletApi>;
  isEnabled?(): Promise<boolean>;
};

export function wallets(): [string, WalletExtension][] {
  const injected = (window as unknown as { cardano?: Record<string, WalletExtension> }).cardano;
  return Object.entries(injected ?? {}).filter(([, wallet]) => typeof wallet?.enable === "function");
}

export async function connect(extension: WalletExtension) {
  const supported = extension.supportedExtensions?.some(ext => ext.cip === 142);
  const api = await extension.enable(supported ? { extensions: [{ cip: 142 }] } : undefined);
  if (typeof api.getNetworkId !== "function" || typeof api.getChangeAddress !== "function" ||
      typeof api.getUtxos !== "function" || typeof api.signTx !== "function") {
    throw new Error("This wallet does not provide the required CIP-30 methods.");
  }
  return api;
}

export async function identity(api: WalletApi) {
  if (await api.getNetworkId() !== 0) throw new Error("Switch the wallet to Cardano preprod and reconnect.");
  const extensions = await api.getExtensions?.();
  if (extensions?.some(ext => ext.cip === 142) && !api.cip142) {
    throw new Error("The wallet did not provide its advertised network extension.");
  }
  const magic = api.cip142 ? await api.cip142.getNetworkMagic() : null;
  if (magic !== null && magic !== 1) throw new Error("Wrong testnet. Switch the wallet to preprod and reconnect.");
  return { address: (await api.getChangeAddress()).toLowerCase(), magic };
}

export async function snapshot(api: WalletApi): Promise<WalletInput> {
  const before = await identity(api);
  const utxos = await api.getUtxos();
  const after = await identity(api);
  if (before.address !== after.address || before.magic !== after.magic) {
    throw new Error("Wallet account or network changed. Reconnect before continuing.");
  }
  return { ...after, utxos: utxos ?? [] };
}

export function walletIssue(error: unknown, signing = false) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (code === -4) return "Wallet account changed. Reconnect to continue.";
  if (code === -3) return "Wallet access was declined or disconnected.";
  if (signing && code === 2) return "Signing declined in the wallet. Nothing was sent.";
  if (signing && code === 1) return "The wallet could not sign this transaction. Nothing was sent.";
  return error instanceof Error ? error.message : "Wallet request failed. Check the extension and try again.";
}
