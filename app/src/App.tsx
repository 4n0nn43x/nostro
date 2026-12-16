import { useCallback, useEffect, useRef, useState } from "react";
import { onStep, type Step } from "../../sdk/nostro.ts";
import { runLifecycle } from "../../sdk/scenario.ts";
import { C, NET, dep, fmt, snapshot, type Snapshot } from "./data.ts";

const short = (a: string, n = 6) => `${a.slice(0, n)}…${a.slice(-4)}`;
const pct = (bps: bigint | number) => `${(Number(bps) / 100).toFixed(2)}%`;
const nav = (p: bigint) => (Number(p) / 1e8).toFixed(6);
const ago = (ts: number) => {
  const s = Math.max(0, Math.round(Date.now() / 1000 - ts));
  return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${(s / 3600).toFixed(1)} h ago`;
};
const until = (ts: number) => {
  const s = Math.round(ts - Date.now() / 1000);
  if (s <= 0) return "due";
  return s < 5400 ? `in ${Math.round(s / 60)} min` : s < 172_800 ? `in ${(s / 3600).toFixed(1)} h` : `in ${(s / 86400).toFixed(1)} d`;
};

function Link({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

function Figure({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="figure">
      <div className="figure-label">{label}</div>
      <div className="figure-value">{value}</div>
      {hint && <div className="figure-hint">{hint}</div>}
    </div>
  );
}

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="copy"
      onClick={() => {
        navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
      title={text}
    >
      {done ? "copied" : short(text, 8)}
    </button>
  );
}

const EVENT_LABEL: Record<string, string> = {
  deposited: "Lender deposit",
  withdrawn: "Lender withdrawal",
  withdraw_queued: "Withdrawal queued",
  withdraw_filled: "Withdrawal filled",
  borrower_set: "Borrower approved",
  collateral_moved: "Collateral moved",
  drawn: "Draw",
  repaid: "Repayment",
  rolled: "Roll",
  margin_called: "Margin call",
  cured: "Margin call cured",
  liquidated: "Liquidation",
  collateral_sold: "Auction fill",
  redemption_requested: "Redemption requested",
  recovered: "Recovery",
  lot_closed: "Lot closed",
  paused_set: "Pause switch",
};

function eventDetail(name: string, d: any): string {
  const m = (v: unknown) => fmt(BigInt(v as bigint));
  switch (name) {
    case "deposited":
    case "withdrawn":
      return `${m(d.amount)} USDC`;
    case "drawn":
      return `${m(d.amount)} USDC to ${short(String(d.to))}${d.to_muxed_id !== undefined && d.to_muxed_id !== null ? ` id ${d.to_muxed_id}` : ""}`;
    case "repaid":
      return `${m(BigInt(d.interest) + BigInt(d.principal))} USDC on draw ${d.draw_id}${d.inbound ? " via W address" : ""}${d.closed ? ", closed" : ""}`;
    case "collateral_moved":
      return `${m(d.amount)} tMMF`;
    case "collateral_sold":
      return `${m(d.amount)} tMMF for ${m(d.cost)} USDC`;
    case "liquidated":
      return `claim ${m(d.claim)} USDC`;
    case "margin_called":
      return d.overdue ? "overdue draw" : `debt ${m(d.debt)} > ${m(d.liq_value)}`;
    default:
      return "";
  }
}

function Dashboard() {
  const [s, setS] = useState<Snapshot | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => {
    snapshot()
      .then((x) => {
        setS(x);
        setErr("");
      })
      .catch((e) => setErr(String(e?.message ?? e)));
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [load]);

  if (!s) return <section className="panel">{err ? <p className="bad">Could not read testnet: {err}</p> : <p className="muted">Reading the facility on testnet…</p>}</section>;
  const p = s.pool;
  return (
    <>
      <section className="panel">
        <header className="panel-head">
          <h2>Lender pool</h2>
          <span className="muted">updated {ago(s.at / 1000)}</span>
        </header>
        <div className="figures">
          <Figure label="Lender assets" value={`${fmt(s.assets)} USDC`} hint={`${fmt(p.shares, 2)} shares`} />
          <Figure label="Free liquidity" value={`${fmt(s.free)} USDC`} />
          <Figure label="Utilization" value={pct(s.utilization)} />
          <Figure label="Share price" value={fmt(s.sharePrice, 7)} hint="USDC per share" />
          <Figure label="Outstanding" value={`${fmt(p.principal)} USDC`} hint={`+ ${fmt(p.interest, 4)} accrued`} />
          <Figure label="First-loss reserve" value={`${fmt(p.reserve, 4)} USDC`} hint={`${pct(Number(s.params.reserve_bps))} of interest`} />
          <Figure label="In default" value={`${fmt(p.in_default)} USDC`} hint={`losses to date ${fmt(p.losses)}`} />
        </div>
      </section>

      <section className="panel">
        <header className="panel-head">
          <h2>Collateral: tokenized money market fund (tMMF)</h2>
          <span className={s.marketOpen ? "pill ok" : "pill warn"}>{s.marketOpen ? "market open: new credit allowed" : "market closed: repayments only"}</span>
        </header>
        <div className="figures">
          <Figure label="NAV on the facility's oracle" value={s.nav ? nav(s.nav.price) : "none"} hint={s.nav ? `published ${ago(s.nav.timestamp)}` : ""} />
          <Figure label="USDY NAV, RedStone on mainnet" value={s.mainnetNav ? nav(s.mainnetNav.price) : "unavailable"} hint={s.mainnetNav ? `${ago(s.mainnetNav.timestamp)}` : ""} />
          <Figure label="Loan to value / liquidation" value="90% / 95%" hint="set per asset by the admin" />
          <Figure label="NAV freshness for new credit" value={`${Number(s.params.max_price_age) / 3600} h`} hint={`cure window ${Number(s.params.grace_period) / 3600} h`} />
        </div>
        <p className="note">
          Shares are a classic Stellar asset with AUTH_REQUIRED, AUTH_REVOCABLE and AUTH_CLAWBACK_ENABLED. Only holders the fund approved can receive them, so seized collateral can only be sold to approved buyers or redeemed with the fund. New credit follows the New York business calendar and the US bond market holidays stored on-chain.
        </p>
      </section>

      <section className="panel">
        <header className="panel-head">
          <h2>Borrowers</h2>
        </header>
        <table>
          <thead>
            <tr>
              <th>Borrower</th>
              <th className="num">Credit limit</th>
              <th className="num">Rate</th>
              <th className="num">Collateral value</th>
              <th className="num">Debt</th>
              <th className="num">Health</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {s.borrowers.map((b) => (
              <tr key={b.address}>
                <td>
                  <Link href={`${NET.explorer}/account/${b.address}`}>{short(b.address)}</Link>
                </td>
                <td className="num">{fmt(b.limit)}</td>
                <td className="num">{pct(b.rate)}</td>
                <td className="num">{fmt(b.value)}</td>
                <td className="num">{fmt(b.debt, 4)}</td>
                <td className="num">{b.debt === 0n ? "n/a" : pct(b.health)}</td>
                <td>
                  {b.defaulted ? <span className="pill bad">in default</span> : b.callDeadline ? <span className="pill warn">margin call, {until(b.callDeadline)}</span> : b.overdue ? <span className="pill warn">overdue</span> : <span className="pill ok">{b.active ? "in good standing" : "inactive"}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {s.borrowers.flatMap((b) => b.draws).length > 0 && (
          <>
            <h3>Open draws</h3>
            <table>
              <thead>
                <tr>
                  <th>Draw</th>
                  <th className="num">Principal</th>
                  <th className="num">Owed now</th>
                  <th className="num">APR</th>
                  <th>Matures</th>
                  <th>Repayment address (CAP-84)</th>
                </tr>
              </thead>
              <tbody>
                {s.borrowers.flatMap((b) =>
                  b.draws.map((d) => (
                    <tr key={String(d.id)}>
                      <td>#{String(d.id)}</td>
                      <td className="num">{fmt(d.principal)}</td>
                      <td className="num">{fmt(d.debt, 4)}</td>
                      <td className="num">{pct(d.rate)}</td>
                      <td>{until(d.maturity)}</td>
                      <td>
                        <Copy text={d.w} />
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
            <p className="note">Any USDC sent to a draw's W address lands in the facility with the draw number in the transfer event (to_muxed_id). The settlement agent attributes it to the draw, so a bank or anchor can repay with a plain transfer.</p>
          </>
        )}
      </section>

      <section className="panel">
        <header className="panel-head">
          <h2>Activity</h2>
          <Link href={`${NET.explorer}/contract/${C.facility}`}>facility on stellar.expert</Link>
        </header>
        <ul className="events">
          {s.events.length === 0 && <li className="muted">No events in the RPC window.</li>}
          {s.events.map((e, i) => (
            <li key={i}>
              <span className="ev-name">{EVENT_LABEL[e.name] ?? e.name}</span>
              <span className="ev-detail">{eventDetail(e.name, e.data)}</span>
              <Link href={`${NET.explorer}/tx/${e.txHash}`}>{new Date(e.at).toLocaleString()}</Link>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

type Line = Step | { section: string };

function Runner() {
  const [lines, setLines] = useState<Line[]>([]);
  const [state, setState] = useState<"idle" | "running" | "done" | "failed">("idle");
  const [summary, setSummary] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [lines]);

  const start = () => {
    setLines([]);
    setState("running");
    onStep((s) => setLines((l) => [...l, s]));
    runLifecycle()
      .then((r) => {
        setState("done");
        setSummary(`${r.transactions} transactions in ${r.seconds} s. Facility ${r.facility}`);
      })
      .catch((e) => {
        setState("failed");
        setSummary(String(e?.message ?? e));
      });
  };

  return (
    <section className="panel">
      <header className="panel-head">
        <h2>Run the whole lifecycle from this page</h2>
        <button className="primary" disabled={state === "running"} onClick={start}>
          {state === "running" ? "Running on testnet…" : state === "idle" ? "Start (about 6 minutes)" : "Run again"}
        </button>
      </header>
      <p className="note">
        Creates fresh testnet accounts, buys Circle testnet USDC on the Stellar DEX, issues a fund asset with issuer controls, deploys the three contracts, then plays a prefunded payout repaid through a W address, a holiday gate, a missed maturity, a margin call, a liquidation, an auction, a redemption at NAV and the lender's exit. Every line links to its transaction. No wallet needed: keys live in this tab only.
      </p>
      {lines.length > 0 && (
        <div className="log">
          {lines.map((l, i) =>
            "step" in l ? (
              <div key={i} className={l.step.startsWith("waiting") ? "log-wait" : "log-step"}>
                <span>{l.step}</span>
                {l.note && <span className="muted"> {l.note}</span>}
                {l.url && (
                  <>
                    {" "}
                    <Link href={l.url}>tx</Link>
                  </>
                )}
              </div>
            ) : (
              <div key={i} className="log-section">
                {l.section}
              </div>
            ),
          )}
          <div ref={end} />
        </div>
      )}
      {summary && <p className={state === "failed" ? "bad" : "good"}>{summary}</p>}
    </section>
  );
}

export function App() {
  return (
    <main>
      <header className="top">
        <div>
          <h1>Nostro</h1>
          <p className="tagline">Prefunding credit for payment companies, secured by their tokenized T-bill fund shares.</p>
        </div>
        <div className="top-right">
          <span className="pill">Stellar testnet</span>
          <Link href={`${NET.explorer}/contract/${C.facility}`}>facility {short(C.facility)}</Link>
          <span className="muted">deployed {new Date(dep.deployed).toLocaleDateString()}</span>
        </div>
      </header>
      <Dashboard />
      <Runner />
      <footer className="muted">
        Contracts: facility <Link href={`${NET.explorer}/contract/${C.facility}`}>{short(C.facility)}</Link> · fund <Link href={`${NET.explorer}/contract/${C.fund}`}>{short(C.fund)}</Link> · oracle <Link href={`${NET.explorer}/contract/${C.oracle}`}>{short(C.oracle)}</Link> · tMMF <Link href={`${NET.explorer}/contract/${C.tmmf}`}>{short(C.tmmf)}</Link>
      </footer>
    </main>
  );
}
