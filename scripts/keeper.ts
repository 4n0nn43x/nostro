// Keeper for the facility in deployments/testnet.json. Each pass:
//  1. mirrors the live USDY NAV from RedStone (mainnet) into the testnet oracle,
//  2. attributes USDC sent to draw W addresses (to_muxed_id) with apply_inbound,
//  3. opens margin calls, cures, liquidates, redeems and resolves lots,
//  4. fills the lenders' withdrawal queue,
//  5. rolls the demo borrower's draws before they mature, when its key
//     (NOSTRO_BORROWER_SECRET) is in .env.
// Every step is permissionless on-chain except NAV publishing and inbound
// attribution, which need the desk key (NOSTRO_DESK_SECRET in .env).
//
//   npm run keeper            loop every 60 s
//   npm run keeper -- --once  single pass
import { Keypair } from "@stellar/stellar-sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NET,
  call,
  client,
  facilityError,
  inboundTransfers,
  nowSec,
  onStep,
  redstoneUsdy,
  server,
  setWasmLoader,
  sleep,
  view,
} from "../sdk/nostro.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
setWasmLoader(async (file) => readFileSync(join(ROOT, existsSync(join(ROOT, "target/wasm32v1-none/release", file)) ? "target/wasm32v1-none/release" : "artifacts", file)));
onStep((s) => "step" in s && console.log(`${new Date().toISOString()}  ${s.step}${s.note ? ` (${s.note})` : ""}${s.url ? `  ${s.url}` : ""}`));

for (const line of existsSync(join(ROOT, ".env")) ? readFileSync(join(ROOT, ".env"), "utf8").split("\n") : []) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const dep = JSON.parse(readFileSync(join(ROOT, "deployments/testnet.json"), "utf8"));
if (!process.env.NOSTRO_DESK_SECRET) throw new Error("NOSTRO_DESK_SECRET missing (run npm run deploy first)");
const desk = Keypair.fromSecret(process.env.NOSTRO_DESK_SECRET);
const STATE = join(ROOT, ".keeper-state.json");
const state: { applied: string[]; cursor: number } = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { applied: [], cursor: 0 };
const C = dep.contracts;

const NAV_REFRESH = 3_600n; // republish at least hourly, or as soon as RedStone moves
const ROLL_BEFORE = 4n * 86_400n; // longer than the longest market closure (holiday plus weekend)
const borrower = process.env.NOSTRO_BORROWER_SECRET ? Keypair.fromSecret(process.env.NOSTRO_BORROWER_SECRET) : null;

async function attempt(what: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    console.log(`${new Date().toISOString()}  skip ${what}: ${facilityError(e)}`);
  }
}

async function pass() {
  const fac = await client(C.facility, desk, "facility");
  const oracle = await client(C.oracle, desk, "oracle");
  const fund = await client(C.fund, desk, "fund");
  const asset = { tag: "Stellar", values: [C.tmmf] };

  // 1. NAV
  await attempt("nav", async () => {
    const nav = await redstoneUsdy();
    const last = await view(oracle, "lastprice", { asset });
    if (!last || last.price !== nav.price || nowSec() - BigInt(last.timestamp) > NAV_REFRESH) {
      await call(oracle, "set_price", { publisher: desk.publicKey(), asset, price: nav.price, timestamp: nowSec() - 5n }, "NAV published", `${Number(nav.price) / 1e8} from RedStone USDY`);
    }
  });

  // 2. repayments sent to W addresses
  await attempt("inbound", async () => {
    const latest = (await server.getLatestLedger()).sequence;
    const start = Math.max(state.cursor, dep.start_ledger ?? latest - 9_000);
    for (const ev of await inboundTransfers(C.facility, start)) {
      if (state.applied.includes(ev.id)) continue;
      const d = await view(fac, "draw_info", { draw_id: ev.drawId });
      const free: bigint = await view(fac, "unallocated");
      const amount = ev.amount < free ? ev.amount : free;
      if (d && amount > 0n) {
        await call(fac, "apply_inbound", { draw_id: ev.drawId, amount }, `inbound applied to draw ${ev.drawId}`, `tx ${ev.txHash.slice(0, 10)}`);
      } else {
        console.log(`${new Date().toISOString()}  inbound ${ev.txHash.slice(0, 10)} for draw ${ev.drawId}: no open draw, left unallocated`);
      }
      state.applied.push(ev.id);
    }
    state.cursor = latest - 1;
    state.applied = state.applied.slice(-500);
    writeFileSync(STATE, JSON.stringify(state));
  });

  // 3. risk
  const prm = await view(fac, "params");
  for (const b of dep.borrowers as string[]) {
    const lot = await view(fac, "lot", { borrower: b });
    if (lot) {
      const now = nowSec();
      for (let i = 0; i < lot.pending.length; i++) {
        const t = await view(fund, "ticket", { ticket: lot.pending[i].ticket });
        if (!t || now >= BigInt(t.ready_at)) {
          await attempt("claim", () => call(fac, "claim_redemption", { borrower: b, index: i }, "redemption claimed"));
          return;
        }
      }
      const left = (lot.collateral as [string, bigint][]).filter(([, a]) => a > 0n);
      if (BigInt(lot.debt) === 0n || (left.length === 0 && lot.pending.length === 0)) {
        if (lot.pending.length === 0) await attempt("resolve", () => call(fac, "resolve", { borrower: b }, "lot resolved"));
      } else if (now >= BigInt(lot.started) + BigInt(prm.auction_duration)) {
        for (const [a, amt] of left) await attempt("redeem", () => call(fac, "redeem_collateral", { borrower: b, asset: a, amount: amt }, "seized shares sent for redemption"));
      }
      continue;
    }
    const pos = await view(fac, "position", { borrower: b });
    if (pos.defaulted || BigInt(pos.debt) === 0n && BigInt(pos.call_deadline) === 0n) continue;
    const unhealthy = pos.overdue || (pos.price_fresh && BigInt(pos.health_bps) < 10_000n);
    if (BigInt(pos.call_deadline) === 0n) {
      if (unhealthy) await attempt("margin_call", () => call(fac, "margin_call", { borrower: b }, "margin call opened", b.slice(0, 8)));
    } else if (nowSec() >= BigInt(pos.call_deadline) && unhealthy) {
      await attempt("liquidate", () => call(fac, "liquidate", { borrower: b }, "borrower liquidated", b.slice(0, 8)));
    } else if (!unhealthy) {
      await attempt("cure", () => call(fac, "cure", { borrower: b }, "margin call cured", b.slice(0, 8)));
    }
  }

  // 4. withdrawal queue
  const pool = await view(fac, "pool");
  if (BigInt(pool.q_head) < BigInt(pool.q_tail) && BigInt(pool.cash) > BigInt(pool.reserve)) {
    await attempt("queue", () => call(fac, "process_queue", { max: 10 }, "withdrawal queue processed"));
  }

  // 5. demo borrower: pay the interest and extend, while the market is open
  if (borrower && (await view(fac, "market_open"))) {
    const as = await client(C.facility, borrower, "facility");
    const b = await view(fac, "borrower", { borrower: borrower.publicKey() });
    for (const id of (b?.draws ?? []) as bigint[]) {
      const d = await view(fac, "draw_info", { draw_id: id });
      const left = BigInt(d.maturity) - nowSec();
      if (left <= 0n || left > ROLL_BEFORE) continue;
      const interest = BigInt(await view(fac, "draw_debt", { draw_id: id })) - BigInt(d.principal);
      // a 1% margin for interest accrued before execution, refunded in the same call
      await attempt("roll", () => call(as, "roll", { draw_id: id, tenor: BigInt(prm.max_tenor), max_interest: interest + interest / 100n + 1_000n }, `draw ${id} rolled`));
    }
  }
}

const once = process.argv.includes("--once");
console.log(`keeper for ${NET.explorer}/contract/${C.facility}${once ? " (single pass)" : ""}`);
do {
  const watchdog = setTimeout(() => {
    console.error(`${new Date().toISOString()}  pass stuck for 5 minutes, exiting for a restart`);
    process.exit(1);
  }, 300_000);
  await attempt("pass", pass);
  clearTimeout(watchdog);
  if (!once) await sleep(60_000);
} while (!once);
