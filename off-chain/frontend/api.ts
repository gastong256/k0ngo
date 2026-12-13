import { randomUUID } from "node:crypto";
import { deserializeDatum, timeAt, toUtxo, TxBuilder } from "@meshsdk/core";
import {
  addressToBech32, deserializeAddress, deserializeTxUnspentOutput, fromBuilderToPlutusData,
} from "@meshsdk/core-cst";
import {
  addressOf, checkConfirmedOutputs, checkManifestV2, eventMessageV2, findSettingsUtxo, hasBundledBlueprint,
  observeSettlementV2, parseCertificateV2, payeeOf, pilotQuote, policyWindowsV2, PolicyTransactions,
  qualifiesZeroV2, readPublicJson, readSettlementV2, receiptDataV2, receiptLovelace, riskSettingsData, settingsRefFor, stateTokenName, type DeploymentV2, type PaymentKind,
  type ManifestV2, type Policy, type Prepared, type RegistrationReader, type ReleasePinsV2, type SettlementProvider,
  type SettlementSourcesV2,
} from "k0ngo-off-chain";
import {
  canonicalReceipt, getOptional, hash, inlineMatches, inspectPolicy, json, openLocator, ref,
} from "./ledger.js";
import { transactionStore, type Attempt } from "./state.js";
import type {
  Action, EvidenceView, Locator, Overview, PrepareInput, Preview, Submission, WalletInput, WalletView,
} from "./model.js";

export class PublicError extends Error {}
function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw new PublicError(message);
}
const domain = { name: "preprod" } as const;
const terms = { reserve: String(pilotQuote.reserve), premium: String(pilotQuote.premium),
  providerPremium: String(pilotQuote.premium - pilotQuote.serviceFee), serviceFee: String(pilotQuote.serviceFee) };

export type FrontendOptions = {
  provider?: SettlementProvider;
  release?: { manifest: ManifestV2; pins: ReleasePinsV2 };
  sources: SettlementSourcesV2;
  registration?: RegistrationReader;
  catalog(): Promise<Locator[]>;
  stateDir: string;
  now?: () => number;
};

function bytes(hex: string) {
  return Uint8Array.from(hex.match(/../g)!, b => parseInt(b, 16));
}

export async function inspectEvidence(source: string, deployment: DeploymentV2, policy: Policy): Promise<EvidenceView> {
  try {
    const { event, signature } = parseCertificateV2(readPublicJson(source, "certificate"));
    const t = policy.terms;
    const matching = event.deploymentId === t.deploymentId && event.profile === deployment.profile &&
      event.coveredReset === deployment.coveredReset && event.settlementGenesis === deployment.settlementGenesis &&
      event.pool === t.pool && event.epoch === t.epoch && event.attestorKey === deployment.attestorKey &&
      event.attestorKey === t.attestorKey;
    const key = await crypto.subtle.importKey("raw", bytes(deployment.attestorKey), "Ed25519", false, ["verify"]);
    const valid = matching && await crypto.subtle.verify("Ed25519", key, bytes(signature), eventMessageV2(event));
    if (!valid) return { status: "Invalid", text: "The signature or event fields do not match this policy and attestor." };
    if (event.result === 0 && !await qualifiesZeroV2(deployment, t, event, signature)) {
      return { status: "Invalid", text: "The certificate does not authorize this policy." };
    }
    return { status: event.result === 0 ? "Zero certified" : "Positive certified",
      text: event.result === 0 ? "The trusted attestor signed a zero-eligibility result for the complete covered epoch." :
        "The trusted attestor signed a positive result. The reserve can return to the provider after the claim window.",
      event: { pool: event.pool, epoch: String(event.epoch), first: String(event.firstSlot),
        end: String(event.endExclusive), anchor: event.anchorHash, context: event.contextDigest,
        digest: event.evidenceDigest, signature } };
  } catch {
    return { status: "Invalid", text: "Invalid public certificate JSON. Use the certificate file produced by the K0NGO attestor." };
  }
}

function walletIdentity(input: WalletInput) {
  try {
    if (input.magic !== null && input.magic !== 1) throw new Error();
    if (typeof input.address !== "string" || !/^(?:[a-f0-9]{2}){29,57}$/.test(input.address)) throw new Error();
    const address = addressToBech32(deserializeAddress(input.address));
    const payee = payeeOf(address);
    if (!Array.isArray(input.utxos) || input.utxos.length > 250) throw new Error();
    const owned = new Set<string>();
    for (const encoded of input.utxos) {
      if (typeof encoded !== "string" || !/^(?:[a-f0-9]{2}){1,16384}$/.test(encoded)) throw new Error();
      const utxo = deserializeTxUnspentOutput(encoded);
      if (addressToBech32(utxo.output().address()) === address) {
        owned.add(ref({ txHash: utxo.input().transactionId(), outputIndex: Number(utxo.input().index()) }));
      }
    }
    return { address, payee, owned };
  } catch { throw new PublicError("Wallet sent unsupported preprod address or input data."); }
}

async function verifiedWallet(provider: SettlementProvider, input: WalletInput) {
  const wallet = walletIdentity(input);
  const found = await provider.fetchAddressUTxOs(wallet.address);
  requireValue(found.every(u => u.output.address === wallet.address) &&
    new Set(found.map(u => ref(u.input))).size === found.length, "Preprod wallet outputs could not be verified.");
  const live = found.map(toUtxo).filter(u => wallet.owned.has(ref(u)));
  const view: WalletView = { address: wallet.address, lovelace: String(live.reduce((sum, u) => sum + u.value.lovelace, 0n)),
    network: input.magic === 1 ? "extension" : live.length ? "utxos" : "unverified" };
  return { ...wallet, live, view };
}

function explainBuild(error: unknown) {
  if (error instanceof PublicError) return error;
  const message = error instanceof Error ? error.message : "";
  if (/insufficient|balance|collateral|selected funding|no .*input|funding input/i.test(message)) {
    return new PublicError("Insufficient spendable ADA or separate ADA-only collateral at the wallet change address.");
  }
  if (/Live policy state|Unique funded state|seed has been spent|BadInputsUTxO/i.test(message)) {
    return new PublicError("The offer or policy changed on chain. Refresh before trying again.");
  }
  if (/window|quote deadline/i.test(message)) return new PublicError("The required transaction window is closed or the quote deadline is invalid.");
  if (/Settings/i.test(message)) return new PublicError("Current Settings do not permit new offers or purchases.");
  if (/registration/i.test(message)) return new PublicError("Could not verify this pool's current registration on the covered chain.");
  if (/certificate/i.test(message)) return new PublicError("The certificate does not authorize this claim.");
  return new PublicError("The transaction could not be prepared. Check the inputs and provider availability, then refresh.", { cause: error });
}

export function createFrontendApi(options: FrontendOptions) {
  const { provider, release, sources, registration } = options;
  const wall = options.now ?? Date.now;
  const store = transactionStore(options.stateDir);
  function configured() {
    requireValue(provider, "Configure a preprod provider on the server.");
    return provider;
  }
  async function context() {
    const p = configured();
    requireValue(release, "A verified preprod release has not been configured.");
    requireValue(release.pins.profile === 2 && release.manifest.settlement.name === "preprod",
      "The selected release must target preprod.");
    requireValue(hasBundledBlueprint(), "Build the central contract blueprint before enabling transactions.");
    const deployment = await checkManifestV2(release.manifest, release.pins);
    const client = await PolicyTransactions.forV2(p, release.manifest, release.pins, sources, registration);
    return { provider: p, client, deployment };
  }
  type Context = Awaited<ReturnType<typeof context>>;

  async function settings(ctx: Context): Promise<NonNullable<Overview["deployment"]>> {
    const { deployment: d } = ctx;
    const settingsRef = settingsRefFor(release!.manifest.settings, 0);
    let status: NonNullable<Overview["deployment"]>["status"] = "Settings unconfirmed";
    try {
      const utxo = await findSettingsUtxo(ctx.provider, settingsRef);
      const output = utxo?.output;
      if (utxo && output?.address === settingsRef.address && output.amount.length === 2 &&
          output.amount.some(a => a.unit === settingsRef.policyId + settingsRef.tokenName && a.quantity === "1") &&
          !output.scriptRef && !output.scriptHash && output.plutusData && await canonicalReceipt(ctx.provider, utxo.input.txHash)) {
        const datum = deserializeDatum(output.plutusData);
        if (Number(datum.constructor) === 0 && datum.fields?.length === 3) {
          const currentCbor = fromBuilderToPlutusData({ type: "JSON", content: datum.fields[0] }).toCbor().toString();
          for (const paused of [true, false]) {
            const control = riskSettingsData(paused, release!.pins.deploymentId, d.attestorKey);
            if (inlineMatches(currentCbor, control)) status = paused ? "Paused" : "Ready";
          }
        }
      }
    } catch { /* Existing reserves can resolve independently of Settings. */ }
    return { status, id: release!.pins.deploymentId, coveredReset: d.coveredReset, attestor: d.attestorKey,
      settings: settingsRef.address, feeAddress: addressOf(d.feeAddress) };
  }

  async function locators(ctx: Context) {
    const initial = await options.catalog();
    requireValue(Array.isArray(initial) && initial.length <= 100, "The policy catalog exceeds its supported size.");
    const attempts = (await store.all()).filter(a => a.deployment === release!.pins.deploymentId);
    const all = new Map<string, { policy: Policy; locator: Locator }>();
    let issues = 0;
    for (const item of [...initial, ...attempts.map(a => a.locator)]) {
      try {
        const policy = openLocator(ctx.client, item);
        const previous = all.get(policy.terms.policyId);
        if (previous && (previous.locator.offerTx !== item.offerTx ||
            json(previous.policy) !== json(policy))) { issues++; continue; }
        const transactions = [...new Set([...(previous?.locator.transactions ?? []), ...(item.transactions ?? [])])].slice(-8);
        all.set(policy.terms.policyId, { locator: { ...item, transactions }, policy });
      } catch { issues++; }
    }
    return { all, issues };
  }

  async function overview(): Promise<Overview> {
    const base: Overview = { chain: provider ? "unavailable" : "unconfigured", issues: 0,
      policies: [], funding: false, terms };
    if (!provider) return base;
    const clock = await observeSettlementV2(provider, domain, sources);
    base.chain = "verified";
    base.tip = { time: Number(clock.ms), slot: clock.slot, hash: clock.hash };
    if (!release) return base;
    const ctx = await context();
    base.deployment = await settings(ctx);
    base.funding = base.deployment.status === "Ready" && !!registration;
    const { all, issues } = await locators(ctx);
    base.issues = issues;
    for (const { policy, locator } of all.values()) {
      try {
        const result = await inspectPolicy(provider, ctx.deployment, policy, locator, clock.ms, base.deployment.status === "Ready");
        if (result.receipts.length) base.policies.push(result);
        if (result.status === "History unavailable") base.issues++;
      } catch { base.issues++; }
    }
    return base;
  }

  function checkMargin(end: number | undefined) {
    requireValue(end !== undefined && Number(timeAt("preprod", end)) - wall() >= 20_000,
      "The preprod tip left too little time to sign. Refresh when a newer block is indexed.");
  }

  type Draft = { built: Prepared; payer: string; funding: string[]; locator: Locator; action: Action; expires: number };
  const drafts = new Map<string, Draft>();
  let submissionInProgress = false;

  async function prepare(request: PrepareInput): Promise<Preview> {
    const ctx = await context();
    const { provider, client, deployment } = ctx;
    const actionNeedsSettings = request.action === "fund" || request.action === "accept";
    const ready = actionNeedsSettings && (await settings(ctx)).status === "Ready";
    const wallet = await verifiedWallet(provider, request.wallet);
    requireValue(wallet.view.network !== "unverified", "A wallet funding input could not be corroborated on preprod.");
    const payer = wallet.address;
    const { action } = request;
    const clock = await readSettlementV2(provider, domain, deployment, sources);
    requireValue(Math.abs(wall() - Number(clock.ms)) <= 300_000, "A recent canonical preprod tip is unavailable.");
    const balance = BigInt(wallet.view.lovelace);
    let policy: Policy, locator: Locator | undefined;
    if (action === "fund") {
      requireValue(ready, "Confirmed, unpaused Settings are required to fund an offer.");
      requireValue(registration, "The operator must configure the covered node to verify pool registration.");
      requireValue(balance > pilotQuote.reserve, "Insufficient spendable ADA for the 20 ADA reserve and network fee.");
      const { pool, epoch, buyer, beneficiary, deadline } = request.quote;
      requireValue(typeof pool === "string" && /^[a-f0-9]{56}$/.test(pool) &&
        typeof epoch === "string" && /^(0|[1-9][0-9]{0,9})$/.test(epoch),
      "Enter a pool ID as 56 lowercase hex characters and a valid epoch.");
      let recipient, purchaser;
      try { recipient = payeeOf(beneficiary.trim()); purchaser = payeeOf(buyer.trim()); }
      catch { throw new PublicError("Buyer and beneficiary must be preprod base or enterprise payment addresses."); }
      const coveredEpoch = BigInt(epoch);
      const window = policyWindowsV2(deployment, coveredEpoch);
      const quoteUntil = deadline ? Date.parse(deadline) : Number(window.cutoff);
      if (deadline) requireValue(Number.isSafeInteger(quoteUntil) &&
        new Date(quoteUntil).toISOString().replace(".000Z", "Z") === deadline,
      "Enter the quote deadline as YYYY-MM-DDTHH:MM:SSZ.");
      requireValue(Number.isSafeInteger(quoteUntil) && quoteUntil % 1000 === 0 && BigInt(quoteUntil) <= window.cutoff &&
        BigInt(quoteUntil) > window.opens && BigInt(quoteUntil) > clock.ms,
      "Use a UTC deadline within the open purchase window, or leave it blank for the cutoff.");
      const plain = wallet.live.filter(u => !u.datum && !u.script && Object.keys(u.value).length === 1)
        .sort((a, b) => a.value.lovelace === b.value.lovelace ? ref(a).localeCompare(ref(b)) :
          a.value.lovelace > b.value.lovelace ? -1 : 1);
      requireValue(plain.length >= 2, "Funding needs a seed and separate ADA-only collateral at the wallet change address.");
      const { txHash, outputIndex } = plain[0]!;
      policy = client.makePolicy({ txHash, outputIndex }, { provider: wallet.payee, buyer: purchaser, beneficiary: recipient,
        pool, epoch: coveredEpoch, quoteUntilMs: BigInt(quoteUntil), attestorKey: deployment.attestorKey });
    } else {
      const seen = request.locator ? { locator: request.locator, policy: openLocator(client, request.locator) } :
        (await locators(ctx)).all.get(request.policyId);
      requireValue(seen?.policy.terms.policyId === request.policyId, "Select a policy from the verified catalog.");
      ({ locator, policy } = seen);
      const view = await inspectPolicy(provider, deployment, policy, locator, clock.ms, ready);
      requireValue(view.actions.includes(action), "This action is unavailable. The offer, policy window or Settings may have changed. Refresh the policy.");
      if (action === "accept") requireValue(payer === view.buyer, "Use the buyer's exact change address to accept.");
      if (action === "cancel") requireValue(payer === view.provider, "Use the provider's exact change address to cancel.");
      requireValue(balance > (action === "accept" ? pilotQuote.premium : 0n),
        "Insufficient spendable ADA for the required payment and network fee.");
    }

    const built = await (async () => {
      switch (request.action) {
        case "fund": return client.buildOffer(payer, policy);
        case "accept": return client.buildAccept(payer, policy);
        case "cancel": return client.buildCancel(payer, policy);
        case "expire": return client.buildExpiry(payer, policy);
        case "claim": {
          const evidence = await inspectEvidence(request.certificate, deployment, policy);
          requireValue(evidence.status === "Zero certified", evidence.text);
          return client.buildClaim(payer, policy, parseCertificateV2(readPublicJson(request.certificate, "certificate")));
        }
      }
    })().catch(e => { throw explainBuild(e); });
    const { body } = built;
    const from = body.validity?.invalidBefore, until = body.validity?.invalidHereafter;
    if (from === undefined || until === undefined) throw new PublicError("Transaction has no finite validity window.");
    checkMargin(until);
    const funding = [...built.inputs, ...(built.collateral?.inputs ?? [])].filter(u => u.address === payer).map(ref);
    requireValue(funding.length > 0 && funding.every(r => wallet.owned.has(r)),
      "The builder chose an input outside the wallet's current preprod snapshot.");
    const entry = locator ? { ...locator, transactions: [...(locator.transactions ?? []), body.txHash].slice(-8) } :
      { offerTx: body.txHash, policy: JSON.parse(json({ seed: policy.seed, quote: {
        provider: policy.terms.provider, buyer: policy.terms.buyer, beneficiary: policy.terms.beneficiary,
        pool: policy.terms.pool, epoch: policy.terms.epoch, quoteUntilMs: policy.terms.quoteUntilMs,
        attestorKey: policy.terms.attestorKey,
      } })) };
    const token = randomUUID();
    for (const [id, draft] of drafts) if (draft.expires < wall()) drafts.delete(id);
    requireValue(drafts.size < 100, "Too many outstanding previews. Wait for a preview to expire.");
    drafts.set(token, { built, locator: entry, payer, action, funding, expires: Number(timeAt("preprod", until)) });
    const changes = new Set(built.change.map(u => u.outputIndex));
    const recipients: { kind: PaymentKind; label: string; address: string }[] = action === "accept" ? [
      { kind: "ProviderPremium", label: "Provider premium", address: addressOf(policy.terms.provider) },
      { kind: "ServiceFee", label: "Service fee", address: addressOf(deployment.feeAddress) },
    ] : action === "claim" ? [{ kind: "Payout", label: "Beneficiary payout", address: addressOf(policy.terms.beneficiary) }] :
      action === "fund" ? [] : [{ kind: "ReserveReturn", label: "Provider reserve return", address: addressOf(policy.terms.provider) }];
    function outputLabel(u: typeof body.outputs[number]) {
      if (changes.has(u.outputIndex)) return "Wallet change";
      const datum = u.datum?.type === "inline" ? u.datum.data.content : undefined;
      for (const { kind, label, address } of recipients) {
        const topUp = u.value.lovelace - receiptLovelace(kind, 0n);
        if (u.address === address && topUp >= 0n && inlineMatches(datum, receiptDataV2(policy.terms.policyId, kind, topUp))) {
          return label;
        }
      }
      if (Object.hasOwn(u.value, policy.terms.policyId + stateTokenName)) return "Locked reserve";
      return "Transaction output";
    }
    const { claimFrom, claimUntil } = policyWindowsV2(deployment, policy.terms.epoch);
    return { token, txid: body.txHash, body: body.tx, action, fee: String(body.fee), payer,
      policy: { id: policy.terms.policyId, pool: policy.terms.pool, epoch: String(policy.terms.epoch),
        buyer: addressOf(policy.terms.buyer), beneficiary: addressOf(policy.terms.beneficiary),
        provider: addressOf(policy.terms.provider), quoteUntil: Number(policy.terms.quoteUntilMs),
        claimFrom: Number(claimFrom), claimUntil: Number(claimUntil) },
      validity: { from: Number(timeAt("preprod", from)), until: Number(timeAt("preprod", until)) },
      collateral: String(built.collateral?.total ?? 0n),
      payments: body.outputs.map(u => ({
        label: outputLabel(u),
        address: u.address, amount: String(u.value.lovelace),
      })) };
  }

  async function submit(token: string, witness: string, input: WalletInput): Promise<Submission> {
    const draft = drafts.get(token);
    requireValue(draft, "This transaction preview expired. Prepare it again.");
    const txid = draft.built.body.txHash;
    requireValue(!submissionInProgress, "A transaction submission is already in progress.");
    requireValue(typeof witness === "string" && /^(?:[a-f0-9]{2}){1,32768}$/.test(witness), "The wallet returned an invalid witness.");
    submissionInProgress = true;
    try {
      const { provider, deployment } = await context();
      const wallet = await verifiedWallet(provider, input);
      requireValue(wallet.view.network !== "unverified" && wallet.address === draft.payer &&
        draft.funding.every(r => wallet.live.some(u => ref(u) === r)), "The wallet or its preprod inputs changed. Refresh and prepare again.");
      checkMargin(draft.built.body.validity?.invalidHereafter);
      const old = await store.get(txid);
      if (old) return status(txid);
      // Refuse a new body while a prior submission over this payer's still-live inputs is unresolved.
      const pending = (await store.all()).filter(a => a.payer === draft.payer && a.deployment === release!.pins.deploymentId);
      const builder = new TxBuilder({ provider, network: "preprod" });
      for (const item of pending) {
        const previous = await builder.fromCbor(item.body, { blind: true });
        if ((previous.validity?.invalidHereafter ?? 0) > builder.slotAt(BigInt(wall())) &&
            !await getOptional(provider, "txs/" + item.txid)) {
          throw new PublicError("An earlier send is pending. Check its transaction ID before sending another payment.");
        }
      }
      let signed: string;
      try {
        signed = await draft.built.sign({ getNetworkId: async () => 0, getChangeAddress: async () => wallet.address,
          signTxWitnesses: async body => {
            requireValue(body === draft.built.body.tx, "Wallet witness belongs to a different transaction.");
            return witness;
          } });
      } catch { throw new PublicError("The witness, wallet inputs or transaction window could not be verified. Nothing was sent."); }
      const references = [...draft.built.inputs, ...(draft.built.collateral?.inputs ?? []), ...draft.built.referenceInputs];
      for (const [address, members] of Object.entries(Object.groupBy(references, u => u.address))) {
        const live = await provider.fetchAddressUTxOs(address);
        requireValue(members?.every(u => live.some(v => v.output.address === address && ref(u) === ref(v.input))),
          "A funding, policy or Settings output changed. Nothing was sent. Refresh and prepare again.");
      }
      const range = { first: draft.built.body.validity!.invalidBefore!, end: draft.built.body.validity!.invalidHereafter! };
      try { await readSettlementV2(provider, domain, deployment, sources, range); }
      catch { throw new PublicError("The preprod validity window or provider could not be rechecked. Nothing was sent."); }
      checkMargin(range.end);
      const attempt: Attempt = { txid, deployment: release!.pins.deploymentId, action: draft.action,
        payer: draft.payer, locator: draft.locator, body: draft.built.body.tx, acknowledged: false };
      await store.save(attempt);
      drafts.delete(token);
      try {
        if (await provider.submitTx(signed) !== txid) return { txid, action: draft.action, status: "uncertain" };
        await store.save({ ...attempt, acknowledged: true });
        return { txid, action: draft.action, status: "submitted" };
      } catch {
        return { txid, action: draft.action, status: "uncertain" };
      }
    } catch (error) {
      if (error instanceof PublicError) throw error;
      throw new PublicError("Preprod inputs or the local transaction record could not be checked. This request sent no transaction.");
    } finally {
      submissionInProgress = false;
    }
  }

  async function status(txid: string): Promise<Submission> {
    const item = await store.get(txid);
    requireValue(item && item.deployment === release?.pins.deploymentId, "No local submission record for this transaction ID.");
    const ctx = await context();
    const p = ctx.provider;
    const indexed = await getOptional(p, "txs/" + txid);
    const body = await new TxBuilder({ provider: p, network: "preprod" }).fromCbor(item.body, { blind: true });
    requireValue(body.txHash === txid, "Stored transaction body differs from its ID.");
    if (!indexed) {
      const point = await readSettlementV2(p, domain, ctx.deployment, sources);
      return { txid, action: item.action, status: point.slot >= (body.validity?.invalidHereafter ?? Infinity) ?
        "expired-unobserved" : item.acknowledged ? "submitted" : "uncertain" };
    }
    if (indexed.valid_contract === false) {
      const receipt = await canonicalReceipt(p, txid, false);
      requireValue(receipt, "Script failure could not be corroborated on preprod.");
      return { txid, action: item.action, status: "script-failed", receipt };
    }
    const { info } = await checkConfirmedOutputs(p, body, indexed);
    await readSettlementV2(p, domain, ctx.deployment, sources);
    return { txid, action: item.action, status: "confirmed",
      receipt: { hash: info.hash, slot: Number(info.slot), block: info.block, fee: info.fees } };
  }

  async function importLocator(loc: Locator) {
    const ctx = await context();
    const policy = openLocator(ctx.client, loc);
    const clock = await readSettlementV2(ctx.provider, domain, ctx.deployment, sources);
    const view = await inspectPolicy(ctx.provider, ctx.deployment, policy, loc, clock.ms, (await settings(ctx)).status === "Ready");
    requireValue(view.receipts.length > 0, "The locator's funded offer could not be confirmed on preprod.");
    return view;
  }

  return {
    overview, prepare, submit, status, importLocator,
    async wallet(input: WalletInput) {
      const p = configured();
      await observeSettlementV2(p, domain, sources);
      return (await verifiedWallet(p, input)).view;
    },
    async evidence(source: string, policyId: string, imported?: Locator) {
      const ctx = await context();
      const picked = imported ? openLocator(ctx.client, imported) : (await locators(ctx)).all.get(policyId)?.policy;
      requireValue(picked?.terms.policyId === policyId, "Select a policy before inspecting its evidence.");
      return inspectEvidence(source, ctx.deployment, picked);
    },
  };
}
