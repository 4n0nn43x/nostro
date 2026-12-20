// State of a lifecycle run: the recorded proof until the visitor starts one.
import { useCallback, useEffect, useState } from "react";
import { onStep, type Step } from "../../sdk/nostro.ts";
import { runLifecycle } from "../../sdk/scenario.ts";
import proof from "../../proofs/testnet-run.json";

export type Run = { state: "recorded" | "running" | "done" | "failed"; steps: Step[]; started: number; ended?: number; facility?: string; error?: string };

export const recorded: Run = {
  state: "recorded",
  steps: proof.steps as Step[],
  started: Date.parse(proof.started),
  ended: Date.parse(proof.finished),
  facility: proof.contracts.facility,
};

/** `starts` is the first step of each chapter in sdk/scenario.ts. */
export const CHAPTERS = [
  { title: "Set up the parties and contracts", text: "Seven fresh accounts, USDC bought on the Stellar DEX, a fund share with issuer controls and three contracts", starts: /^/ },
  { title: "Advance a payout and get repaid", text: "2,500 USDC goes straight to the payout partner, then the settlement bank repays with a plain transfer and gets its overpayment back", starts: /^borrower pledges/ },
  { title: "Lend less on a fund holiday", text: "Seized shares would wait for the fund to reopen, so a holiday lends 80% of the usual limit: a large draw is refused, a smaller one pays out", starts: /^operator marks/ },
  { title: "Keep the fund in control", text: "The fund freezes the borrower and its shares stop counting toward credit; then it claws back part of the pledge, and the facility's books follow", starts: /^fund freezes/ },
  { title: "Miss a maturity", text: "Anyone can open a margin call, and the shares are seized only after the cure window", starts: /^draw 3,000/ },
  { title: "Auction shares to an approved holder", text: "The price falls with time, and the share itself rejects any buyer the fund has not approved", starts: /^liquidator buys/ },
  { title: "Redeem the rest at NAV", text: "The fund buys back only what the debt still needs, and unsold shares return to the borrower", starts: /auction window$|^facility redeems/ },
  { title: "Pay the lender out", text: "The lender withdraws every share after a default, with no loss", starts: /^lender withdraws/ },
];

export type Chapter = (typeof CHAPTERS)[number] & { steps: Step[]; txs: number; seconds: number };

export function chapters(run: Run): Chapter[] {
  const out: Chapter[] = CHAPTERS.map((c) => ({ ...c, steps: [], txs: 0, seconds: 0 }));
  let i = 0;
  let from = run.started;
  for (const s of run.steps) {
    if (CHAPTERS[i + 1]?.starts.test(s.step)) i++;
    const at = Date.parse(s.at);
    out[i].steps.push(s);
    out[i].txs += s.url ? 1 : 0;
    out[i].seconds += (at - from) / 1000;
    from = at;
  }
  return out;
}

export const txCount = (run: Run) => run.steps.filter((s) => s.url).length;
export const receipt = (prefix: string) => recorded.steps.find((s) => s.url && s.step.startsWith(prefix))!.url!;

/** Seconds left, read off the recorded run at the same step. */
export function secondsLeft(run: Run, now: number): number {
  const end = recorded.ended!;
  const at = (i: number) => (i < 0 ? recorded.started : i < recorded.steps.length ? Date.parse(recorded.steps[i].at) : end);
  const n = run.steps.length;
  const since = now - (n ? Date.parse(run.steps[n - 1].at) : run.started);
  return Math.max(end - at(n - 1) - since, end - at(n)) / 1000;
}

export function useRun() {
  const [run, setRun] = useState<Run>(recorded);
  const start = useCallback(() => {
    setRun({ state: "running", steps: [], started: Date.now() });
    onStep((s) => "step" in s && setRun((r) => ({ ...r, steps: [...r.steps, s as Step] })));
    runLifecycle().then(
      (r) => setRun((x) => ({ ...x, state: "done", ended: Date.now(), facility: r.facility })),
      (e) => setRun((x) => ({ ...x, state: "failed", ended: Date.now(), error: String(e?.message ?? e) })),
    );
  }, []);
  useEffect(() => {
    document.title = run.state === "running" ? "Running on testnet | Nostro" : run.state === "done" ? "Run complete | Nostro" : run.state === "failed" ? "Run stopped | Nostro" : "Nostro | Prefunding credit on Stellar";
  }, [run.state]);
  return { run, start };
}
