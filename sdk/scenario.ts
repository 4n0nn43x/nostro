// The full Nostro lifecycle on Stellar testnet, from fresh accounts to a
// resolved default. Runs unchanged in Node (scripts/demo.ts) and in the
// browser (app/). Every transaction is reported through `onStep`.
import { Asset, AuthClawbackEnabledFlag, AuthRequiredFlag, AuthRevocableFlag, Keypair, Operation } from "@stellar/stellar-sdk";
import {
  AFTER_HOURS_BPS,
  NET,
  U,
  USDC,
  USDC_SAC,
  call,
  classic,
  client,
  deploy,
  ensureWasm,
  fmt,
  fund,
  hostFn,
  inboundTransfers,
  log,
  muxedAccount,
  muxedContract,
  nowSec as now,
  proof,
  redstoneUsdy,
  refused,
  sacTransfer,
  section,
  server,
  settleArgs,
  sleep,
  view,
} from "./nostro.ts";

/** Short windows so the whole default path plays out in a few minutes. */
export const PARAMS = {
  max_price_age: 86_400n,
  liq_price_age: 4n * 86_400n,
  max_tenor: 7n * 86_400n,
  grace_period: 30n,
  reserve_bps: 1_000,
  auction_start_bps: 100,
  auction_max_bps: 500,
  auction_duration: 60n,
};
const CALENDAR = { closed_weekdays: 0, utc_offset: -18_000n, open_from: 0, open_to: 86_400 };
const SETTLEMENT_DELAY = 30n;

async function waitUntil(ts: bigint, why: string) {
  const ms = Number(ts - now()) * 1000 + 6000;
  if (ms > 0) {
    log(`waiting ${Math.ceil(ms / 1000)} s: ${why}`);
    await sleep(ms);
  }
}

export async function runLifecycle(): Promise<{ facility: string; seconds: number; transactions: number }> {
  const t0 = Date.now();

  // ------------------------------------------------------------- actors
  section("1. Actors (fresh keys, funded by friendbot)");
  const desk = Keypair.random(); // facility admin, credit desk operator, settlement agent, NAV publisher
  const issuer = Keypair.random(); // issuer account of the fund's classic asset
  const lender = Keypair.random();
  const borrower = Keypair.random(); // a remittance company
  const liquidator = Keypair.random(); // a holder approved by the fund
  const bank = Keypair.random(); // the borrower's settlement bank
  const payout = Keypair.random(); // the payout partner in the destination country
  const actors = { desk, issuer, lender, borrower, liquidator, bank, payout };
  await Promise.all(Object.values(actors).map(fund));
  for (const [k, v] of Object.entries(actors)) proof.accounts[k] = v.publicKey();
  log("7 accounts funded", undefined, Object.keys(actors).join(", "));

  section("2. Cash: Circle testnet USDC bought on the Stellar DEX");
  const swap = (kp: Keypair, xlm: string, note: string) =>
    classic(
      kp,
      [
        Operation.changeTrust({ asset: USDC }),
        Operation.pathPaymentStrictSend({
          sendAsset: Asset.native(),
          sendAmount: xlm,
          destination: kp.publicKey(),
          destAsset: USDC,
          destMin: "1",
          path: [],
        }),
      ],
      `trustline + swap XLM->USDC`,
      note,
    );
  await Promise.all([
    swap(lender, "5000", "lender"),
    swap(borrower, "4000", "borrower"),
    swap(liquidator, "3000", "liquidator"),
    swap(bank, "3000", "settlement bank"),
    classic(payout, [Operation.changeTrust({ asset: USDC })], "USDC trustline", "payout partner"),
  ]);

  // ------------------------------------------------------------- contracts
  section("3. Contract code");
  const wasm = {
    oracle: await ensureWasm(desk, "oracle"),
    fund: await ensureWasm(desk, "fund"),
    facility: await ensureWasm(desk, "facility"),
  };

  section("4. Tokenized money market fund (tMMF): AUTH_REQUIRED, AUTH_REVOCABLE, AUTH_CLAWBACK_ENABLED");
  await classic(
    issuer,
    [Operation.setOptions({ setFlags: (AuthRequiredFlag | AuthRevocableFlag | AuthClawbackEnabledFlag) as any })],
    "issuer sets authorization flags",
  );
  const TMMF = new Asset("TMMF", issuer.publicKey());
  const tmmf = TMMF.contractId(NET.passphrase);
  await hostFn(issuer, Operation.createStellarAssetContract({ asset: TMMF }), "deploy tMMF Stellar Asset Contract");
  proof.contracts.tmmf = tmmf;
  proof.contracts.usdc = USDC_SAC;

  const nav = await redstoneUsdy();
  proof.facts.usdy_nav_mainnet = `${nav.price} (8 dp) at ${new Date(Number(nav.timestamp) * 1000).toISOString()}`;
  log("read live USDY NAV from RedStone on mainnet", undefined, `${Number(nav.price) / 1e8} USD`);

  const fundId = await deploy(desk, "fund", wasm.fund, {
    manager: desk.publicKey(),
    shares: tmmf,
    cash: USDC_SAC,
    nav: nav.price,
    settlement_delay: SETTLEMENT_DELAY,
  });
  const sacAsIssuer = await client(tmmf, issuer);
  await call(sacAsIssuer, "set_admin", { new_admin: fundId }, "issuer hands the tMMF SAC admin role to the fund contract");

  section("5. NAV oracle (SEP-40, same layout as RedStone)");
  const oracleId = await deploy(desk, "oracle", wasm.oracle, {
    admin: desk.publicKey(),
    base: { tag: "Other", values: ["USD"] },
    decimals: 8,
    resolution: 43_200,
  });
  const oracle = await client(oracleId, desk, "oracle");
  await call(oracle, "set_publisher", { publisher: desk.publicKey(), enabled: true }, "register NAV publisher");
  const stellarAsset = { tag: "Stellar", values: [tmmf] };
  await call(oracle, "set_price", { publisher: desk.publicKey(), asset: stellarAsset, price: nav.price, timestamp: now() - 5n }, "publish tMMF NAV = live USDY NAV");

  section("6. Credit facility");
  const facId = await deploy(desk, "facility", wasm.facility, {
    admin: desk.publicKey(),
    operator: desk.publicKey(),
    agent: desk.publicKey(),
    cash: USDC_SAC,
    oracle: oracleId,
    params: PARAMS,
    calendar: CALENDAR,
  });
  const fac = await client(facId, desk, "facility");
  await call(fac, "set_collateral", { asset: tmmf, ltv_bps: 9_000, liq_bps: 9_500, desk: fundId, enabled: true }, "list tMMF as collateral", "LTV 90%, liquidation 95%, redemption desk = fund");
  await call(fac, "set_after_hours", { usable_bps: AFTER_HOURS_BPS }, "keep lending while the fund is closed, at 80% of each limit", "LTV 72% on weekends and holidays");

  section("7. Onboarding (issuer controls decide who may hold the fund)");
  const fundMgr = await client(fundId, desk, "fund");
  await Promise.all([
    classic(borrower, [Operation.changeTrust({ asset: TMMF })], "tMMF trustline", "borrower"),
    classic(liquidator, [Operation.changeTrust({ asset: TMMF })], "tMMF trustline", "liquidator"),
  ]);
  await call(fundMgr, "approve_holder", { holder: facId }, "fund approves the facility as a holder");
  await call(fundMgr, "approve_holder", { holder: borrower.publicKey() }, "fund approves the borrower (KYB)");
  await call(fundMgr, "approve_holder", { holder: liquidator.publicKey() }, "fund approves the liquidator");

  const fundAsBorrower = await client(fundId, borrower, "fund");
  const shares: bigint = await call(fundAsBorrower, "subscribe", { investor: borrower.publicKey(), cash: 5_000n * U }, "borrower parks 5,000 USDC of treasury in the fund");
  log("borrower holds tMMF", undefined, `${fmt(shares, 4)} shares`);
  await call(fac, "set_borrower", { borrower: borrower.publicKey(), limit: 6_000n * U, rate_bps: 900, active: true }, "credit desk approves the borrower", "limit 6,000 USDC at 9% APR");

  section("8. Lender");
  const facAsLender = await client(facId, lender, "facility");
  const lenderShares: bigint = await call(facAsLender, "deposit", { lender: lender.publicKey(), amount: 8_000n * U }, "lender deposits 8,000 USDC");

  section("9. Prefunding a payout, repaid through the draw's W address");
  const facAsBorrower = await client(facId, borrower, "facility");
  await call(facAsBorrower, "deposit_collateral", { borrower: borrower.publicKey(), asset: tmmf, amount: 4_000n * U }, "borrower pledges 4,000 tMMF");
  const payoutM = muxedAccount(payout.publicKey(), 7n);
  const before: bigint = await view(await client(USDC_SAC, payout), "balance", { id: payout.publicKey() });
  const draw1: bigint = await call(facAsBorrower, "draw", { borrower: borrower.publicKey(), amount: 2_500n * U, tenor: 3n * 86_400n, to: payoutM }, "draw 2,500 USDC paid straight to the payout partner's M address", payoutM.slice(0, 12) + "...");
  const after: bigint = await view(await client(USDC_SAC, payout), "balance", { id: payout.publicKey() });
  log("payout partner received", undefined, `${fmt(after - before)} USDC on sub-account 7`);

  const w = muxedContract(facId, draw1);
  proof.facts.repayment_address_draw_1 = w;
  const debt1: bigint = await view(fac, "draw_debt", { draw_id: draw1 });
  const startLedger = (await server.getLatestLedger()).sequence;
  await sacTransfer(bank, USDC_SAC, w, debt1 + U / 100n, "settlement bank pays the draw's W address", w.slice(0, 12) + "...");
  const inbound = (await inboundTransfers(facId, startLedger - 2)).find((x) => x.drawId === draw1);
  if (!inbound) throw new Error("inbound transfer event not found");
  log("agent reads to_muxed_id from the USDC transfer event", undefined, `draw ${inbound.drawId}, ${fmt(inbound.amount, 4)} USDC`);
  const [paid, back]: [bigint, bigint] = await call(fac, "settle_inbound", settleArgs(inbound), "agent settles the payment: draw 1 closed, the excess goes back");
  log("settlement", undefined, `${fmt(paid, 4)} USDC to draw 1, ${fmt(back, 4)} USDC back to the bank`);

  section("10. Business calendar: a fund holiday lends less, payouts go on");
  const today = Number((now() - 18_000n) / 86_400n);
  await call(fac, "set_holidays", { days: [today], closed: true }, "operator marks today a market holiday");
  const full = BigInt((await view(fac, "position", { borrower: borrower.publicKey() })).borrow_limit);
  const holiday = (full * BigInt(AFTER_HOURS_BPS)) / 10_000n;
  const big = ((full + holiday) / 2n / U) * U; // fits a business day's limit, not a holiday's
  const gate = await refused(facAsBorrower, "draw", { borrower: borrower.publicKey(), amount: big, tenor: 86_400n, to: borrower.publicKey() });
  log("draw refused", undefined, `${fmt(big)} USDC is above the holiday limit of ${fmt(holiday)} (business days: ${fmt(full)}): ${gate}`);
  proof.facts.holiday_gate = `${gate}: ${fmt(big)} USDC asked, ${fmt(holiday)} USDC usable on a holiday, ${fmt(full)} on a business day`;
  const draw3: bigint = await call(facAsBorrower, "draw", { borrower: borrower.publicKey(), amount: 1_000n * U, tenor: 86_400n, to: borrower.publicKey() }, "holiday draw: 1,000 USDC within the holiday limit");
  const debt3: bigint = await view(fac, "draw_debt", { draw_id: draw3 });
  await call(facAsBorrower, "repay", { payer: borrower.publicKey(), draw_id: draw3, amount: debt3 + U / 100n }, "borrower repays the holiday draw");
  await call(fac, "set_holidays", { days: [today], closed: false }, "operator reopens the market");

  section("11. Issuer controls keep working inside the facility");
  await call(fundMgr, "freeze_holder", { holder: borrower.publicKey() }, "fund freezes the borrower");
  const frozen = await view(fac, "position", { borrower: borrower.publicKey() });
  log("borrowing limit while frozen", undefined, `${fmt(frozen.borrow_limit)} USDC: frozen shares no longer count`);
  const cold = await refused(facAsBorrower, "draw", { borrower: borrower.publicKey(), amount: 100n * U, tenor: 86_400n, to: borrower.publicKey() });
  log("draw refused", undefined, cold);
  proof.facts.freeze_gate = cold;
  await call(fundMgr, "approve_holder", { holder: borrower.publicKey() }, "fund lifts the freeze");
  await call(fundMgr, "clawback_pledge", { lender: facId, borrower: borrower.publicKey(), amount: 100n * U }, "fund claws back 100 tMMF of the borrower's pledge through the facility");
  const pledged = new Map((await view(fac, "borrower", { borrower: borrower.publicKey() })).collateral as Iterable<[string, bigint]>).get(tmmf) ?? 0n;
  const held: bigint = await view(await client(tmmf, desk), "balance", { id: facId });
  if (pledged !== held) throw new Error(`books ${pledged} and balance ${held} disagree`);
  proof.facts.after_clawback = `pledged ${fmt(pledged, 4)} tMMF, facility holds ${fmt(held, 4)} tMMF`;
  log("the facility's books follow the clawback", undefined, proof.facts.after_clawback);

  section("12. Default: the borrower misses a maturity");
  const draw2: bigint = await call(facAsBorrower, "draw", { borrower: borrower.publicKey(), amount: 3_000n * U, tenor: 40n, to: payoutM }, "draw 3,000 USDC for 40 seconds");
  const d2 = await view(fac, "draw_info", { draw_id: draw2 });
  await waitUntil(d2.maturity, "draw 2 matures unpaid");
  const deadline: bigint = await call(fac, "margin_call", { borrower: borrower.publicKey() }, "anyone opens a margin call on the overdue borrower");
  log("liquidation refused during the cure window", undefined, await refused(fac, "liquidate", { borrower: borrower.publicKey() }));
  await waitUntil(deadline, "cure window");
  const claim: bigint = await call(fac, "liquidate", { borrower: borrower.publicKey() }, "seize the pledged tMMF into a lot");
  log("lenders' claim on the lot", undefined, `${fmt(claim, 4)} USDC`);

  section("13. Exit 1: Dutch auction to a holder the fund approved");
  await sleep(15_000);
  const facAsLiq = await client(facId, liquidator, "facility");
  const q = await view(facAsLiq, "quote_buy", { borrower: borrower.publicKey(), asset: tmmf, amount: 1_200n * U });
  const bought = await call(facAsLiq, "buy_collateral", { buyer: liquidator.publicKey(), borrower: borrower.publicKey(), asset: tmmf, amount: 1_200n * U, max_cost: (q.cost * 101n) / 100n }, "liquidator buys 1,200 tMMF", `quoted ${q.discount_bps / 100}% under NAV, max cost ${fmt((q.cost * 101n) / 100n)} USDC`);
  proof.facts.auction = `${fmt(bought.amount, 4)} tMMF for ${fmt(bought.cost, 4)} USDC at ${bought.discount_bps} bps discount`;
  log("auction fill", undefined, proof.facts.auction);

  section("14. Exit 2: redemption at NAV with the fund's transfer agent");
  const lot = await view(fac, "lot", { borrower: borrower.publicKey() });
  await waitUntil(lot.started + PARAMS.auction_duration, "auction window");
  const ticket: bigint = await call(fac, "redeem_collateral", { borrower: borrower.publicKey(), asset: tmmf, amount: 4_000n * U }, "facility redeems only what the debt still needs");
  const t = await view(fundMgr, "ticket", { ticket });
  await waitUntil(t.ready_at, "fund settlement delay");
  const got: bigint = await call(fac, "claim_redemption", { borrower: borrower.publicKey(), index: 0 }, "claim redemption proceeds");
  log("redemption paid", undefined, `${fmt(got, 4)} USDC`);
  const lot2 = await view(fac, "lot", { borrower: borrower.publicKey() });
  log("lot after recovery", undefined, `debt ${fmt(lot2.debt, 4)}, surplus ${fmt(lot2.surplus, 4)} USDC`);
  await call(fac, "resolve", { borrower: borrower.publicKey() }, "resolve: unsold tMMF and surplus go back to the borrower");

  section("15. Lender exit");
  const price = await view(fac, "share_price");
  const out: bigint = await call(facAsLender, "withdraw", { lender: lender.publicKey(), shares: lenderShares }, "lender withdraws every share");
  log("lender result", undefined, `deposited 8,000.00, withdrew ${fmt(out, 7)} USDC, share price ${fmt(price, 7)}`);

  const pool = await view(fac, "pool");
  proof.facts.final_pool = JSON.stringify(pool, (_, v) => (typeof v === "bigint" ? v.toString() : v));
  proof.facts.lender_out = fmt(out, 7);
  const seconds = Math.round((Date.now() - t0) / 1000);
  proof.facts.duration_seconds = String(seconds);
  proof.finished = new Date().toISOString();
  return { facility: facId, seconds, transactions: proof.steps.filter((s) => s.hash).length };
}
