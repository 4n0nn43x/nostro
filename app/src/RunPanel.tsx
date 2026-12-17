import { useEffect, useState } from "react";
import { NET } from "./data.ts";
import { chapters, recorded, secondsLeft, txCount, type Run } from "./run.ts";
import { Check, Link, Receipt, dur, short } from "./ui.tsx";

const TOTAL_TX = txCount(recorded);
const label = (s: string) => (/^(nostro_|tMMF)/.test(s) ? s : s[0].toUpperCase() + s.slice(1));
const detail = (s: string) => (/^[CGMW][A-Z2-7]{50,}$/.test(s) ? short(s) : s);

function Status({ run }: { run: Run }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (run.state !== "running") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [run.state]);

  const contract = run.facility && <Link href={`${NET.explorer}/contract/${run.facility}`}>its facility contract</Link>;
  if (run.state === "recorded") {
    const day = new Date(run.started).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    return (
      <p className="run-status">
        Recorded on {day}: {TOTAL_TX} transactions in {dur((run.ended! - run.started) / 1000)}. Open a step to read its receipts, or see {contract}.
      </p>
    );
  }
  if (run.state === "done") {
    return (
      <p className="run-status done" role="status">
        <Check /> Your run is complete: {txCount(run)} transactions in {dur((run.ended! - run.started) / 1000)}. See {contract}.
      </p>
    );
  }
  if (run.state === "failed") {
    return (
      <p className="run-status failed" role="alert">
        The run stopped after {txCount(run)} transactions: {run.error}. Testnet or its faucet may be busy, so start it again.
      </p>
    );
  }
  const left = secondsLeft(run, now);
  const total = (recorded.ended! - recorded.started) / 1000;
  const last = run.steps[run.steps.length - 1];
  return (
    <div className="run-status">
      <p>
        {txCount(run)} of {TOTAL_TX} transactions, {left < 60 ? "less than a minute left" : `about ${Math.round(left / 60)} min left`}. Keep this tab open.
      </p>
      <div className="progress" role="progressbar" aria-label="Run progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((1 - left / total) * 100)}>
        <div style={{ transform: `scaleX(${1 - left / total})` }} />
      </div>
      <p className="muted" role="status">
        {last ? `Latest step: ${last.step}` : "Creating seven testnet accounts"}
      </p>
    </div>
  );
}

export function RunPanel({ run, start }: { run: Run; start: () => void }) {
  const list = chapters(run);
  const live = run.state === "running" || run.state === "failed";
  const active = live ? Math.max(0, list.findLastIndex((c) => c.steps.length > 0)) : run.state === "recorded" ? 1 : -1;
  return (
    <section id="run">
      <header className="section-head">
        <h2>A whole loan, from first deposit to recovery</h2>
        <button className="secondary" disabled={run.state === "running"} onClick={start}>
          {run.state === "running" ? "Running on testnet" : run.state === "recorded" ? "Run it on testnet" : "Run it again"}
        </button>
      </header>
      <Status run={run} />
      <ol className="chapters">
        {list.map((c, i) => {
          const state = !live || i < active ? "past" : i === active ? (run.state === "failed" ? "failed" : "now") : "next";
          return (
            <li key={c.title} className={state}>
              <details open={i === active}>
                <summary>
                  <span className="chapter-mark">{state === "past" && run.state !== "recorded" ? <Check /> : i + 1}</span>
                  <span className="chapter-title">
                    <strong>{c.title}</strong>
                    <span>{c.text}</span>
                  </span>
                  <span className="num">{c.steps.length > 0 && `${c.txs} ${c.txs === 1 ? "receipt" : "receipts"}`}</span>
                  <span className="num">{c.steps.length > 0 && dur(c.seconds)}</span>
                </summary>
                <ul className="steps">
                  {c.steps.map((s, j) => (
                    <li key={j}>
                      <span>{label(s.step)}</span>
                      <span className="muted">{s.note && detail(s.note)}</span>
                      <span className="num">{s.url && <Receipt url={s.url} />}</span>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
