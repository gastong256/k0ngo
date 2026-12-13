import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Action, EvidenceView, Locator, Overview, PolicyView, PrepareInput, Preview, Submission, WalletView } from "../model.js";
import { connect, identity, snapshot, walletIssue, wallets, type WalletApi } from "./wallet.js";
import "./theme.css";

const captions: Record<Action, string> = {
  fund: "Fund offer", accept: "Accept offer", cancel: "Cancel offer", claim: "Claim payout", expire: "Return reserve",
};
const labels = { reserve: "Fully reserved payout", premium: "Irrevocable premium", providerPremium: "Provider premium", serviceFee: "Service fee" };
const storageKey = "k0ngo-preprod-submission";

function ada(value: string) {
  const n = BigInt(value);
  const integer = new Intl.NumberFormat("en-US").format(n / 1_000_000n);
  const fraction = String(n % 1_000_000n).padStart(6, "0").replace(/0+$/, "");
  return integer + (fraction ? "." + fraction : "") + " ADA";
}
const utc = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace(".000Z", " UTC");

class RequestFailure extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request<T>(path: string, payload?: unknown): Promise<T> {
  const result = await fetch("/api/" + path, payload === undefined ? { signal: AbortSignal.timeout(45_000) } :
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      signal: AbortSignal.timeout(45_000) });
  const data = await result.json();
  if (!result.ok) throw new RequestFailure(data.error || "The server could not complete this request.", result.status);
  return data;
}
function remember(value: Submission) {
  try { localStorage.setItem(storageKey, JSON.stringify(value)); } catch { /* Storage is optional. */ }
}
function restore(): Submission | undefined {
  try {
    const item = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (item && /^[a-f0-9]{64}$/.test(item.txid) && Object.hasOwn(captions, item.action)) {
      return { ...item, status: "uncertain" };
    }
  } catch { /* A fresh view can recover by transaction ID. */ }
}

function publicCertificate(source: string) {
  try {
    const parsed = JSON.parse(source);
    return !!parsed?.event && typeof parsed.event === "object" && !Array.isArray(parsed.event) &&
      Object.keys(parsed).length === 2 && typeof parsed.signature === "string" && /^[a-f0-9]{128}$/.test(parsed.signature);
  } catch { return false; }
}

function Code({ children }: { children: ReactNode }) { return <code>{children}</code>; }
function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <div className={error ? "notice error" : "notice"} role={error ? "alert" : "status"}>{children}</div>;
}
function Dot({ children, bright = false }: { children: ReactNode; bright?: boolean }) {
  return <span className={"tag" + (bright ? " live" : "")}><i aria-hidden="true" />{children}</span>;
}

function PolicyDetail({ policy, wallet, busy, run }: {
  policy: PolicyView; wallet?: WalletView; busy: boolean;
  run(data: Omit<Extract<PrepareInput, { policyId: string }>, "wallet"> & { certificate?: string }): Promise<void>;
}) {
  const [certificate, setCertificate] = useState("");
  const [evidence, setEvidence] = useState<EvidenceView>();
  const [inspection, setInspection] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [copied, setCopied] = useState(false);
  const actions = policy.actions.filter(a => a === "accept" ? wallet?.address === policy.buyer :
    a === "cancel" ? wallet?.address === policy.provider : !!wallet);
  const connected = wallet && wallet.network !== "unverified";

  async function inspect() {
    setInspection(true); setFeedback(""); setEvidence(undefined);
    try {
      if (!publicCertificate(certificate)) {
        setEvidence({ status: "Invalid", text: "Invalid public certificate JSON. Open the file produced by the attestor." });
        return;
      }
      setEvidence(await request("evidence", { source: certificate, policyId: policy.id, locator: policy.locator }));
    }
    catch (err) { setFeedback(walletIssue(err)); }
    finally { setInspection(false); }
  }

  return <section id="policy-details" className="panel policy-detail" aria-labelledby="detail-title" tabIndex={-1}>
    <div className="section-head">
      <div><p className="eyebrow">Policy details</p><h2 id="detail-title">Epoch {policy.epoch}</h2></div>
      <Dot bright={policy.status === "Available" || policy.status === "Claim window"}>{policy.status}</Dot>
    </div>
    <dl className="detail-grid">
      <div><dt>Policy ID</dt><dd><Code>{policy.id}</Code></dd></div>
      <div><dt>Covered pool</dt><dd><Code>{policy.pool}</Code></dd></div>
      <div><dt>Policy script address</dt><dd><Code>{policy.address}</Code></dd></div>
      <div><dt>Provider</dt><dd><Code>{policy.provider}</Code></dd></div>
      <div><dt>Buyer</dt><dd><Code>{policy.buyer}</Code></dd></div>
      <div><dt>Beneficiary</dt><dd><Code>{policy.beneficiary}</Code></dd></div>
      <div><dt>Service fee recipient</dt><dd><Code>{policy.service}</Code></dd></div>
      <div><dt>Reserve and payout</dt><dd>{ada(policy.reserve)}</dd></div>
      <div><dt>Irrevocable premium</dt><dd>{ada(policy.premium)}<small>{ada(policy.providerPremium)} provider · {ada(policy.serviceFee)} service</small></dd></div>
      <div><dt>Purchase opens</dt><dd>{utc(policy.opens)}</dd></div>
      <div><dt>Quote deadline</dt><dd>{utc(policy.quoteUntil)}<small>Purchase cutoff {utc(policy.cutoff)}</small></dd></div>
      <div><dt>Claim opens</dt><dd>{utc(policy.claimFrom)}</dd></div>
      <div><dt>Claim closes · expiry opens</dt><dd>{utc(policy.claimUntil)}</dd></div>
    </dl>
    {actions.some(a => a !== "claim") && <div className="actions">
      {actions.filter(a => a !== "claim" && a !== "fund").map(action => <button key={action} className={action === "cancel" ? "secondary" : "primary"}
        disabled={busy || !connected} onClick={() => void run({ action, policyId: policy.id, locator: policy.locator })}>{captions[action]}</button>)}
    </div>}
    <details>
      <summary>Confirmed transactions</summary>
      {policy.receipts.map(({ label, tx }) => <div className="receipt" key={tx.hash}>
        <strong>{label}</strong><span>Network fee {ada(tx.fee)} · Slot {tx.slot.toLocaleString("en-US")}</span>
        <Code>{tx.hash}</Code>
      </div>)}
    </details>
    <details>
      <summary>Share or recover this policy</summary>
      <p>The locator contains public terms and transaction IDs. The recipient’s app verifies them against preprod.</p>
      <button className="secondary" onClick={async () => {
        try { await navigator.clipboard.writeText(JSON.stringify(policy.locator, null, 2)); setCopied(true); }
        catch { setFeedback("Clipboard unavailable. Select the locator text below."); }
      }}>{copied ? "Locator copied" : "Copy public locator"}</button>
      <pre>{JSON.stringify(policy.locator, null, 2)}</pre>
    </details>
    <details open={policy.status === "Claim window" ? true : undefined}>
      <summary>Evidence and certificate</summary>
      <p>The pool operator generates proofs locally. The trusted attestor verifies the full epoch and publishes a signed certificate.
        Missing context or insufficient confirmation depth gives an inconclusive result. A malformed or contradictory certificate is invalid.</p>
      <label htmlFor="certificate">Public attestor certificate JSON</label>
      <textarea id="certificate" value={certificate} maxLength={8192} rows={4} spellCheck={false}
        onChange={e => { setCertificate(e.target.value); setEvidence(undefined); setFeedback(""); }} />
      <label className="file-label">Open public certificate file
        <input type="file" accept=".json,application/json" onChange={async e => {
          const file = e.target.files?.[0]; setEvidence(undefined); setFeedback("");
          if (!file) return;
          if (file.size > 8192) { setCertificate(""); setFeedback("Certificate exceeds 8 KiB."); return; }
          try { setCertificate(await file.text()); } catch { setFeedback("The public certificate file could not be read."); }
        }} />
      </label>
      <div className="actions">
        <button className="secondary" onClick={() => void inspect()} disabled={inspection || !certificate.trim()}>Inspect certificate</button>
        {actions.includes("claim") && <button className="primary" disabled={busy || !connected || evidence?.status !== "Zero certified"}
          onClick={() => void run({ action: "claim", policyId: policy.id, certificate, locator: policy.locator })}>Claim payout</button>}
      </div>
      {feedback && <Notice error>{feedback}</Notice>}
      {evidence && <Notice error={evidence.status === "Invalid"}><strong>{evidence.status}.</strong> {evidence.text}</Notice>}
      {evidence?.event && <dl className="detail-grid evidence">
        <div><dt>Covered slots</dt><dd>{evidence.event.first} to {evidence.event.end} (exclusive)</dd></div>
        <div><dt>Entropy block</dt><dd><Code>{evidence.event.anchor}</Code></dd></div>
        <div><dt>Context digest</dt><dd><Code>{evidence.event.context}</Code></dd></div>
        <div><dt>Proof digest</dt><dd><Code>{evidence.event.digest}</Code></dd></div>
        <div><dt>Attestor signature</dt><dd><Code>{evidence.event.signature}</Code></dd></div>
      </dl>}
    </details>
  </section>;
}

function App() {
  const [overview, setOverview] = useState<Overview>();
  const [problem, setProblem] = useState("");
  const [error, setError] = useState("");
  const [extensionList, setExtensionList] = useState(wallets);
  const [walletId, setWalletId] = useState("");
  const [wallet, setWallet] = useState<WalletView>();
  const [walletStale, setWalletStale] = useState(false);
  const [walletName, setWalletName] = useState("");
  const [tab, setTab] = useState<"offers" | "all" | "mine">("offers");
  const [selected, setSelected] = useState("");
  const [imported, setImported] = useState<Locator>();
  const [importView, setImportView] = useState<PolicyView>();
  const [showFund, setShowFund] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [phase, setPhase] = useState("");
  const [submission, setSubmission] = useState(restore);
  const [receiptId, setReceiptId] = useState("");
  const activeWallet = useRef<{ api: WalletApi; extension: ReturnType<typeof wallets>[number][1];
    address: string; magic: number | null } | undefined>(undefined);
  const loadVersion = useRef(0);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const submissionHeading = useRef<HTMLHeadingElement>(null);
  const errorBox = useRef<HTMLDivElement>(null);
  useEffect(() => { if (preview?.token) previewHeading.current?.focus(); }, [preview?.token]);
  useEffect(() => { if (submission?.txid) submissionHeading.current?.focus(); }, [submission?.txid]);
  useEffect(() => { if (error) errorBox.current?.focus(); }, [error]);

  const refresh = useCallback(async (loc?: Locator) => {
    const version = ++loadVersion.current;
    try {
      const data = await request<Overview>("overview");
      if (version !== loadVersion.current) return;
      setOverview(data); setProblem("");
      const active = activeWallet.current;
      if (active) {
        try {
          const current = await snapshot(active.api);
          if (current.address !== active.address || current.magic !== active.magic) {
            throw new Error("Wallet account or network changed.");
          }
          const updated = await request<WalletView>("wallet", current);
          if (version === loadVersion.current && activeWallet.current === active) {
            setWallet(updated); setWalletStale(false);
          }
        } catch {
          if (version === loadVersion.current && activeWallet.current === active) setWalletStale(true);
        }
      }
      if (loc && data.deployment) {
        try {
          const importedPolicy = await request<PolicyView>("import", loc);
          if (version === loadVersion.current) setImportView(importedPolicy);
        } catch {
          if (version === loadVersion.current) { setImportView(undefined); setProblem("Imported policy status is unavailable. Refresh to try again."); }
        }
      }
    } catch (err) {
      if (version === loadVersion.current) {
        setOverview(undefined); setImportView(undefined); setWalletStale(true); setProblem(walletIssue(err));
      }
    }
  }, []);
  useEffect(() => {
    void refresh(imported);
    const timer = window.setInterval(() => void refresh(imported), 45_000);
    return () => window.clearInterval(timer);
  }, [refresh, imported]);
  useEffect(() => {
    const refreshWallets = () => setExtensionList(wallets());
    window.addEventListener("focus", refreshWallets);
    const timer = window.setTimeout(refreshWallets, 750);
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", refreshWallets); };
  }, []);

  function clearWallet(message = "") {
    activeWallet.current = undefined;
    setWallet(undefined); setWalletName(""); setWalletStale(false); setPreview(undefined);
    if (message) setError(message);
  }
  useEffect(() => {
    if (!wallet) return;
    async function verifyConnection() {
      const current = activeWallet.current;
      if (!current) return;
      try {
        if (current.extension.isEnabled && !await current.extension.isEnabled()) throw new Error("Wallet disconnected. Reconnect to continue.");
        const next = await identity(current.api);
        if (next.address !== current.address || next.magic !== current.magic) {
          throw new Error("Wallet account or network changed. Reconnect to continue.");
        }
      } catch (err) { if (activeWallet.current === current) clearWallet(walletIssue(err)); }
    }
    window.addEventListener("focus", verifyConnection);
    const timer = window.setInterval(verifyConnection, 4000);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", verifyConnection); };
  }, [wallet]);

  useEffect(() => {
    if (!submission || submission.status === "confirmed" || submission.status === "script-failed") return;
    const id = submission.txid;
    let cancelled = false, checking = false;
    const poll = async () => {
      if (checking) return;
      checking = true;
      try {
        const next = await request<Submission>("status/" + id);
        if (cancelled) return;
        setSubmission(next); remember(next);
        if (next.status === "confirmed" || next.status === "script-failed") void refresh(imported);
      } catch { /* Keep the last known submission state during an outage. */ }
      finally { checking = false; }
    };
    const timer = window.setInterval(poll, 9000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [submission?.txid, submission?.status, imported, refresh]);

  async function openWallet() {
    const extension = extensionList.find(([id]) => id === (walletId || extensionList[0]?.[0]))?.[1];
    if (!extension) return;
    setPhase("Waiting for wallet connection…"); setError("");
    try {
      const api = await connect(extension);
      const data = await snapshot(api);
      const view = await request<WalletView>("wallet", data);
      activeWallet.current = { api, extension, address: data.address, magic: data.magic };
      setWallet(view); setWalletName(extension.name); setWalletStale(false);
    } catch (err) { clearWallet(walletIssue(err)); }
    finally { setPhase(""); }
  }

  async function currentSnapshot() {
    const current = activeWallet.current;
    if (!current) throw new Error("Connect a preprod wallet first.");
    try {
      const data = await snapshot(current.api);
      if (activeWallet.current !== current || data.address !== current.address || data.magic !== current.magic) {
        throw new Error("Wallet account or network changed. Reconnect before continuing.");
      }
      return data;
    } catch (err) {
      if (activeWallet.current === current) clearWallet();
      throw err;
    }
  }

  async function prepare(data: Omit<PrepareInput, "wallet"> & { quote?: Extract<PrepareInput, { action: "fund" }>["quote"];
    policyId?: string; locator?: Locator; certificate?: string }) {
    setError(""); setPreview(undefined); setPhase("Preparing transaction…");
    try {
      const input = await currentSnapshot();
      const draft = await request<Preview>("prepare", { ...data, wallet: input });
      if (!activeWallet.current) throw new Error("Wallet disconnected while preparing the transaction.");
      await currentSnapshot();
      setPreview(draft);
    } catch (err) { setError(walletIssue(err)); }
    finally { setPhase(""); }
  }

  async function signAndSend() {
    const current = activeWallet.current, draft = preview;
    if (!current || !draft) return;
    setError(""); setPhase("Waiting for wallet signature…");
    let sending = false;
    const previous = submission;
    try {
      if (Date.now() >= draft.validity.until - 20_000) throw new Error("This preview is too close to expiry. Prepare a fresh transaction.");
      await currentSnapshot();
      const witness = await current.api.signTx(draft.body, true);
      const input = await currentSnapshot();
      setPhase("Submitting to preprod…"); sending = true;
      const pending: Submission = { txid: draft.txid, action: draft.action, status: "uncertain" };
      remember(pending);
      const sent = await request<Submission>("submit", { token: draft.token, witness, wallet: input });
      remember(sent); setSubmission(sent); setPreview(undefined);
    } catch (err) {
      if (sending && !(err instanceof RequestFailure && err.status === 400)) {
        setSubmission({ txid: draft.txid, action: draft.action, status: "uncertain" });
        setPreview(undefined);
      } else if (sending) {
        if (previous) remember(previous);
        else try { localStorage.removeItem(storageKey); } catch { /* Storage may be disabled. */ }
        setPreview(undefined);
      }
      setError(walletIssue(err, !sending));
    } finally { setPhase(""); }
  }

  async function importPolicy(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const values = new FormData(e.currentTarget);
    setError(""); setPhase("Verifying policy locator…");
    try {
      const loc: Locator = JSON.parse(String(values.get("locator")));
      const result = await request<PolicyView>("import", loc);
      setImported(loc); setImportView(result); setSelected(result.id);
    } catch (err) { setError(err instanceof SyntaxError ? "Use a valid public policy locator JSON." : walletIssue(err)); }
    finally { setPhase(""); }
  }

  async function checkReceipt(e?: FormEvent) {
    e?.preventDefault();
    const id = e ? receiptId.trim() : submission?.txid;
    if (!id || !/^[a-f0-9]{64}$/.test(id)) return;
    setError(""); setPhase("Checking preprod transaction…");
    try {
      const value = await request<Submission>("status/" + id);
      setSubmission(value); remember(value);
      if (value.status === "confirmed" || value.status === "script-failed") void refresh(imported);
    } catch (err) { setError(walletIssue(err)); }
    finally { setPhase(""); }
  }

  const policies = [...(overview?.policies ?? [])];
  if (importView) {
    const index = policies.findIndex(p => p.id === importView.id);
    if (index === -1) policies.push(importView);
    else if (importView.receipts.length > policies[index]!.receipts.length) policies[index] = importView;
  }
  const owned = policies.filter(p => !!wallet && [p.provider, p.buyer, p.beneficiary].includes(wallet.address));
  const offers = policies.filter(p => p.status === "Available");
  const display = { offers, all: policies, mine: owned }[tab];
  const detail = policies.find(p => p.id === selected);
  useEffect(() => {
    if (detail?.id) document.getElementById("policy-details")?.focus();
  }, [detail?.id]);
  const deployment = overview?.deployment;
  const networkReady = !!wallet && !walletStale && wallet.network !== "unverified";
  const busy = !!phase;
  const canFund = networkReady && !!overview?.funding;

  return <>
    <a className="skip" href="#main">Skip to content</a>
    <header className="topbar">
      <div className="wrap header-inner">
        <a className="wordmark" href="#main"><span className="brand-mark" aria-hidden="true">K</span>K0NGO</a>
        <div className="header-actions">
          <Dot bright={overview?.chain === "verified"}>Cardano preprod</Dot>
          {wallet ? <button className="secondary compact" disabled={busy} onClick={() => clearWallet()}>Disconnect {walletName}</button> :
            <div className="wallet-select">
              {extensionList.length > 1 && <select aria-label="Wallet extension" value={walletId} onChange={e => setWalletId(e.target.value)}>
                {extensionList.map(([id, extension]) => <option key={id} value={id}>{extension.name || id}</option>)}
              </select>}
              <button className="primary compact" disabled={busy || overview?.chain !== "verified" || !extensionList.length} onClick={() => void openWallet()}>Connect wallet</button>
            </div>}
        </div>
      </div>
    </header>

    <main id="main" className="wrap" tabIndex={-1}>
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="eyebrow">Leadership coverage</p>
          <h1 id="hero-title">Cover a zero-slot epoch.</h1>
          <p>Buy coverage in advance for a registered pool. A payout requires zero eligible leadership slots across one complete epoch.</p>
          <a href="#policies">View offers <span aria-hidden="true">↘</span></a>
        </div>
        <div className="hero-facts">
          <div><span>Covered chain</span><strong>Native Conway devnet</strong><small>Network magic 731001</small></div>
          <div><span>Settlement</span><strong>Cardano preprod</strong><small>{overview?.chain === "verified" ? "Provider verified · test ADA" : "Test ADA"}</small></div>
          <div><span>Certificate authority</span><strong>One trusted attestor</strong><small>1 of 1 signature</small></div>
        </div>
      </section>

      <div className="signals">
        {overview && <dl className="terms">
          {(Object.entries(overview.terms) as [keyof typeof labels, string][]).map(([key, value]) =>
            <div key={key}><dt>{labels[key]}</dt><dd>{ada(value)}</dd></div>)}
        </dl>}
        <div className="connection">
          {wallet ? <>
            <strong>{walletName} · {walletStale ? "Balance unavailable" : ada(wallet.lovelace) + " at change address"}</strong>
            <Code>{wallet.address}</Code>
            <small>{walletStale ? "Refresh to verify your wallet again." : wallet.network === "extension" ? "Preprod network confirmed by the wallet extension." :
              wallet.network === "utxos" ? "Wallet inputs match preprod. This extension does not report network magic. Check its network before signing." :
              "Preprod wallet network could not be confirmed. Switch to preprod or fund the change address, then reconnect."}</small>
          </> : <small>{extensionList.length ? "Connect your preprod wallet to view your policies and sign." :
            "Install a CIP-30 browser wallet and select preprod to sign transactions."}</small>}
        </div>
      </div>

      <div className="alerts">
        {problem && <Notice error>{problem}</Notice>}
        {overview?.chain === "unconfigured" && <Notice>Preprod provider is unconfigured. Add a server-side provider credential to load live data.</Notice>}
        {overview?.chain === "verified" && !deployment && <Notice>Preprod provider verified. A release and independent deployment pins are required to load policies.</Notice>}
        {deployment?.status === "Settings unconfirmed" && <Notice>Settings are unconfirmed on preprod. Funding and acceptance are unavailable.</Notice>}
        {deployment?.status === "Paused" && <Notice>The deployment is paused for new offers and purchases. Existing policies can still resolve.</Notice>}
        {deployment?.status === "Ready" && !overview?.funding && <Notice>New offers require a configured covered-node registration source.</Notice>}
        {!!overview?.issues && <Notice>Some catalog entries or their transaction histories could not be verified. Refresh or import a locator with confirmed transaction IDs.</Notice>}
        {error && <div tabIndex={-1} ref={errorBox}><Notice error>{error}</Notice></div>}
        {phase && <Notice>{phase}</Notice>}
      </div>

      {preview && <section className="panel transaction" aria-labelledby="preview-title">
        <div className="section-head"><h2 id="preview-title" ref={previewHeading} tabIndex={-1}>Review {captions[preview.action].toLowerCase()}</h2><Dot>Awaiting signature</Dot></div>
        <dl className="detail-grid">
          <div><dt>Policy ID</dt><dd><Code>{preview.policy.id}</Code></dd></div>
          <div><dt>Covered epoch and pool</dt><dd>{preview.policy.epoch}<Code>{preview.policy.pool}</Code></dd></div>
          <div><dt>Provider</dt><dd><Code>{preview.policy.provider}</Code></dd></div>
          <div><dt>Named buyer</dt><dd><Code>{preview.policy.buyer}</Code></dd></div>
          <div><dt>Fixed beneficiary</dt><dd><Code>{preview.policy.beneficiary}</Code></dd></div>
          <div><dt>Quote deadline</dt><dd>{utc(preview.policy.quoteUntil)}</dd></div>
          <div><dt>Claim opens</dt><dd>{utc(preview.policy.claimFrom)}</dd></div>
          <div><dt>Claim closes</dt><dd>{utc(preview.policy.claimUntil)}</dd></div>
          <div><dt>Network fee</dt><dd>{ada(preview.fee)}</dd></div>
          <div><dt>Collateral at risk if the script fails</dt><dd>{ada(preview.collateral)}</dd></div>
          <div><dt>Valid from</dt><dd>{utc(preview.validity.from)}</dd></div>
          <div><dt>Valid until</dt><dd>{utc(preview.validity.until)}</dd></div>
        </dl>
        {preview.payments.map((p, index) => <div className="receipt" key={index}><strong>{p.label} · {ada(p.amount)}</strong><Code>{p.address}</Code></div>)}
        <p>Review the amounts and addresses, then confirm the request in the wallet to send this transaction.</p>
        <div className="actions">
          <button className="primary" disabled={busy} onClick={() => void signAndSend()}>Sign and submit</button>
          <button className="secondary" disabled={busy} onClick={() => setPreview(undefined)}>Discard preview</button>
        </div>
      </section>}

      {submission && <section className="panel transaction" aria-labelledby="submission-title">
        <div className="section-head"><h2 id="submission-title" ref={submissionHeading} tabIndex={-1}>{captions[submission.action]}</h2><Dot bright={submission.status === "confirmed"}>
          {submission.status === "confirmed" ? "Confirmed" : submission.status === "submitted" ? "Submitted · pending confirmation" :
            submission.status === "script-failed" ? "Script failed on chain" :
              submission.status === "expired-unobserved" ? "Validity ended · inclusion unverified" : "Submission unverified"}
        </Dot></div>
        <p>{submission.status === "confirmed" ? "Canonical inclusion and the exact transaction outputs were verified." :
          submission.status === "script-failed" ? "Preprod recorded a script failure. Check the wallet for collateral consumed by the transaction." :
            submission.status === "expired-unobserved" ? "The validity window ended and the provider has not established inclusion. Check this ID before making another payment." :
              "The transaction ID is available. Wait for canonical inclusion before treating this action as complete."}</p>
        <Code>{submission.txid}</Code>
        {submission.receipt && <p>Network fee {ada(submission.receipt.fee)} · Slot {submission.receipt.slot.toLocaleString("en-US")}</p>}
        <button className="secondary" disabled={busy} onClick={() => void checkReceipt()}>Check confirmation</button>
      </section>}

      <section className="panel policies" id="policies" aria-labelledby="policies-title">
        <div className="section-head">
          <div><p className="eyebrow">Market</p><h2 id="policies-title">Offers &amp; policies</h2></div>
          <div className="actions">
            <button className="secondary" disabled={busy} onClick={() => void refresh(imported)}>Refresh</button>
            <button className="primary" disabled={!canFund || busy} aria-expanded={showFund}
              onClick={() => setShowFund(v => !v)}>Fund an offer</button>
          </div>
        </div>
        {showFund && canFund && <form className="fund-form" onSubmit={e => {
          e.preventDefault();
          const values = new FormData(e.currentTarget);
          void prepare({ action: "fund", quote: { pool: String(values.get("pool")).trim(), epoch: String(values.get("epoch")),
            buyer: String(values.get("buyer")), beneficiary: String(values.get("beneficiary")), deadline: String(values.get("deadline")).trim() } });
        }}>
          <h3>New offer</h3>
          <div className="fields">
            <label>Registered pool ID<input name="pool" required pattern="[0-9a-f]{56}" maxLength={56} placeholder="56 lowercase hex characters" /></label>
            <label>Covered epoch<input name="epoch" required inputMode="numeric" pattern="[0-9]{1,10}" /></label>
            <label>Buyer address<input name="buyer" required maxLength={120} placeholder="addr_test1…" /></label>
            <label>Beneficiary address<input name="beneficiary" required maxLength={120} placeholder="addr_test1…" /></label>
            <label>Quote deadline in UTC <small>Optional. Defaults to the purchase cutoff.</small>
              <input name="deadline" maxLength={25} placeholder="YYYY-MM-DDTHH:MM:SSZ" /></label>
          </div>
          <button className="primary" disabled={busy}>Review funding</button>
        </form>}
        <div className="tabs" aria-label="Policy views">
          <button aria-pressed={tab === "offers"} onClick={() => setTab("offers")}>Available offers <span>{offers.length}</span></button>
          <button aria-pressed={tab === "all"} onClick={() => setTab("all")}>All policies <span>{policies.length}</span></button>
          <button aria-pressed={tab === "mine"} onClick={() => setTab("mine")}>My policies <span>{owned.length}</span></button>
        </div>
        {display.length ? <div className="policy-list">
          {display.map(p => <button className="policy-row" key={p.id} onClick={() => { setPreview(undefined); setSelected(p.id); }} aria-pressed={selected === p.id}>
            <span><strong>Epoch {p.epoch}</strong><Code>{p.pool}</Code></span>
            <span className="policy-amount">{ada(p.reserve)}<small>{ada(p.premium)} premium</small></span>
            <Dot bright={p.status === "Available"}>{p.status}</Dot>
            <span aria-hidden="true">↗</span>
          </button>)}
        </div> : <p className="empty">
          {!overview?.deployment ? "Verify a preprod deployment to load offers and policies." :
            tab === "all" ? "No verified policies are listed. Import a locator to inspect a specific policy." :
            tab === "mine" && !wallet ? "Connect a wallet to see policies linked to its change address." :
              tab === "mine" ? "No known policies for this change address. Import a locator to find a specific policy." :
                "No verified open offers are listed. Import a locator to inspect a specific policy."}
        </p>}
        <details className="lookup">
          <summary>Import a policy locator</summary>
          <form onSubmit={importPolicy}>
            <label htmlFor="locator">Public locator JSON</label>
            <textarea id="locator" name="locator" rows={3} maxLength={16384} required spellCheck={false} />
            <button className="secondary" disabled={busy || !deployment}>Verify locator</button>
          </form>
        </details>
      </section>

      {detail && <PolicyDetail key={detail.id} policy={detail} wallet={walletStale ? undefined : wallet} busy={busy} run={prepare} />}

      <section className="panel verification" aria-labelledby="trust-title">
        <div>
          <p className="eyebrow">Verification</p><h2 id="trust-title">Chain and evidence</h2>
          <p>Coverage follows eligibility on the native Conway chain. Produced blocks and rewards are separate observations.
            Preprod holds the reserve and settles each policy. The pilot trusts one attestor to verify the native proof and chain history.</p>
          <a href="https://github.com/gastong256/k0ngo/blob/main/docs/evidence.md#v2-purchase-generation-and-issuance">Local proof and attestor commands ↗</a>
          <p>Keep pool and attestor keys with their operators. The browser accepts the public certificate after local verification and issuance.</p>
          <details>
            <summary>Look up a frontend submission</summary>
            <form onSubmit={checkReceipt}>
              <label htmlFor="transaction-id">Transaction ID</label>
              <input id="transaction-id" value={receiptId} onChange={e => setReceiptId(e.target.value)} required pattern="[0-9a-f]{64}" maxLength={64} />
              <button className="secondary" disabled={busy || !deployment}>Check transaction</button>
            </form>
          </details>
        </div>
        <dl>
          <div><dt>Preprod tip</dt><dd>{overview?.tip ? `Slot ${overview.tip.slot.toLocaleString("en-US")} · ${utc(overview.tip.time)}` : "Unavailable"}</dd></div>
          <div><dt>Deployment</dt><dd>{deployment ? <Code>{deployment.id}</Code> : "Awaiting verified release"}</dd></div>
          <div><dt>Settings</dt><dd>{deployment?.status ?? "Unavailable"}{deployment && <Code>{deployment.settings}</Code>}</dd></div>
          <div><dt>Covered reset</dt><dd>{deployment ? <Code>{deployment.coveredReset}</Code> : "Awaiting verified release"}</dd></div>
          <div><dt>Attestor public key</dt><dd>{deployment ? <Code>{deployment.attestor}</Code> : "Awaiting verified release"}</dd></div>
        </dl>
      </section>
    </main>

    <footer className="wrap"><span>K0NGO</span><span>Preprod pilot · test ADA only</span></footer>
  </>;
}

createRoot(document.getElementById("root")!).render(<App />);
