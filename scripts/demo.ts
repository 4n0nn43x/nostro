// End-to-end run of Nostro on Stellar testnet. Every transaction is printed
// with an explorer link and saved to proofs/testnet-run.json.
//
//   npm run demo
//
// Needs only Node 22.12+ and internet access: accounts come from friendbot,
// USDC from the testnet DEX, wasm from artifacts/ (or target/ after a build).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NET, onStep, proof, setWasmLoader } from "../sdk/nostro.ts";
import { runLifecycle } from "../sdk/scenario.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

setWasmLoader(async (file) => {
  for (const dir of ["target/wasm32v1-none/release", "artifacts"]) {
    const p = join(ROOT, dir, file);
    if (existsSync(p)) return readFileSync(p);
  }
  throw new Error(`missing ${file}: run "make wasm" or keep artifacts/`);
});

onStep((s) => {
  if ("section" in s && !("step" in s)) console.log(`\n== ${s.section}`);
  else if ("step" in s) console.log(`  ${s.step.startsWith("waiting") ? ".." : "ok"}  ${s.step}${s.note ? ` (${s.note})` : ""}${s.url ? `  ${s.url}` : ""}`);
});

function save(file: string) {
  mkdirSync(join(ROOT, "proofs"), { recursive: true });
  writeFileSync(join(ROOT, "proofs", file), JSON.stringify(proof, null, 2) + "\n");
}

console.log("Nostro: prefunding credit for payment companies, secured by tokenized T-bill fund shares");
console.log(`network: Stellar testnet (${NET.rpcUrl})`);
runLifecycle()
  .then((r) => {
    save("testnet-run.json");
    console.log(`\nDone in ${r.seconds} s, ${r.transactions} transactions.`);
    console.log(`Facility: ${NET.explorer}/contract/${r.facility}`);
    console.log("Proof log: proofs/testnet-run.json");
  })
  .catch((e) => {
    console.error("\nfailed:", e?.message ?? e);
    save("testnet-run-failed.json");
    process.exit(1);
  });
