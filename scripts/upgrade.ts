// Upgrade the live facilities in deployments/ to the contracts in artifacts/:
// upload the wasm if the network does not have it yet, then call each
// contract's admin-only `upgrade` with the desk key in .env. Storage stays as
// it is, so open draws, pledges and lender shares carry over. A contract that
// already runs the new code is left alone. Then each facility is set to lend
// AFTER_HOURS_BPS of every limit while the fund is closed, if it does not yet.
// Each upgrade is recorded in the deployment file.
//
//   npm run upgrade              both facilities and their funds
//   npm run upgrade -- practice  one of them
import { Keypair, hash } from "@stellar/stellar-sdk";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AFTER_HOURS_BPS, call, client, ensureWasm, onStep, proof, retry, server, setWasmLoader, view, type WasmName } from "../sdk/nostro.ts";
import { ROOT, loadEnv } from "./env.ts";

setWasmLoader(async (f) => readFileSync(join(ROOT, "artifacts", f)));
onStep((s) => "step" in s && console.log(`  ok  ${s.step}${s.note ? ` (${s.note})` : ""}${s.url ? `  ${s.url}` : ""}`));
loadEnv();

const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const FACILITIES = [
  { name: "testnet", desk: "NOSTRO_DESK_SECRET" },
  { name: "practice", desk: "NOSTRO_PRACTICE_DESK_SECRET" },
].filter((f) => !only.length || only.includes(f.name));

for (const f of FACILITIES) {
  const secret = process.env[f.desk];
  if (!secret) throw new Error(`${f.desk} missing from .env`);
  const desk = Keypair.fromSecret(secret);
  const file = join(ROOT, `deployments/${f.name}.json`);
  const dep = JSON.parse(readFileSync(file, "utf8"));
  console.log(`\n== ${f.name}`);
  const wasm: Record<string, string> = {};
  for (const name of ["facility", "fund"] as WasmName[]) {
    wasm[name] = await ensureWasm(desk, name);
    const id = dep.contracts[name];
    const running = Buffer.from(hash(await retry(() => server.getContractWasmByContractId(id)))).toString("hex");
    if (running === wasm[name]) {
      console.log(`  --  ${name} already runs ${wasm[name].slice(0, 16)}`);
      continue;
    }
    await call(await client(id, desk, name), "upgrade", { wasm_hash: Buffer.from(wasm[name], "hex") }, `upgrade ${name}`, `${running.slice(0, 16)} -> ${wasm[name].slice(0, 16)}`);
  }
  const fac = await client(dep.contracts.facility, desk, "facility");
  if (Number(await view(fac, "after_hours")) !== AFTER_HOURS_BPS) {
    await call(fac, "set_after_hours", { usable_bps: AFTER_HOURS_BPS }, "lend while the fund is closed", `${AFTER_HOURS_BPS / 100}% of each limit`);
  } else console.log(`  --  already lends ${AFTER_HOURS_BPS / 100}% of each limit while the fund is closed`);
  const steps = proof.steps.splice(0);
  if (steps.length) {
    dep.upgrades = [...(dep.upgrades ?? []), { at: new Date().toISOString(), wasm, steps }];
    writeFileSync(file, JSON.stringify(dep, null, 2) + "\n");
  }
}
