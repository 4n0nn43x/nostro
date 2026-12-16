// Shared helpers for the Nostro scripts: network access, deployment of the
// full stack, contract clients and the proof log written to proofs/.
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  MuxedAccount,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  contract,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export const NET = {
  rpcUrl: process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org",
  passphrase: Networks.TESTNET,
  friendbot: process.env.FRIENDBOT_URL ?? "https://friendbot.stellar.org",
  explorer: "https://stellar.expert/explorer/testnet",
};
export const MAINNET = {
  rpcUrl: process.env.MAINNET_RPC_URL ?? "https://mainnet.sorobanrpc.com",
  passphrase: Networks.PUBLIC,
};

/** Circle's USDC on testnet (issuer from developers.stellar.org). */
export const USDC = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
export const USDC_SAC = USDC.contractId(NET.passphrase);
/** RedStone SEP-40 oracle and Ondo USDY on Stellar mainnet. */
export const REDSTONE = "CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF";
export const USDY = "CB3YA656OYIHU57657I5KGSBRHE5I3OZU4VFC22PYAOANFZHEWNYGAGP";

export const server = new rpc.Server(NET.rpcUrl);
export const U = 10_000_000n; // one unit of a 7-decimal token

// ----------------------------------------------------------------- proof log

export type Step = { step: string; hash?: string; url?: string; note?: string; at: string };
export const proof = {
  network: "testnet",
  rpc: NET.rpcUrl,
  started: new Date().toISOString(),
  finished: "",
  contracts: {} as Record<string, string>,
  accounts: {} as Record<string, string>,
  facts: {} as Record<string, string>,
  steps: [] as Step[],
};

export function txUrl(h: string) {
  return `${NET.explorer}/tx/${h}`;
}

export function log(step: string, h?: string, note?: string) {
  proof.steps.push({ step, hash: h, url: h ? txUrl(h) : undefined, note, at: new Date().toISOString() });
  const tail = h ? `  ${txUrl(h)}` : "";
  console.log(`  ok  ${step}${note ? ` (${note})` : ""}${tail}`);
}

export function section(title: string) {
  console.log(`\n== ${title}`);
}

export function saveProof(file: string) {
  proof.finished = new Date().toISOString();
  mkdirSync(join(ROOT, "proofs"), { recursive: true });
  writeFileSync(join(ROOT, "proofs", file), JSON.stringify(proof, null, 2) + "\n");
}

// ------------------------------------------------------------------- basics

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fund(kp: Keypair) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`${NET.friendbot}?addr=${kp.publicKey()}`);
    if (r.ok || (await r.text()).includes("createAccountAlreadyExist")) return;
    await sleep(2000);
  }
  throw new Error(`friendbot failed for ${kp.publicKey()}`);
}

async function send(tx: Parameters<typeof server.sendTransaction>[0], label: string) {
  const r = await server.sendTransaction(tx);
  if (r.status === "ERROR") throw new Error(`${label}: ${r.errorResult?.toXDR("base64")}`);
  const f = await server.pollTransaction(r.hash, { attempts: 60 });
  if (f.status !== "SUCCESS") throw new Error(`${label}: ${f.status} ${r.hash}`);
  return { hash: r.hash, res: f as rpc.Api.GetSuccessfulTransactionResponse };
}

/** Submit classic operations signed by `kp`. */
export async function classic(kp: Keypair, ops: xdr.Operation[], label: string, note?: string) {
  const acc = await server.getAccount(kp.publicKey());
  const b = new TransactionBuilder(acc, { fee: "100000", networkPassphrase: NET.passphrase }).setTimeout(120);
  ops.forEach((o) => b.addOperation(o));
  const tx = b.build();
  tx.sign(kp);
  const out = await send(tx, label);
  log(label, out.hash, note);
  return out;
}

/** Submit one host-function operation (wasm upload, SAC deploy). */
export async function hostFn(kp: Keypair, op: xdr.Operation, label: string, quiet = false) {
  const acc = await server.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(acc, { fee: BASE_FEE, networkPassphrase: NET.passphrase })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(kp);
  const out = await send(prepared, label);
  if (!quiet) log(label, out.hash);
  return out;
}

// --------------------------------------------------------------- contracts

// Clients are built from the contract spec at runtime, so methods are untyped here.
export type Ctr = any;

export const WASM = {
  oracle: "nostro_oracle.wasm",
  fund: "nostro_fund.wasm",
  facility: "nostro_facility.wasm",
} as const;

export function wasmBytes(name: keyof typeof WASM): Buffer {
  for (const dir of ["target/wasm32v1-none/release", "artifacts"]) {
    const p = join(ROOT, dir, WASM[name]);
    if (existsSync(p)) return readFileSync(p);
  }
  throw new Error(`missing ${WASM[name]}: run "make wasm" or keep artifacts/`);
}

/** Upload the wasm unless the network already has it. Returns its hash (hex). */
export async function ensureWasm(kp: Keypair, name: keyof typeof WASM): Promise<string> {
  const wasm = wasmBytes(name);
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

function signer(kp: Keypair) {
  return { publicKey: kp.publicKey(), ...contract.basicNodeSigner(kp, NET.passphrase) };
}

/** Client for a deployed contract, signing as `kp`. Uses the local wasm spec when given. */
export async function client(id: string, kp: Keypair, name?: keyof typeof WASM): Promise<Ctr> {
  const opts = { contractId: id, networkPassphrase: NET.passphrase, rpcUrl: NET.rpcUrl, ...signer(kp) };
  return (name ? await contract.Client.fromWasm(wasmBytes(name), opts) : await contract.Client.from(opts)) as Ctr;
}

/** Deploy a contract instance from an uploaded wasm hash, with constructor args. */
export async function deploy(kp: Keypair, name: keyof typeof WASM, wasmHash: string, args: Record<string, unknown>) {
  const tx = await contract.Client.deploy(args, {
    wasmHash,
    format: "hex",
    networkPassphrase: NET.passphrase,
    rpcUrl: NET.rpcUrl,
    ...signer(kp),
  });
  const sent = await tx.signAndSend();
  const c = sent.result as unknown as contract.Client;
  const id = c.options.contractId;
  log(`deploy ${name}`, sent.sendTransactionResponse?.hash, id);
  proof.contracts[name] = id;
  return id;
}

const ERRORS: Record<string, string[]> = {
  facility: [
    "", "BadAmount", "Paused", "UnknownBorrower", "BorrowerInactive", "UnsupportedCollateral", "MarketClosed",
    "PriceMissing", "PriceStale", "BadTenor", "OverLimit", "OverCollateralLimit", "InsufficientLiquidity",
    "UnknownDraw", "NotOwner", "MarginCallActive", "Overdue", "InDefault", "Healthy", "NoMarginCall",
    "GracePeriod", "NoLot", "NotEnoughCollateral", "SlippageExceeded", "AuctionRunning", "NoRedemptionDesk",
    "UnknownTicket", "LotNotExhausted", "UnallocatedTooLow", "TooManyDraws", "InsufficientShares",
    "UnknownWithdrawal", "BadParams", "StillUnhealthy",
  ],
};

/** Name of the facility error in a failed simulation, if any. */
export function facilityError(e: unknown): string {
  const m = String((e as Error)?.message ?? e).match(/Error\(Contract, #(\d+)\)/);
  return m ? ERRORS.facility[Number(m[1])] ?? `#${m[1]}` : String(e).slice(0, 200);
}

/** Send a contract call and log it. Returns the decoded result. */
export async function call(c: Ctr, method: string, args: Record<string, unknown>, label: string, note?: string) {
  const tx = await c[method](args);
  const sent = await tx.signAndSend();
  log(label, sent.sendTransactionResponse?.hash, note);
  try {
    return sent.result;
  } catch {
    // the spec-driven parser trips on some struct returns: decode the raw value
    return scValToNative(sent.getTransactionResponse.returnValue);
  }
}

/** Read-only call (simulation only). */
export async function view(c: Ctr, method: string, args: Record<string, unknown> = {}) {
  const tx = await c[method](args);
  try {
    return tx.result;
  } catch {
    return scValToNative(tx.simulation.result.retval);
  }
}

/** Simulate a call that must be refused; returns the facility error name. */
export async function refused(c: Ctr, method: string, args: Record<string, unknown>): Promise<string> {
  const tx = await c[method](args);
  if (rpc.Api.isSimulationError(tx.simulation)) return facilityError(tx.simulation.error);
  throw new Error(`${method} was expected to fail`);
}

/**
 * SAC transfer built by hand: the SAC spec bundled with the JS SDK still types
 * `to` as Address, while the protocol accepts muxed M/W destinations (CAP-84).
 */
export async function sacTransfer(kp: Keypair, sac: string, to: string, amount: bigint, label: string, note?: string) {
  const op = Operation.invokeContractFunction({
    contract: sac,
    function: "transfer",
    args: [new Address(kp.publicKey()).toScVal(), Address.fromString(to).toScVal(), nativeToScVal(amount, { type: "i128" })],
  });
  const out = await hostFn(kp, op, label, true);
  log(label, out.hash, note);
  return out;
}

// ---------------------------------------------------------- addresses

/** Muxed account address M... for a G account and an id. */
export function muxedAccount(g: string, id: bigint) {
  return new MuxedAccount(new Account(g, "0"), id.toString()).accountId();
}

/** Muxed contract address W... (CAP-84) for a contract and an id. */
export function muxedContract(c: string, id: bigint) {
  const raw = Buffer.alloc(40);
  Buffer.from(StrKey.decodeContract(c)).copy(raw, 0);
  raw.writeBigUInt64BE(id, 32);
  return StrKey.encodeMuxedContract(raw);
}

// ---------------------------------------------------------- mainnet NAV

/** Live USDY NAV from RedStone's SEP-40 contract on Stellar mainnet. */
export async function redstoneUsdy(): Promise<{ price: bigint; timestamp: bigint }> {
  const mainnet = new rpc.Server(MAINNET.rpcUrl);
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

export type Inbound = { drawId: bigint; amount: bigint; txHash: string; ledger: number };

/**
 * USDC transfers to `facility` that carry a muxed id: the settlement agent's
 * view of repayments sent to draw W addresses (CAP-84 `to_muxed_id`).
 */
export async function inboundTransfers(facility: string, startLedger: number): Promise<Inbound[]> {
  const to = new Address(facility).toScVal().toXDR("base64");
  const topic = xdr.ScVal.scvSymbol("transfer").toXDR("base64");
  const res = await server.getEvents({
    startLedger,
    filters: [{ type: "contract", contractIds: [USDC_SAC], topics: [[topic, "*", to, "*"]] }],
    limit: 200,
  });
  const out: Inbound[] = [];
  for (const ev of res.events) {
    const v = scValToNative(ev.value);
    if (v && typeof v === "object" && v.to_muxed_id !== undefined) {
      out.push({ drawId: BigInt(v.to_muxed_id), amount: BigInt(v.amount), txHash: ev.txHash, ledger: ev.ledger });
    }
  }
  return out;
}

export const fmt = (v: bigint, dp = 2) => {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / U;
  const frac = (a % U).toString().padStart(7, "0").slice(0, dp);
  return `${neg ? "-" : ""}${whole.toLocaleString("en-US")}${dp ? "." + frac : ""}`;
};
