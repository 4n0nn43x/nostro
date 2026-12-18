// Keeper for the facilities in deployments/. Each pass:
//  1. mirrors the live USDY NAV from RedStone (mainnet) into the testnet oracle,
//  2. approves the accounts that applied for a credit line (practice facility):
//     fund holder registry, then the facility's limit and rate; acts as the
//     fund's transfer agent on what visitors ask for their own account
//     (freeze, lift the freeze, claw back pledged shares),
//  3. settles USDC sent to draw W addresses (to_muxed_id) with settle_inbound:
//     the draw takes its debt, any excess goes back to the sender,
//  4. opens margin calls, cures, liquidates, redeems and resolves lots,
//  5. fills the lenders' withdrawal queue,
//  6. rolls the demo borrower's draws before they mature, when its key
//     (NOSTRO_BORROWER_SECRET) is in .env.
// Every hour it also extends the contracts' code and instances to 30 days
// once under 25, so that rent never lands in a visitor's transaction.
// Margin calls, liquidations, redemptions and the queue are permissionless
// on-chain; the rest needs the desk key of the facility, in .env.
//
//   npm run keeper                both facilities: testnet every 60 s, practice every 3 s
//   npm run keeper -- practice    one of them
//   npm run keeper -- --once      single pass
import { Keypair } from "@stellar/stellar-sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APPLY_MEMO, CLAWBACK, ISSUER_MEMO, requests, type Deployment, type IssuerAct, type Request } from "../sdk/line.ts";
import {
  NET,
  Refused,
  call,
  client,
  facilityError,
  facilityEvents,
  fmt,
  inboundTransfers,
  keepAlive,
  mirrorNav,
  nowSec,
  onStep,
  server,
  setWasmLoader,
  settleArgs,
  sleep,
  view,
} from "../sdk/nostro.ts";
import { ROOT, loadEnv } from "./env.ts";

setWasmLoader(async (file) => readFileSync(join(ROOT, existsSync(join(ROOT, "target/wasm32v1-none/release", file)) ? "target/wasm32v1-none/release" : "artifacts", file)));
onStep((s) => "step" in s && console.log(`${new Date().toISOString()}  ${s.step}${s.note ? ` (${s.note})` : ""}${s.url ? `  ${s.url}` : ""}`));

loadEnv();
type Config = Deployment & { borrowers: string[]; terms?: { limit: string; rate_bps: number } };
type State = { applied: string[]; cursor: number; applicants: string[]; watch: string[]; asks: Request[]; asked: string[] };
const ISSUER_ACT = Object.fromEntries(Object.entries(ISSUER_MEMO).map(([act, memo]) => [memo, act])) as Record<string, IssuerAct>;

const NAV_REFRESH = 3_600n; // republish at least hourly, or as soon as RedStone moves
const ROLL_BEFORE = 4n * 86_400n; // longer than the longest market closure (holiday plus weekend)

async function attempt(what: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    console.log(`${new Date().toISOString()}  skip ${what}: ${facilityError(e)}`);
  }
}

/** One facility: its contracts, its desk key and what is left to do from past events. */
async function keeper(name: string, secret: string) {
  const dep: Config = JSON.parse(readFileSync(join(ROOT, `deployments/${name}.json`), "utf8"));
  const desk = Keypair.fromSecret(secret);
  const C = dep.contracts;
  const STATE = join(ROOT, name === "testnet" ? ".keeper-state.json" : `.keeper-state.${name}.json`);
  const state: State = { applied: [], cursor: 0, applicants: [], watch: [], asks: [], asked: [], ...(existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {}) };
  const save = () => writeFileSync(STATE, JSON.stringify(state));

  const fac = await client(C.facility, desk, "facility");
  const oracle = await client(C.oracle, desk, "oracle");
  const fund = await client(C.fund, desk, "fund");
  const prm = await view(fac, "params");
  const rolling = name === "testnet" && process.env.NOSTRO_BORROWER_SECRET ? Keypair.fromSecret(process.env.NOSTRO_BORROWER_SECRET) : null;
  let navChecked = 0;
  let ttlChecked = 0;
  console.log(`keeper for the ${name} facility ${NET.explorer}/contract/${C.facility}`);

  /** Act as the fund's transfer agent on what a borrower of this facility asked for its own account. */
  async function issuer(r: Request) {
    const who = r.from.slice(0, 8);
    const b = await view(fac, "borrower", { borrower: r.from });
    if (!b) return console.log(`${new Date().toISOString()}  ${who} is not a borrower here, request ignored`);
    const act = ISSUER_ACT[r.memo];
    if (act === "freeze") return call(fund, "freeze_holder", { holder: r.from }, "fund froze a borrower at its request", who);
    if (act === "unfreeze") return call(fund, "approve_holder", { holder: r.from }, "fund lifted a borrower's freeze", who);
    const tmmf = (m: unknown) => BigInt([...((m ?? []) as Iterable<[string, bigint]>)].find(([a]) => a === C.tmmf)?.[1] ?? 0n);
    const held = tmmf(b.defaulted ? (await view(fac, "lot", { borrower: r.from }))?.collateral : b.collateral);
    const amount = held < CLAWBACK ? held : CLAWBACK;
    if (amount > 0n) await call(fund, "clawback_pledge", { lender: C.facility, borrower: r.from, amount }, "fund clawed back pledged shares", `${fmt(amount)} tMMF of ${who}`);
  }

  /** Margin calls, liquidation and recovery of one borrower. False once there is nothing left to watch. */
  async function risk(b: string): Promise<boolean> {
    const [lot, pos] = await Promise.all([view(fac, "lot", { borrower: b }), view(fac, "position", { borrower: b })]);
    const who = b.slice(0, 8);
    if (lot) {
      const now = nowSec();
      for (let i = 0; i < lot.pending.length; i++) {
        const t = await view(fund, "ticket", { ticket: lot.pending[i].ticket });
        if (!t || now >= BigInt(t.ready_at)) {
          // claiming shifts the other tickets: one per pass
          await attempt("claim", () => call(fac, "claim_redemption", { borrower: b, index: i }, "redemption claimed", who));
          return true;
        }
      }
      const left = (lot.collateral as [string, bigint][]).filter(([, a]) => a > 0n);
      if (BigInt(lot.debt) === 0n || (left.length === 0 && lot.pending.length === 0)) {
        if (lot.pending.length === 0) await attempt("resolve", () => call(fac, "resolve", { borrower: b }, "lot resolved", who));
      } else if (lot.pending.length === 0 && now >= BigInt(lot.started) + BigInt(prm.auction_duration)) {
        for (const [a, amt] of left) await attempt("redeem", () => call(fac, "redeem_collateral", { borrower: b, asset: a, amount: amt }, "seized shares sent for redemption", who));
      }
      return true;
    }
    const called = BigInt(pos.call_deadline) !== 0n;
    if (pos.defaulted || (BigInt(pos.debt) === 0n && !called)) return false;
    const unhealthy = pos.overdue || (pos.price_fresh && BigInt(pos.health_bps) < 10_000n);
    if (!called) {
      if (unhealthy) await attempt("margin_call", () => call(fac, "margin_call", { borrower: b }, "margin call opened", who));
    } else if (!unhealthy) {
      await attempt("cure", () => call(fac, "cure", { borrower: b }, "margin call cured", who));
    } else if (nowSec() >= BigInt(pos.call_deadline)) {
      await attempt("liquidate", () => call(fac, "liquidate", { borrower: b }, "borrower liquidated", who));
    }
    return true;
  }

  return async function pass() {
    // 1. NAV
    if (Date.now() - navChecked >= 60_000) {
      navChecked = Date.now();
      await attempt("nav", () => mirrorNav(oracle, desk.publicKey(), C.tmmf, NAV_REFRESH, true, `, ${name}`));
    }
    if (Date.now() - ttlChecked >= 3_600_000) {
      ttlChecked = Date.now();
      await attempt("ttl", () => keepAlive(desk, [C.facility, C.fund, C.oracle]));
    }

    // 2 and 3. what reached the desk and the facility since the last pass
    await attempt("events", async () => {
      const latest = (await server.getLatestLedger()).sequence;
      const start = Math.max(state.cursor, dep.start_ledger);
      const [inbound, asked, moves] = await Promise.all([
        inboundTransfers(C.facility, start),
        dep.terms ? requests(desk.publicKey(), start) : [],
        facilityEvents(C.facility, start),
      ]);
      state.applicants = [...new Set([...state.applicants, ...asked.filter((r) => r.memo === APPLY_MEMO).map((r) => r.from)])];
      const known = new Set([...state.asked, ...state.asks.map((r) => r.id)]);
      state.asks.push(...asked.filter((r) => ISSUER_ACT[r.memo] && !known.has(r.id)));
      state.watch = [...new Set([...state.watch, ...moves.filter((m) => m.name === "drawn").map((m) => String(m.topics[0]))])];
      for (const ev of inbound) {
        if (state.applied.includes(ev.id)) continue;
        // The contract settles a transfer once at most (AlreadySettled after
        // that), so a pass that dies before saving its state cannot pay or
        // refund twice: network trouble throws and the next pass retries. A
        // refusal, such as a sender who can no longer receive, is final: logged
        // once, the cash stays unallocated.
        try {
          const [paid, back]: [bigint, bigint] = await call(fac, "settle_inbound", settleArgs(ev), `inbound settled on draw ${ev.drawId}`, `tx ${ev.txHash.slice(0, 10)}`);
          if (back > 0n) console.log(`${new Date().toISOString()}  ${fmt(paid, 7)} USDC paid, ${fmt(back, 7)} USDC sent back to ${ev.from.slice(0, 8)}`);
        } catch (e) {
          if (!(e instanceof Refused)) throw e;
          console.log(`${new Date().toISOString()}  inbound ${ev.txHash.slice(0, 10)} not settled: ${e.code}`);
        }
        state.applied.push(ev.id);
      }
      state.cursor = latest - 1;
      state.applied = state.applied.slice(-500);
      save();
    });
    for (const a of state.applicants) {
      await attempt(`application of ${a.slice(0, 8)}`, async () => {
        const terms = dep.terms!;
        if (!(await view(fund, "is_holder", { holder: a }))) await call(fund, "approve_holder", { holder: a }, "fund holder approved", a.slice(0, 8));
        const b = await view(fac, "borrower", { borrower: a });
        if (!b?.active) await call(fac, "set_borrower", { borrower: a, limit: BigInt(terms.limit), rate_bps: terms.rate_bps, active: true }, "borrower approved", a.slice(0, 8));
        state.applicants = state.applicants.filter((x) => x !== a);
        save();
      });
    }
    // a request is dropped from the queue before it runs: a clawback must never run twice
    while (state.asks.length) {
      const r = state.asks.shift()!;
      state.asked = [...state.asked, r.id].slice(-500);
      save();
      await attempt(`issuer ${ISSUER_ACT[r.memo]} for ${r.from.slice(0, 8)}`, () => issuer(r));
    }

    // 4. risk
    for (const b of new Set([...dep.borrowers, ...state.watch])) {
      await attempt(`risk of ${b.slice(0, 8)}`, async () => {
        if (!(await risk(b))) state.watch = state.watch.filter((x) => x !== b);
      });
    }

    // 5. withdrawal queue
    const pool = await view(fac, "pool");
    if (BigInt(pool.q_head) < BigInt(pool.q_tail) && BigInt(pool.cash) > BigInt(pool.reserve)) {
      await attempt("queue", () => call(fac, "process_queue", { max: 10 }, "withdrawal queue processed"));
    }

    // 6. demo borrower: pay the interest and extend, while the market is open
    if (rolling && (await view(fac, "market_open"))) {
      const as = await client(C.facility, rolling, "facility");
      const b = await view(fac, "borrower", { borrower: rolling.publicKey() });
      for (const id of (b?.draws ?? []) as bigint[]) {
        const d = await view(fac, "draw_info", { draw_id: id });
        const left = BigInt(d.maturity) - nowSec();
        if (left <= 0n || left > ROLL_BEFORE) continue;
        const interest = BigInt(await view(fac, "draw_debt", { draw_id: id })) - BigInt(d.principal);
        // a 1% margin for interest accrued before execution, refunded in the same call
        await attempt("roll", () => call(as, "roll", { draw_id: id, tenor: BigInt(prm.max_tenor), max_interest: interest + interest / 100n + 1_000n }, `draw ${id} rolled`));
      }
    }
  };
}

const once = process.argv.includes("--once");
const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));

async function loop(name: string, secret: string, every: number) {
  const pass = await keeper(name, secret);
  do {
    const watchdog = setTimeout(() => {
      console.error(`${new Date().toISOString()}  ${name} pass stuck for 5 minutes, exiting for a restart`);
      process.exit(1);
    }, 300_000);
    await attempt(`${name} pass`, pass);
    clearTimeout(watchdog);
    if (!once) await sleep(every);
  } while (!once);
}

// each facility has its own desk account, so the two loops never share a sequence number
const jobs = [
  { name: "testnet", secret: process.env.NOSTRO_DESK_SECRET, every: 60_000 },
  { name: "practice", secret: process.env.NOSTRO_PRACTICE_DESK_SECRET, every: 3_000 },
].filter((j) => j.secret && (!only.length || only.includes(j.name)));
if (!jobs.length) throw new Error("no desk key in .env (run npm run deploy first)");
await Promise.all(jobs.map((j) => loop(j.name, j.secret!, j.every)));
