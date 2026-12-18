// Plays a visitor of the web app against the practice facility and the hosted
// desk: opens a credit line, checks each action and each refusal, plays the
// fund issuer on its own account (freeze, lift, clawback), then lets a second
// advance default and waits until the unsold shares come back.
//
//   npm run line                  everything, about 6 minutes
//   npm run line -- --no-default  without the default, about 2 minutes
import { Keypair } from "@stellar/stellar-sdk";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLAWBACK, Line, payoff, type LineState } from "../sdk/line.ts";
import { Refused, U, fmt, muxedAccount, nowSec, server, setWasmLoader, sleep } from "../sdk/nostro.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
setWasmLoader(async (f) => readFileSync(join(ROOT, "artifacts", f)));
const dep = JSON.parse(readFileSync(join(ROOT, "deployments/practice.json"), "utf8"));

const t0 = Date.now();
const say = (s: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s  ${s}`);
const line = new Line(dep, Keypair.random());
const from = (await server.getLatestLedger()).sequence;
const payee = muxedAccount(dep.accounts.payout, 1n);

async function until(what: string, ok: (s: LineState) => boolean, timeoutS: number) {
  for (const end = Date.now() + timeoutS * 1000; Date.now() < end; await sleep(2_000)) {
    // the testnet RPC sometimes misses an entry that exists for a few seconds: ask again
    const s = await line.state().catch(() => null);
    if (s && ok(s)) return say(what), s;
  }
  throw new Error(`timed out waiting for: ${what}`);
}
async function refusal(code: string, act: Promise<unknown>) {
  await assert.rejects(act, (e) => e instanceof Refused && e.code === code);
  say(`refused as expected: ${code}`);
}

say(`visitor ${line.address}`);
await line.open((n) => say(`opening, stage ${n} of 4`));
let s = await line.state();
assert(s.approved && s.shares > 2_000n * U && s.cash > 1_000n * U);

await refusal("OverCollateralLimit", line.draw(100n * U, 120, payee));
await line.pledge(s.shares);
s = await line.state();
assert.equal(s.shares, 0n);
say(`pledged ${fmt(s.pledged)} tMMF, can borrow ${fmt(s.borrowLimit)} USDC`);
await refusal("OverLimit", line.draw(10_000n * U, 120, payee));
await refusal("TrustlineMissing", line.draw(100n * U, 120, dep.accounts.desk));
await refusal("InsufficientBalance", line.lend(90_000n * U));
await line.draw(1_000n * U, 600, payee);
s = await line.state();
assert.equal(s.draws.length, 1);
say(`drew 1,000 USDC, repay to ${s.draws[0].w.slice(0, 12)}...`);
await refusal("OverCollateralLimit", line.takeBack(s.pledged));
await line.repay(s.draws[0], payoff(s.draws[0], Number(nowSec())));
await until("the desk attributed the transfer and closed the advance", (x) => x.draws.length === 0, 60);
// the payoff covers five more minutes of interest: the desk sends the excess back
const settled = (await line.history(from)).find((e) => e.name === "inbound_settled");
assert(settled && BigInt(settled.data.returned) > 0n, "the excess came back");
say(`${fmt(BigInt(settled.data.returned), 7)} USDC of excess came back`);

await line.lend(200n * U);
s = await line.state();
assert(s.lent >= 200n * U - 1n);
await line.unlend(s.poolShares);
say("lent 200 USDC to the pool and withdrew it");

// the visitor plays the fund issuer: the desk's transfer agent acts on its requests
await line.askIssuer("freeze");
s = await until("the fund froze the account at its request", (x) => x.frozen, 60);
assert.equal(s.borrowLimit, 0n);
await refusal("OverCollateralLimit", line.draw(100n * U, 120, payee));
await refusal("NotAuthorized", line.takeBack(U));
await line.askIssuer("unfreeze");
s = await until("the fund lifted the freeze", (x) => !x.frozen && x.borrowLimit > 0n, 60);
const pledged = s.pledged;
await line.askIssuer("clawback");
s = await until(`the fund clawed back ${fmt(CLAWBACK)} tMMF and the pledge followed`, (x) => x.pledged === pledged - CLAWBACK, 60);

if (!process.argv.includes("--no-default")) {
  await line.draw(1_500n * U, 20, payee);
  say("drew 1,500 USDC for 20 s and let it run out");
  await until("margin call opened", (x) => x.callDeadline > 0, 90);
  await until("shares seized", (x) => x.lot !== null, 120);
  await until("shares sent to the fund for redemption", (x) => x.lot !== null && x.lot.pending > 0, 120);
  s = await until("default closed", (x) => x.lot === null && !x.defaulted, 120);
  assert(s.shares > 500n * U);
  say(`${fmt(s.shares)} unsold tMMF came back`);
}
const names = (await line.history(from)).map((e) => e.name).reverse();
say(`events: ${names.join(", ")}`);
say("all checks passed");
