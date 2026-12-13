import type { Quote, SeedUtxo } from "k0ngo-off-chain";

export type Action = "fund" | "accept" | "cancel" | "claim" | "expire";
export type PublicPolicy = { seed: SeedUtxo; quote: Omit<Quote, "epoch" | "quoteUntilMs"> & {
  epoch: string; quoteUntilMs: string;
} };
export type Locator = { policy: PublicPolicy; offerTx: string; transactions?: string[] };
export type TxReceipt = { hash: string; fee: string; slot: number; block: string };
export type PolicyView = {
  id: string; address: string; locator: Locator; pool: string; epoch: string;
  provider: string; buyer: string; beneficiary: string; service: string;
  reserve: string; premium: string; providerPremium: string; serviceFee: string;
  opens: number; cutoff: number; quoteUntil: number; claimFrom: number; claimUntil: number;
  status: "Available" | "Purchase closed" | "Active" | "Claim window" | "Expiry available" |
    "Paid" | "Expired" | "Cancelled" | "History unavailable";
  actions: Action[];
  receipts: { label: string; tx: TxReceipt }[];
};
export type Overview = {
  chain: "verified" | "unavailable" | "unconfigured";
  deployment?: { id: string; coveredReset: string; attestor: string; feeAddress: string; settings: string;
    status: "Ready" | "Paused" | "Settings unconfirmed" };
  tip?: { time: number; slot: number; hash: string };
  issues: number;
  policies: PolicyView[];
  funding: boolean;
  terms: { reserve: string; premium: string; providerPremium: string; serviceFee: string };
};

export type WalletInput = { address: string; utxos: string[]; magic: number | null };
export type WalletView = { address: string; lovelace: string; network: "extension" | "utxos" | "unverified" };
export type PrepareInput = { wallet: WalletInput } & (
  { action: "fund"; quote: { pool: string; epoch: string; buyer: string; beneficiary: string; deadline: string } } |
  { action: "accept" | "cancel" | "expire"; policyId: string; locator?: Locator } |
  { action: "claim"; policyId: string; certificate: string; locator?: Locator }
);
export type Preview = {
  token: string; txid: string; body: string; action: Action; fee: string; payer: string;
  policy: { id: string; pool: string; epoch: string; buyer: string; beneficiary: string; provider: string;
    quoteUntil: number; claimFrom: number; claimUntil: number };
  validity: { from: number; until: number }; collateral: string;
  payments: { label: string; address: string; amount: string }[];
};
export type Submission = {
  txid: string; action: Action; status: "submitted" | "uncertain" | "confirmed" | "script-failed" | "expired-unobserved";
  receipt?: TxReceipt;
};
export type EvidenceView = {
  status: "Zero certified" | "Positive certified" | "Invalid";
  text: string; event?: { pool: string; epoch: string; first: string; end: string;
    anchor: string; context: string; digest: string; signature: string };
};
