// Nostro client toolkit, shared by the CLI scripts (Node) and the web app
// (browser): network access, deployment, contract clients, muxed M/W
// addresses, the RedStone mainnet NAV read and the settlement-event scan.
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Memo,
  MuxedAccount,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  contract,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Buffer } from "buffer";

export const NET = {
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: Networks.TESTNET,
  friendbot: "https://friendbot.stellar.org",
  explorer: "https://stellar.expert/explorer/testnet",
};
export const MAINNET = { rpcUrl: "https://mainnet.sorobanrpc.com", passphrase: Networks.PUBLIC };

/** Circle's USDC on testnet (issuer listed on developers.stellar.org). */
export const USDC = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
export const USDC_SAC = USDC.contractId(NET.passphrase);
/** RedStone SEP-40 oracle and Ondo USDY on Stellar mainnet. */
export const REDSTONE = "CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF";
export const USDY = "CB3YA656OYIHU57657I5KGSBRHE5I3OZU4VFC22PYAOANFZHEWNYGAGP";

export const server = new rpc.Server(NET.rpcUrl);
export const U = 10_000_000n; // one unit of a 7-decimal token
/** Share of each credit limit a facility lends while the fund is closed (nights, weekends, holidays). */
export const AFTER_HOURS_BPS = 8_000;

// ----------------------------------------------------------------- steps

export type Step = { step: string; hash?: string; url?: string; note?: string; at: string; ms?: number; section?: string };
export type Proof = {
  network: string;
  rpc: string;
  started: string;
  finished: string;
  contracts: Record<string, string>;
  accounts: Record<string, string>;
  facts: Record<string, string>;
  steps: Step[];
};

export const proof: Proof = {
  network: "testnet",
  rpc: NET.rpcUrl,
  started: new Date().toISOString(),
  finished: "",
  contracts: {},
  accounts: {},
  facts: {},
  steps: [],
};

type Sink = (s: Step | { section: string }) => void;
let sink: Sink = () => {};
/** Receive every logged step and section header. */
export function onStep(fn: Sink) {
  sink = fn;
}

export const txUrl = (h: string) => `${NET.explorer}/tx/${h}`;

export function log(step: string, h?: string, note?: string, ms?: number) {
  const s: Step = { step, hash: h, url: h ? txUrl(h) : undefined, note, at: new Date().toISOString(), ms };
  proof.steps.push(s);
  sink(s);
}

export function section(title: string) {
  sink({ section: title });
}

// ------------------------------------------------------------------- basics

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const nowSec = () => BigInt(Math.floor(Date.now() / 1000));

/** Whoever signs: a key held here, or a browser wallet with Freighter's `signTransaction`. */
export type Wallet = { publicKey(): string; signTransaction: contract.SignTransaction };
export type Signer = Keypair | Wallet;
type AnyTx = Parameters<typeof server.sendTransaction>[0];

async function sign(tx: AnyTx, by: Signer): Promise<AnyTx> {
  if (!("signTransaction" in by)) {
    tx.sign(by);
    return tx;
  }
  const r = await by.signTransaction(tx.toXDR(), { networkPassphrase: NET.passphrase, address: by.publicKey() });
  if (r.error || !r.signedTxXdr) throw new Error(r.error?.message ?? "the wallet did not sign");
  return TransactionBuilder.fromXDR(r.signedTxXdr, NET.passphrase);
}

/** Public RPC nodes drop a request or lag behind now and then. Only for work that sends nothing. */
export async function retry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(500 * i);
    }
  }
}

export async function fund(kp: Signer) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(`${NET.friendbot}?addr=${kp.publicKey()}`);
    if (r.ok || (await r.text()).includes("createAccountAlreadyExist")) return;
    await sleep(2000);
  }
  throw new Error(`friendbot failed for ${kp.publicKey()}`);
}

async function send(tx: AnyTx, label: string) {
  const t0 = Date.now();
  const r = await server.sendTransaction(tx);
  if (r.status === "ERROR") throw new Error(`${label}: ${r.errorResult?.toXDR("base64")}`);
  const f = await server.pollTransaction(r.hash, { attempts: 60 });
  if (f.status !== "SUCCESS") throw new Error(`${label}: ${f.status} ${r.hash}`);
  return { hash: r.hash, res: f as rpc.Api.GetSuccessfulTransactionResponse, ms: Date.now() - t0 };
}

/** Submit classic operations signed by `kp`, without logging a step. */
export async function submit(kp: Signer, ops: xdr.Operation[], label: string, memo?: string) {
  const acc = await retry(() => server.getAccount(kp.publicKey()));
  const b = new TransactionBuilder(acc, { fee: "100000", networkPassphrase: NET.passphrase }).setTimeout(120);
  ops.forEach((o) => b.addOperation(o));
  if (memo) b.addMemo(Memo.text(memo));
  return send(await sign(b.build(), kp), label);
}

/** Submit classic operations signed by `kp` and log the step. */
export async function classic(kp: Signer, ops: xdr.Operation[], label: string, note?: string) {
  const out = await submit(kp, ops, label);
  log(label, out.hash, note, out.ms);
  return out;
}

/** Submit one host-function operation (wasm upload, SAC deploy, raw invoke). */
export async function hostFn(kp: Signer, op: xdr.Operation, label: string, quiet = false) {
  const acc = await retry(() => server.getAccount(kp.publicKey()));
  const tx = new TransactionBuilder(acc, { fee: BASE_FEE, networkPassphrase: NET.passphrase })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const out = await send(await sign(await server.prepareTransaction(tx), kp), label);
  if (!quiet) log(label, out.hash, undefined, out.ms);
  return out;
}

/**
 * Extend the instances and code of `ids` to `toDays` once any has fewer than
 * `minDays` left. The contracts extend themselves when under 15 days, so an
 * operator calling this keeps that rent out of users' transactions.
 */
export async function keepAlive(kp: Signer, ids: string[], minDays = 25, toDays = 30) {
  const DAY = 17_280;
  const instances = ids.map((id) => new Contract(id).getFootprint());
  const wasm = await Promise.all(ids.map((id) => retry(() => server.getContractWasmByContractId(id))));
  const hashes = [...new Set(wasm.map((w) => Buffer.from(hash(Buffer.from(w))).toString("hex")))];
  const codes = hashes.map((h) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(h, "hex") })));
  const live = await retry(() => server.getLedgerEntries(...instances, ...codes));
  const low = live.entries.filter((e) => (e.liveUntilLedgerSeq ?? 0) - live.latestLedger < minDays * DAY).map((e) => e.key);
  if (!low.length) return 0;
  const acc = await retry(() => server.getAccount(kp.publicKey()));
  const tx = new TransactionBuilder(acc, { fee: BASE_FEE, networkPassphrase: NET.passphrase })
    .setSorobanData(new SorobanDataBuilder().setReadOnly(low).build())
    .addOperation(Operation.extendFootprintTtl({ extendTo: toDays * DAY }))
    .setTimeout(120)
    .build();
  const out = await send(await sign(await server.prepareTransaction(tx), kp), "extend TTL");
  log(`extend ${low.length} contract entries to ${toDays} days`, out.hash, undefined, out.ms);
  return low.length;
}

// --------------------------------------------------------------- contracts

// Clients are built from the contract spec at runtime, so methods are untyped here.
export type Ctr = any;
export type WasmName = "oracle" | "fund" | "facility";
export const WASM: Record<WasmName, string> = {
  oracle: "nostro_oracle.wasm",
  fund: "nostro_fund.wasm",
  facility: "nostro_facility.wasm",
};

let loader: (file: string) => Promise<Uint8Array> = async () => {
  throw new Error("no wasm loader set");
};
const wasmCache = new Map<WasmName, Buffer>();
/** Tell the toolkit where to read contract wasm (disk in Node, fetch in the browser). */
export function setWasmLoader(fn: (file: string) => Promise<Uint8Array>) {
  loader = fn;
}
export async function wasmBytes(name: WasmName): Promise<Buffer> {
  if (!wasmCache.has(name)) wasmCache.set(name, Buffer.from(await loader(WASM[name])));
  return wasmCache.get(name)!;
}

/** Upload the wasm unless the network already has it. Returns its hash (hex). */
export async function ensureWasm(kp: Keypair, name: WasmName): Promise<string> {
  const wasm = await wasmBytes(name);
  const h = Buffer.from(hash(wasm));
  const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: h }));
  const found = await server.getLedgerEntries(key);
  if (found.entries.length === 0) {
    await hostFn(kp, Operation.uploadContractWasm({ wasm }), `upload ${WASM[name]}`);
  } else {
    log(`${WASM[name]} already on testnet`, undefined, h.toString("hex").slice(0, 16));
  }
  return h.toString("hex");
}

function signer(by: Signer) {
  return "signTransaction" in by
    ? { publicKey: by.publicKey(), signTransaction: by.signTransaction }
    : { publicKey: by.publicKey(), ...contract.basicNodeSigner(by, NET.passphrase) };
}

/** Client for a deployed contract, signing as `kp`. Uses the local wasm spec when named. */
export async function client(id: string, kp: Signer, name?: WasmName): Promise<Ctr> {
  const opts = { contractId: id, networkPassphrase: NET.passphrase, rpcUrl: NET.rpcUrl, ...signer(kp) };
  return name ? contract.Client.fromWasm(await wasmBytes(name), opts) : contract.Client.from(opts);
}

/** Read-only client: simulations run with `source` (any existing account) as source. */
export async function reader(id: string, source: string, name?: WasmName): Promise<Ctr> {
  const opts = { contractId: id, networkPassphrase: NET.passphrase, rpcUrl: NET.rpcUrl, publicKey: source };
  return name ? contract.Client.fromWasm(await wasmBytes(name), opts) : contract.Client.from(opts);
}

/** Deploy a contract instance from an uploaded wasm hash, with constructor args. */
export async function deploy(kp: Keypair, name: string, wasmHash: string, args: Record<string, unknown>) {
  const tx = await contract.Client.deploy(args, {
    wasmHash,
    format: "hex",
    networkPassphrase: NET.passphrase,
    rpcUrl: NET.rpcUrl,
    ...signer(kp),
  });
  const t0 = Date.now();
  const sent = await tx.signAndSend();
  const id = (sent.result as unknown as contract.Client).options.contractId;
  log(`deploy ${name}`, sent.sendTransactionResponse?.hash, id, Date.now() - t0);
  proof.contracts[name] = id;
  return id;
}

export const FACILITY_ERRORS = [
  "", "BadAmount", "Paused", "UnknownBorrower", "BorrowerInactive", "UnsupportedCollateral", "MarketClosed",
  "PriceMissing", "PriceStale", "BadTenor", "OverLimit", "OverCollateralLimit", "InsufficientLiquidity",
  "UnknownDraw", "NotOwner", "MarginCallActive", "Overdue", "InDefault", "Healthy", "NoMarginCall",
  "GracePeriod", "NoLot", "NotEnoughCollateral", "SlippageExceeded", "AuctionRunning", "NoRedemptionDesk",
  "UnknownTicket", "LotNotExhausted", "UnallocatedTooLow", "TooManyDraws", "InsufficientShares",
  "UnknownWithdrawal", "BadParams", "StillUnhealthy", "AlreadySettled",
];

/** Name of the facility error in a failed simulation, if any. */
export function facilityError(e: unknown): string {
  const m = String((e as Error)?.message ?? e).match(/Error\(Contract, #(\d+)\)/);
  return m ? (FACILITY_ERRORS[Number(m[1])] ?? `#${m[1]}`) : String(e).slice(0, 200);
}

/** Stellar Asset Contract errors a caller can run into. */
const TOKEN_ERRORS: Record<string, string> = { 6: "AccountMissing", 10: "InsufficientBalance", 11: "NotAuthorized", 13: "TrustlineMissing" };

/**
 * Name of the error that stopped a simulation. Error numbers belong to the
 * contract that raised them, often the token a facility call moves: the first
 * diagnostic error event says which contract that is.
 */
function refusal(sim: rpc.Api.SimulateTransactionErrorResponse, called: string): string {
  const number = sim.error.match(/Error\(Contract, #(\d+)\)/)?.[1];
  const raised = sim.events.map((e) => e.event).find((e) => e.contractId && scValToNative(e.body.value.topics[0]) === "error");
  const origin = raised ? StrKey.encodeContract(raised.contractId!.toBytes() as Buffer) : called;
  if (!number || origin === called) return facilityError(sim.error);
  return TOKEN_ERRORS[number] ?? `error ${number} of ${origin}`;
}

/** A call the network refused in simulation. `code` is the error name. */
export class Refused extends Error {
  constructor(
    label: string,
    readonly code: string,
  ) {
    super(`${label}: ${code}`);
  }
}

/** Build and simulate a call. */
const simulate = (c: Ctr, method: string, args: Record<string, unknown>) => retry<any>(() => c[method](args));

/** Send a contract call, without logging a step. */
export async function invoke(c: Ctr, method: string, args: Record<string, unknown>, label: string) {
  const tx = await simulate(c, method, args);
  if (rpc.Api.isSimulationError(tx.simulation)) throw new Refused(label, refusal(tx.simulation, c.options.contractId));
  const t0 = Date.now();
  const sent = await tx.signAndSend();
  const r = sent.getTransactionResponse;
  if (!r || r.status !== "SUCCESS") throw new Error(`${label}: transaction ${r?.status ?? "not confirmed"}`);
  const out = { hash: sent.sendTransactionResponse!.hash as string, ms: Date.now() - t0 };
  try {
    return { ...out, result: sent.result };
  } catch {
    // the spec-driven parser trips on some struct returns: decode the raw value
    return { ...out, result: r.returnValue ? scValToNative(r.returnValue) : undefined };
  }
}

/** Send a contract call and log it. Returns the decoded result. */
export async function call(c: Ctr, method: string, args: Record<string, unknown>, label: string, note?: string) {
  const out = await invoke(c, method, args, label);
  log(label, out.hash, note, out.ms);
  return out.result;
}

/** Read-only call (simulation only). */
export async function view(c: Ctr, method: string, args: Record<string, unknown> = {}) {
  const tx = await simulate(c, method, args);
  try {
    return tx.result;
  } catch {
    return scValToNative(tx.simulation.result.retval);
  }
}

/** Simulate a call that must be refused; returns the facility error name. */
export async function refused(c: Ctr, method: string, args: Record<string, unknown>): Promise<string> {
  const tx = await simulate(c, method, args);
  if (rpc.Api.isSimulationError(tx.simulation)) return refusal(tx.simulation, c.options.contractId);
  throw new Error(`${method} was expected to fail`);
}

/**
 * SAC transfer built by hand: the SAC spec bundled with the JS SDK still types
 * `to` as Address, while the protocol accepts muxed M/W destinations (CAP-84).
 */
export async function sacTransfer(kp: Signer, sac: string, to: string, amount: bigint, label: string, note?: string, quiet = false) {
  const op = Operation.invokeContractFunction({
    contract: sac,
    function: "transfer",
    args: [new Address(kp.publicKey()).toScVal(), Address.fromString(to).toScVal(), nativeToScVal(amount, { type: "i128" })],
  });
  const out = await hostFn(kp, op, label, true);
  if (!quiet) log(label, out.hash, note, out.ms);
  return out;
}

// ---------------------------------------------------------- addresses

/** Muxed account address M... for a G account and an id. */
export function muxedAccount(g: string, id: bigint) {
  return new MuxedAccount(new Account(g, "0"), id.toString()).accountId();
}

/** Muxed contract address W... (CAP-84) for a contract and an id. */
export function muxedContract(c: string, id: bigint) {
  const raw = new Uint8Array(40);
  raw.set(StrKey.decodeContract(c), 0);
  new DataView(raw.buffer).setBigUint64(32, id, false);
  return StrKey.encodeMuxedContract(raw as Buffer);
}

// ---------------------------------------------------------- mainnet NAV

/**
 * Copy the live USDY NAV from RedStone (mainnet) into a testnet oracle, as the
 * price of `tmmf`, when the oracle's last price is older than `maxAge` seconds
 * or, with `onChange`, as soon as RedStone moves. Returns the decoded result
 * of the publication, or null when nothing was due.
 */
export async function mirrorNav(oracle: Ctr, publisher: string, tmmf: string, maxAge: bigint, onChange: boolean, note = "") {
  const asset = { tag: "Stellar", values: [tmmf] };
  const [nav, last] = await Promise.all([redstoneUsdy(), view(oracle, "lastprice", { asset })]);
  const stale = !last || nowSec() - BigInt(last.timestamp) > maxAge;
  if (!stale && !(onChange && last.price !== nav.price)) return null;
  return call(oracle, "set_price", { publisher, asset, price: nav.price, timestamp: nowSec() - 5n }, "NAV published", `${Number(nav.price) / 1e8} from RedStone USDY${note}`);
}

/** Live USDY NAV from RedStone's SEP-40 contract on Stellar mainnet. */
export async function redstoneUsdy(rpcUrl = MAINNET.rpcUrl): Promise<{ price: bigint; timestamp: bigint }> {
  const mainnet = new rpc.Server(rpcUrl);
  const asset = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Stellar"), new Address(USDY).toScVal()]);
  const op = new Contract(REDSTONE).call("lastprice", asset);
  const src = new Account(Keypair.random().publicKey(), "0");
  const tx = new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: MAINNET.passphrase })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const sim = await mainnet.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error("RedStone simulation failed");
  return scValToNative(sim.result.retval);
}

// ---------------------------------------------------------- events

type EventFilter = Parameters<typeof server.getEvents>[0]["filters"];
/** RPC caps the ledger range of one getEvents call: walk the range in windows. */
export async function scanEvents(filters: EventFilter, startLedger: number) {
  const latest = (await server.getLatestLedger()).sequence;
  const out: rpc.Api.EventResponse[] = [];
  for (let s = Math.max(startLedger, latest - 120_000); s <= latest; s += 9_000) {
    const res = await server.getEvents({ startLedger: s, endLedger: Math.min(s + 9_000, latest + 1), filters, limit: 1_000 });
    out.push(...res.events);
  }
  return out;
}

/** A USDC transfer to a draw's W address. `event` is its index in the RPC event id. */
export type Inbound = { drawId: bigint; amount: bigint; from: string; txHash: string; event: number; ledger: number; id: string };

/**
 * USDC transfers to `facility` that carry a muxed id: the settlement agent's
 * view of repayments sent to draw W addresses (CAP-84 `to_muxed_id`).
 */
export async function inboundTransfers(facility: string, startLedger: number): Promise<Inbound[]> {
  const to = new Address(facility).toScVal().toXDR("base64");
  const topic = xdr.ScVal.scvSymbol("transfer").toXDR("base64");
  const events = await scanEvents([{ type: "contract", contractIds: [USDC_SAC], topics: [[topic, "*", to, "*"]] }], startLedger);
  const out: Inbound[] = [];
  for (const ev of events) {
    const v = scValToNative(ev.value);
    if (v && typeof v === "object" && v.to_muxed_id !== undefined) {
      const from = String(scValToNative(ev.topic[1]));
      out.push({ drawId: BigInt(v.to_muxed_id), amount: BigInt(v.amount), from, txHash: ev.txHash, event: Number(ev.id.split("-")[1]), ledger: ev.ledger, id: ev.id });
    }
  }
  return out;
}

/** Arguments of `settle_inbound` for one transfer: the draw takes its debt, the rest goes back to the sender. */
export const settleArgs = (t: Inbound) => ({ tx: Buffer.from(t.txHash, "hex"), event: t.event, draw_id: t.drawId, amount: t.amount, from: t.from });

export type FacilityEvent = { name: string; topics: unknown[]; data: any; txHash: string; ledger: number; at: string };

/** Recent events emitted by the facility contract, newest last. */
export async function facilityEvents(facility: string, startLedger: number): Promise<FacilityEvent[]> {
  const events = await scanEvents([{ type: "contract", contractIds: [facility] }], startLedger);
  return events.map((ev) => {
    const topics = ev.topic.map((t) => scValToNative(t));
    return {
      name: String(topics[0]),
      topics: topics.slice(1),
      data: scValToNative(ev.value),
      txHash: ev.txHash,
      ledger: ev.ledger,
      at: ev.ledgerClosedAt,
    };
  });
}

export const fmt = (v: bigint, dp = 2) => {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / U;
  const frac = (a % U).toString().padStart(7, "0").slice(0, dp);
  return `${neg ? "-" : ""}${whole.toLocaleString("en-US")}${dp ? "." + frac : ""}`;
};
