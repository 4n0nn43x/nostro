// Fees and confirmation times of every transaction in a proof log, as a
// markdown table: npm run measure [-- proofs/testnet-run.json]
import { readFileSync, writeFileSync } from "node:fs";
import { xdr } from "@stellar/stellar-sdk";
import { NET } from "../sdk/nostro.ts";

const file = process.argv[2] ?? "proofs/testnet-run.json";
const proof = JSON.parse(readFileSync(file, "utf8"));
const rows: string[] = [];
let total = 0n;
const times: number[] = [];
for (const s of proof.steps) {
  if (!s.hash) continue;
  const r = await fetch(NET.rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: { hash: s.hash } }),
  }).then((x) => x.json());
  const fee = r.result?.resultXdr ? BigInt(String(xdr.TransactionResult.fromXDR(r.result.resultXdr, "base64").feeCharged)) : 0n;
  total += fee;
  if (s.ms) times.push(s.ms);
  rows.push(`| ${s.step} | ${(Number(fee) / 1e7).toFixed(5)} | ${s.ms ? (s.ms / 1000).toFixed(1) : ""} | [tx](${s.url}) |`);
}
times.sort((a, b) => a - b);
const med = times.length ? times[Math.floor(times.length / 2)] / 1000 : 0;
const out = [
  `# Measured on testnet`,
  ``,
  `Run of ${proof.started} (${file}). Fees are what the network charged; time runs from submission to confirmed result, seen from the client.`,
  ``,
  `- transactions: ${rows.length}`,
  `- total fees: ${(Number(total) / 1e7).toFixed(4)} XLM`,
  ...(times.length ? [`- median confirmation: ${med.toFixed(1)} s, slowest ${(times[times.length - 1] / 1000).toFixed(1)} s`] : []),
  ``,
  `| Step | Fee (XLM) | Confirmed in (s) | |`,
  `|---|---:|---:|---|`,
  ...rows,
  ``,
].join("\n");
writeFileSync("docs/measurements.md", out);
console.log(out.split("\n").slice(0, 8).join("\n"));
