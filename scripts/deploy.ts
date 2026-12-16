// Deploy a long-lived Nostro facility on testnet with production parameters
// (36 h NAV freshness, 24 h cure window, New York business calendar with the
// US bond market holidays), seed it with a lender and a borrower carrying an
// open draw, and write the public addresses to deployments/testnet.json.
//
//   npm run deploy
//
// The desk key (admin, operator, settlement agent, NAV publisher, fund
// manager) is written to .env as NOSTRO_DESK_SECRET for the keeper. .env is
// git-ignored; nothing secret goes into deployments/.
import { Asset, AuthClawbackEnabledFlag, AuthRequiredFlag, AuthRevocableFlag, Keypair, Operation } from "@stellar/stellar-sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NET,
  U,
  USDC,
  USDC_SAC,
  call,
  classic,
  client,
  deploy,
  ensureWasm,
  fund,
  hostFn,
  muxedAccount,
  nowSec,
  onStep,
  proof,
  redstoneUsdy,
  section,
  server,
  setWasmLoader,
} from "../sdk/nostro.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
setWasmLoader(async (file) => {
  for (const dir of ["target/wasm32v1-none/release", "artifacts"]) {
    const p = join(ROOT, dir, file);
    if (existsSync(p)) return readFileSync(p);
  }
  throw new Error(`missing ${file}`);
});
onStep((s) => {
  if ("step" in s) console.log(`  ok  ${s.step}${s.note ? ` (${s.note})` : ""}${s.url ? `  ${s.url}` : ""}`);
  else console.log(`\n== ${s.section}`);
});

const HOUR = 3_600n;
const DAY = 86_400n;
const PARAMS = {
  max_price_age: 36n * HOUR,
  liq_price_age: 4n * DAY,
  max_tenor: 7n * DAY,
  grace_period: 24n * HOUR,
  reserve_bps: 1_000,
  auction_start_bps: 100,
  auction_max_bps: 500,
  auction_duration: 6n * HOUR,
};
/** New York, closed Saturday and Sunday. */
const CALENDAR = { closed_weekdays: 0b110_0000, utc_offset: -18_000n, open_from: 0, open_to: 86_400 };
/** US bond market holidays (SIFMA calendar), Dec 2026 to Dec 2027. */
const HOLIDAYS = [
  "2026-12-25", "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18",
  "2027-07-05", "2027-09-06", "2027-10-11", "2027-11-11", "2027-11-25", "2027-12-24",
].map((d) => Date.parse(`${d}T00:00:00Z`) / 86_400_000);

async function main() {
  const startLedger = (await server.getLatestLedger()).sequence;
  const desk = Keypair.random();
  const issuer = Keypair.random();
  const lender = Keypair.random();
  const borrower = Keypair.random();
  const payout = Keypair.random();
  section("Accounts");
  await Promise.all([desk, issuer, lender, borrower, payout].map(fund));
  const swap = (kp: Keypair, xlm: string) =>
    classic(kp, [
      Operation.changeTrust({ asset: USDC }),
      Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: xlm, destination: kp.publicKey(), destAsset: USDC, destMin: "1", path: [] }),
    ], "trustline + swap XLM->USDC");
  await Promise.all([swap(lender, "6000"), swap(borrower, "4000"), classic(payout, [Operation.changeTrust({ asset: USDC })], "payout trustline")]);

  section("Code");
  const wasm = { oracle: await ensureWasm(desk, "oracle"), fund: await ensureWasm(desk, "fund"), facility: await ensureWasm(desk, "facility") };

  section("Fund");
  await classic(issuer, [Operation.setOptions({ setFlags: (AuthRequiredFlag | AuthRevocableFlag | AuthClawbackEnabledFlag) as any })], "issuer flags");
  const TMMF = new Asset("TMMF", issuer.publicKey());
  const tmmf = TMMF.contractId(NET.passphrase);
  await hostFn(issuer, Operation.createStellarAssetContract({ asset: TMMF }), "tMMF SAC");
  const nav = await redstoneUsdy();
  const fundId = await deploy(desk, "fund", wasm.fund, { manager: desk.publicKey(), shares: tmmf, cash: USDC_SAC, nav: nav.price, settlement_delay: DAY });
  await call(await client(tmmf, issuer), "set_admin", { new_admin: fundId }, "SAC admin -> fund");

  section("Oracle");
  const oracleId = await deploy(desk, "oracle", wasm.oracle, { admin: desk.publicKey(), base: { tag: "Other", values: ["USD"] }, decimals: 8, resolution: 43_200 });
  const oracle = await client(oracleId, desk, "oracle");
  await call(oracle, "set_publisher", { publisher: desk.publicKey(), enabled: true }, "publisher");
  await call(oracle, "set_price", { publisher: desk.publicKey(), asset: { tag: "Stellar", values: [tmmf] }, price: nav.price, timestamp: nowSec() - 5n }, "NAV = USDY on mainnet");

  section("Facility");
  const facId = await deploy(desk, "facility", wasm.facility, {
    admin: desk.publicKey(), operator: desk.publicKey(), agent: desk.publicKey(),
    cash: USDC_SAC, oracle: oracleId, params: PARAMS, calendar: CALENDAR,
  });
  const fac = await client(facId, desk, "facility");
  await call(fac, "set_collateral", { asset: tmmf, ltv_bps: 9_000, liq_bps: 9_500, desk: fundId, enabled: true }, "list tMMF");
  await call(fac, "set_holidays", { days: HOLIDAYS, closed: true }, "US bond market holidays", `${HOLIDAYS.length} days`);

  section("Seed");
  const fm = await client(fundId, desk, "fund");
  await classic(borrower, [Operation.changeTrust({ asset: TMMF })], "borrower tMMF trustline");
  await call(fm, "approve_holder", { holder: facId }, "approve facility");
  await call(fm, "approve_holder", { holder: borrower.publicKey() }, "approve borrower");
  await call(await client(fundId, borrower, "fund"), "subscribe", { investor: borrower.publicKey(), cash: 5_000n * U }, "borrower subscribes 5,000 USDC");
  await call(fac, "set_borrower", { borrower: borrower.publicKey(), limit: 6_000n * U, rate_bps: 900, active: true }, "approve borrower");
  await call(await client(facId, lender, "facility"), "deposit", { lender: lender.publicKey(), amount: 10_000n * U }, "lender deposits 10,000 USDC");
  const fb = await client(facId, borrower, "facility");
  await call(fb, "deposit_collateral", { borrower: borrower.publicKey(), asset: tmmf, amount: 4_000n * U }, "pledge 4,000 tMMF");
  let draw = "";
  try {
    const id = await call(fb, "draw", { borrower: borrower.publicKey(), amount: 2_000n * U, tenor: 7n * DAY, to: muxedAccount(payout.publicKey(), 1n) }, "open draw, 7 days");
    draw = String(id);
  } catch (e) {
    console.log(`  --  no seed draw: ${(e as Error).message} (market closed now; the keeper or the app can draw later)`);
  }

  const dep = {
    network: "testnet",
    rpc: NET.rpcUrl,
    deployed: new Date().toISOString(),
    start_ledger: startLedger,
    contracts: { facility: facId, oracle: oracleId, fund: fundId, tmmf, usdc: USDC_SAC },
    accounts: { desk: desk.publicKey(), issuer: issuer.publicKey(), lender: lender.publicKey(), borrower: borrower.publicKey(), payout: payout.publicKey() },
    borrowers: [borrower.publicKey()],
    seed_draw: draw,
    params: Object.fromEntries(Object.entries(PARAMS).map(([k, v]) => [k, String(v)])),
    calendar: { ...CALENDAR, utc_offset: String(CALENDAR.utc_offset), holidays: HOLIDAYS },
    steps: proof.steps,
  };
  mkdirSync(join(ROOT, "deployments"), { recursive: true });
  writeFileSync(join(ROOT, "deployments/testnet.json"), JSON.stringify(dep, null, 2) + "\n");
  const env = join(ROOT, ".env");
  const keep = existsSync(env) ? readFileSync(env, "utf8").split("\n").filter((l) => l && !/^NOSTRO_(DESK|BORROWER|LENDER)_SECRET=/.test(l)) : [];
  keep.push(`NOSTRO_DESK_SECRET=${desk.secret()}`, `NOSTRO_BORROWER_SECRET=${borrower.secret()}`, `NOSTRO_LENDER_SECRET=${lender.secret()}`);
  writeFileSync(env, keep.join("\n") + "\n");
  console.log(`\nFacility ${NET.explorer}/contract/${facId}\nWrote deployments/testnet.json and .env (desk, borrower, lender keys).`);
}

main().catch((e) => {
  console.error("deploy failed:", e?.message ?? e);
  process.exit(1);
});
