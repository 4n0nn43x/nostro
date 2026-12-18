// Backup NAV publisher, run by GitHub Actions every 30 minutes
// (.github/workflows/nav.yml). The keeper republishes the NAV every hour.
// When an oracle has gone two hours without it, this script publishes the
// live USDY NAV from RedStone with its own publisher key, so a keeper outage
// stops no credit. It then checks that each facility's NAV is fresh enough
// to lend, and exits with an error otherwise, which turns the badge red.
//
//   npm run nav                publish when due (NOSTRO_NAV_SECRET), then check;
//                              without the key it only checks
//   npm run nav -- --register  create the backup publisher key, fund it, allow
//                              it on both oracles with the desk keys in .env,
//                              and save it to .env as NOSTRO_NAV_SECRET
import { Keypair } from "@stellar/stellar-sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { call, client, fund, mirrorNav, nowSec, onStep, reader, setWasmLoader, view } from "../sdk/nostro.ts";
import { ROOT, loadEnv } from "./env.ts";

setWasmLoader(async (f) => readFileSync(join(ROOT, "artifacts", f)));
onStep((s) => "step" in s && console.log(`${s.step}${s.note ? ` (${s.note})` : ""}${s.url ? `  ${s.url}` : ""}`));
loadEnv();

/** Twice the keeper's hourly refresh: the backup steps in only when the keeper is down. */
const NAV_BACKUP = 2n * 3_600n;
const FACILITIES = [
  { name: "testnet", desk: "NOSTRO_DESK_SECRET" },
  { name: "practice", desk: "NOSTRO_PRACTICE_DESK_SECRET" },
];
const deployment = (name: string) => JSON.parse(readFileSync(join(ROOT, `deployments/${name}.json`), "utf8"));

if (process.argv.includes("--register")) {
  if (process.env.NOSTRO_NAV_SECRET) throw new Error("NOSTRO_NAV_SECRET is already set");
  const kp = Keypair.random();
  await fund(kp);
  for (const f of FACILITIES) {
    const secret = process.env[f.desk];
    if (!secret) throw new Error(`${f.desk} missing from .env`);
    const oracle = await client(deployment(f.name).contracts.oracle, Keypair.fromSecret(secret), "oracle");
    await call(oracle, "set_publisher", { publisher: kp.publicKey(), enabled: true }, "backup publisher allowed", f.name);
  }
  const env = join(ROOT, ".env");
  const text = existsSync(env) ? readFileSync(env, "utf8") : "";
  writeFileSync(env, `${text}${text && !text.endsWith("\n") ? "\n" : ""}NOSTRO_NAV_SECRET=${kp.secret()}\n`);
  console.log(`backup publisher ${kp.publicKey()} saved to .env. Hand it to the workflow with:`);
  console.log("  grep '^NOSTRO_NAV_SECRET=' .env | cut -d= -f2- | gh secret set NOSTRO_NAV_SECRET");
  process.exit(0);
}

const secret = process.env.NOSTRO_NAV_SECRET;
const publisher = secret ? Keypair.fromSecret(secret) : null;
if (!publisher) console.log("no NOSTRO_NAV_SECRET: checking only");
let fresh = true;
for (const f of FACILITIES) {
  const d = deployment(f.name);
  const C = d.contracts;
  if (publisher) await mirrorNav(await client(C.oracle, publisher, "oracle"), publisher.publicKey(), C.tmmf, NAV_BACKUP, false, `, ${f.name}, backup publisher`);
  const [fac, oracle] = await Promise.all([reader(C.facility, d.accounts.desk, "facility"), reader(C.oracle, d.accounts.desk, "oracle")]);
  const [last, prm, open] = await Promise.all([view(oracle, "lastprice", { asset: { tag: "Stellar", values: [C.tmmf] } }), view(fac, "params"), view(fac, "market_open")]);
  const age = last ? nowSec() - BigInt(last.timestamp) : null;
  const ok = age !== null && age <= BigInt(prm.max_price_age);
  console.log(`${f.name}: NAV ${last ? Number(last.price) / 1e8 : "missing"}, ${age ?? "-"} s old, ${ok ? "fresh" : "STALE"}, market ${open ? "open" : "closed"}`);
  fresh &&= ok;
}
if (!fresh) process.exit(1);
