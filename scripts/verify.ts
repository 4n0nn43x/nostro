// Checks, with no key and no account, that what runs on testnet is this
// repository and behaves as the README says:
//  1. the code of every contract of the live facilities and of the recorded
//     run is the wasm in artifacts/ (CI rebuilds that wasm from source),
//  2. the fund share is a regulated asset whose admin is the fund contract,
//  3. each live facility holds at least the cash its books owe, has a NAV
//     fresh enough to lend and is not paused,
//  4. every transaction in proofs/ and deployments/ is on the ledger and
//     succeeded.
//
//   npm run verify
import { Account, Contract, TransactionBuilder, hash, rpc, scValToNative } from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NET, fmt, nowSec, reader, retry, server, setWasmLoader, view } from "../sdk/nostro.ts";
import { ROOT } from "./env.ts";

setWasmLoader(async (f) => readFileSync(join(ROOT, "artifacts", f)));
const HORIZON = "https://horizon-testnet.stellar.org";
const NAMES = ["facility", "fund", "oracle"] as const;

type Dep = { contracts: Record<string, string>; accounts: Record<string, string> };
const json = (f: string) => JSON.parse(readFileSync(join(ROOT, f), "utf8"));
const runs: [string, Dep][] = [
  ["live facility", json("deployments/testnet.json")],
  ["practice facility", json("deployments/practice.json")],
  ["recorded run", json("proofs/testnet-run.json")],
];

let passed = 0;
const failed: string[] = [];
function check(ok: boolean, text: string) {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${text}`);
  if (ok) passed++;
  else failed.push(text);
}
const hex = (b: Uint8Array) => Buffer.from(hash(Buffer.from(b))).toString("hex");

/** Read-only call to a contract that has no spec to build a client from, such as a Stellar Asset Contract. */
async function read(id: string, fn: string) {
  const tx = new TransactionBuilder(new Account(runs[0][1].accounts.desk, "0"), { fee: "100", networkPassphrase: NET.passphrase })
    .addOperation(new Contract(id).call(fn))
    .setTimeout(60)
    .build();
  const sim = await retry(() => server.simulateTransaction(tx));
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error(`${fn} on ${id}: ${sim.error ?? "no result"}`);
  return scValToNative(sim.result!.retval);
}

console.log("1. Contract code on testnet = artifacts/");
const local = Object.fromEntries(NAMES.map((n) => [n, hex(readFileSync(join(ROOT, `artifacts/nostro_${n}.wasm`)))]));
for (const [name, d] of runs) {
  for (const n of NAMES) {
    const onChain = hex(await retry(() => server.getContractWasmByContractId(d.contracts[n])));
    check(onChain === local[n], `${name}, ${n} ${d.contracts[n].slice(0, 6)}: ${onChain.slice(0, 16)}${onChain === local[n] ? " = " : " differs from "}artifacts/nostro_${n}.wasm`);
  }
}

console.log("\n2. The fund share is a regulated asset run by the fund contract");
for (const [name, d] of runs.slice(0, 2)) {
  const r = await retry(async () => (await fetch(`${HORIZON}/assets?asset_code=TMMF&asset_issuer=${d.accounts.issuer}`)).json());
  const f = r?._embedded?.records?.[0]?.flags ?? {};
  check(Boolean(f.auth_required && f.auth_revocable && f.auth_clawback_enabled), `${name}: tMMF is AUTH_REQUIRED, AUTH_REVOCABLE, AUTH_CLAWBACK_ENABLED`);
  const admin = String(await read(d.contracts.tmmf, "admin"));
  check(admin === d.contracts.fund, `${name}: the share's SAC admin is the fund contract ${d.contracts.fund.slice(0, 6)}`);
}

console.log("\n3. Live state of the facilities");
for (const [name, d] of runs.slice(0, 2)) {
  const [fac, oracle] = await Promise.all([reader(d.contracts.facility, d.accounts.desk, "facility"), reader(d.contracts.oracle, d.accounts.desk, "oracle")]);
  const [pool, spare, last, prm, paused, afterHours, open] = await Promise.all([
    view(fac, "pool"),
    view(fac, "unallocated"),
    view(oracle, "lastprice", { asset: { tag: "Stellar", values: [d.contracts.tmmf] } }),
    view(fac, "params"),
    view(fac, "paused"),
    view(fac, "after_hours"),
    view(fac, "market_open"),
  ]);
  check(BigInt(spare) >= 0n, `${name}: holds ${fmt(BigInt(pool.cash) + BigInt(pool.owed) + BigInt(spare))} USDC for ${fmt(BigInt(pool.cash) + BigInt(pool.owed))} USDC on its books`);
  const age = last ? Number(nowSec() - BigInt(last.timestamp)) : null;
  check(age !== null && age <= Number(prm.max_price_age), `${name}: NAV ${last ? (Number(last.price) / 1e8).toFixed(6) : "missing"}${age !== null ? `, ${Math.round(age / 60)} min old` : ""}, limit ${Number(prm.max_price_age) / 3600} h`);
  check(Number(afterHours) > 0, `${name}: lends ${Number(afterHours) / 100}% of each limit while the fund is closed, ${open ? "open" : "closed"} now`);
  check(!paused, `${name}: not paused, ${fmt(BigInt(pool.cash) - BigInt(pool.reserve) > 0n ? BigInt(pool.cash) - BigInt(pool.reserve) : 0n)} USDC of lender cash, ${fmt(BigInt(pool.principal))} USDC lent out`);
}

console.log("\n4. Every recorded transaction is on the ledger and succeeded");
const hashes = new Map<string, string>();
const collect = (o: unknown, where: string) => {
  if (Array.isArray(o)) o.forEach((x) => collect(x, where));
  else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) k === "hash" && typeof v === "string" ? hashes.set(v, where) : collect(v, where);
};
for (const f of ["deployments/testnet.json", "deployments/practice.json", "proofs/testnet-run.json"]) collect(json(f), f);
const byFile = new Map<string, { ok: number; all: number; bad: string[] }>();
const list = [...hashes];
for (let i = 0; i < list.length; i += 8) {
  await Promise.all(
    list.slice(i, i + 8).map(async ([h, f]) => {
      const tx = await retry(async () => {
        const r = await fetch(`${HORIZON}/transactions/${h}`);
        if (r.status === 404) return null;
        if (!r.ok) throw new Error(`horizon ${r.status}`);
        return r.json();
      }).catch(() => null);
      const row = byFile.get(f) ?? { ok: 0, all: 0, bad: [] };
      row.all++;
      if (tx?.successful) row.ok++;
      else row.bad.push(h.slice(0, 10));
      byFile.set(f, row);
    }),
  );
}
for (const [f, r] of byFile) check(r.ok === r.all, `${f}: ${r.ok} of ${r.all} transactions found and successful${r.bad.length ? ` (missing or failed: ${r.bad.join(", ")})` : ""}`);

console.log(`\n${failed.length ? `${failed.length} of ${passed + failed.length} checks failed` : `all ${passed} checks passed`}, read from ${NET.rpcUrl} and ${HORIZON}`);
if (failed.length) process.exitCode = 1;
