import { useCallback, useEffect, useState } from "react";
import type { FacilityEvent } from "../../sdk/nostro.ts";
import { C, NET, fmt, snapshot, type BorrowerRow, type Snapshot } from "./data.ts";
import { Copy, Link, Meter, Receipt, ago, nav, pct, short, until } from "./ui.tsx";

export function useSnapshot() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    snapshot().then(
      (x) => {
        setSnap(x);
        setError("");
      },
      (e) => setError(String(e?.message ?? e)),
    );
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [load]);
  return { snap, error, load };
}

const EVENT_LABEL: Record<string, string> = {
  deposited: "Lender deposit",
  withdrawn: "Lender withdrawal",
  withdraw_queued: "Withdrawal queued",
  withdraw_filled: "Withdrawal filled",
  shares_transferred: "Lender shares transferred",
  borrower_set: "Borrower approved",
  collateral_moved: "Fund shares moved",
  drawn: "Draw",
  repaid: "Repayment",
  rolled: "Draw rolled",
  margin_called: "Margin call",
  cured: "Margin call cured",
  liquidated: "Shares seized",
  collateral_sold: "Auction fill",
  redemption_requested: "Redemption requested",
  recovered: "Recovery",
  lot_closed: "Default closed",
  inbound_settled: "Transfer settled",
  issuer_clawback: "Issuer clawback",
  paused_set: "Pause switch",
  holder_status: "Fund holder status",
  subscribed: "Fund shares bought",
};

function eventDetail(name: string, d: any): string {
  const m = (v: unknown) => fmt(BigInt(v as bigint));
  switch (name) {
    case "deposited":
    case "withdrawn":
      return `${m(d.amount)} USDC`;
    case "drawn":
      return `${m(d.amount)} USDC to ${short(String(d.to))}${d.to_muxed_id != null ? `, sub-account ${d.to_muxed_id}` : ""}`;
    case "repaid":
      return `${m(BigInt(d.interest) + BigInt(d.principal))} USDC on draw ${d.draw_id}${d.inbound ? " through its W address" : ""}${d.closed ? ", closed" : ""}`;
    case "borrower_set":
      return `limit ${m(d.limit)} USDC at ${pct(d.rate_bps)} a year`;
    case "collateral_moved":
      return BigInt(d.amount ?? d) < 0n ? `${m(-BigInt(d.amount ?? d))} tMMF taken back` : `${m(d.amount ?? d)} tMMF pledged`;
    case "redemption_requested":
      return `${m(d.amount)} tMMF at NAV`;
    case "recovered":
      return `${m(d.to_debt)} USDC repaid to lenders`;
    case "lot_closed":
      return BigInt(d.shortfall) === 0n ? "debt covered, unsold shares returned" : `${m(d.shortfall)} USDC short, ${m(d.reserve_cover)} from the reserve`;
    case "collateral_sold":
      return `${m(d.amount)} tMMF for ${m(d.cost)} USDC`;
    case "liquidated":
      return `${m(d.claim)} USDC owed to lenders`;
    case "inbound_settled":
      return BigInt(d.returned) > 0n ? `${m(d.paid)} USDC to draw ${d.draw_id}, ${m(d.returned)} USDC back to the sender` : `${m(d.paid)} USDC to draw ${d.draw_id}`;
    case "issuer_clawback":
      return `${m(d.amount ?? d)} tMMF taken back by the fund`;
    case "holder_status":
      return (d?.authorized ?? d) ? "approved by the fund" : "frozen by the fund";
    case "subscribed":
      return `${m(d.shares)} tMMF for ${m(d.cash)} USDC`;
    case "margin_called":
      return d.overdue ? "a draw is overdue" : `debt ${m(d.debt)} above ${m(d.liq_value)} USDC`;
    default:
      return "";
  }
}

/** Facility events with their receipts, newest first. */
export const Movements = ({ events, empty }: { events: FacilityEvent[]; empty: string }) => (
  <ul className="steps">
    {events.length === 0 && <li>{empty}</li>}
    {events.map((e, i) => (
      <li key={i}>
        <span>{EVENT_LABEL[e.name] ?? e.name}</span>
        <span className="muted">{eventDetail(e.name, e.data)}</span>
        <span className="num">
          <span className="muted">{ago(Date.parse(e.at) / 1000)}</span> <Receipt url={`${NET.explorer}/tx/${e.txHash}`} />
        </span>
      </li>
    ))}
  </ul>
);

/** What the position means: how far the fund can fall before a margin call. */
function Position({ b, s }: { b: BorrowerRow; s: Snapshot }) {
  const value = Number(b.value);
  const used = value ? Number(b.debt) / value : 0;
  const trigger = used / (s.liqBps / 10_000); // share of today's NAV at which debt meets the threshold
  const headline = b.defaulted
    ? "In default: its shares are being sold or redeemed"
    : b.callDeadline
      ? `Margin call open, shares can be seized ${until(b.callDeadline)}`
      : b.overdue
        ? "A draw is overdue, anyone can open a margin call"
        : b.debt === 0n
          ? "Nothing drawn"
          : `The fund's NAV can fall ${Math.floor((1 - trigger) * 100)}% before this loan gets a margin call`;
  const bad = b.defaulted || b.callDeadline > 0 || b.overdue;
  return (
    <article className="position">
      <h3 className={bad ? "bad" : undefined}>{headline}</h3>
      <Meter used={used} ltvBps={s.ltvBps} liqBps={s.liqBps} />
      <dl className="meter-key">
        <div>
          <dt>Owed</dt>
          <dd>{fmt(b.debt)} USDC</dd>
        </div>
        <div>
          <dt>Pledged fund shares</dt>
          <dd>{fmt(b.value)} USDC</dd>
        </div>
        <div>
          <dt>Borrowing stops at</dt>
          <dd>{pct(s.ltvBps, 0)}</dd>
        </div>
        <div>
          <dt>Margin call at</dt>
          <dd>
            {pct(s.liqBps, 0)}
            {s.nav && b.debt > 0n && ` or NAV ${((Number(s.nav.price) / 1e8) * trigger).toFixed(4)}`}
          </dd>
        </div>
      </dl>
      <p className="muted">
        Borrower <Link href={`${NET.explorer}/account/${b.address}`} mono>{short(b.address)}</Link>, approved for {fmt(b.limit)} USDC at {pct(b.rate)} a year
      </p>
    </article>
  );
}

export function Facility({ snap: s, error, load }: ReturnType<typeof useSnapshot>) {
  const draws = s?.borrowers.flatMap((b) => b.draws) ?? [];
  return (
    <section id="facility">
      <header className="section-head">
        <h2>The testnet facility right now</h2>
        <p className="muted">
          {s ? `Read from chain ${ago(s.at / 1000)}` : "Reading the chain"}, contract <Link href={`${NET.explorer}/contract/${C.facility}`} mono>{short(C.facility)}</Link>
        </p>
      </header>
      {error && (
        <p className="bad" role="alert">
          Testnet did not answer: {error}. <button className="text" onClick={load}>Try again</button>
        </p>
      )}
      {!s && !error && <div className="loading" aria-hidden="true" />}
      {s && (
        <>
          <div className="facility">
            <div>
              {s.borrowers.map((b) => (
                <Position key={b.address} b={b} s={s} />
              ))}
            </div>
            <dl className="ledger">
              <div>
                <dt>Lent out</dt>
                <dd>{fmt(s.pool.principal)} USDC</dd>
              </div>
              <div>
                <dt>Lenders can withdraw now</dt>
                <dd>{fmt(s.free)} USDC</dd>
              </div>
              <div>
                <dt>Lender share price</dt>
                <dd>{fmt(s.sharePrice, 7)} USDC</dd>
              </div>
              <div>
                <dt>First-loss reserve, {pct(Number(s.params.reserve_bps), 0)} of interest</dt>
                <dd>{fmt(s.pool.reserve)} USDC</dd>
              </div>
              <div>
                <dt>New credit</dt>
                <dd>
                  {s.marketOpen
                    ? "Open, the fund is trading"
                    : s.afterHours
                      ? `Fund closed: ${pct(s.afterHours, 0)} of each limit, ${pct((s.ltvBps * s.afterHours) / 10_000, 0)} of NAV, until it trades again`
                      : "Closed until the fund trades again"}
                </dd>
              </div>
              <div>
                <dt>Fund NAV, {s.nav ? `set ${ago(s.nav.timestamp)}` : "not set"}</dt>
                <dd>{s.nav ? nav(s.nav.price) : "None"}</dd>
              </div>
              <div>
                <dt>USDY NAV from RedStone on mainnet</dt>
                <dd>{s.mainnetNav ? nav(s.mainnetNav.price) : "No answer"}</dd>
              </div>
            </dl>
          </div>

          {draws.length > 0 && (
            <div className="block">
              <h3>Open draws</h3>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Draw</th>
                      <th className="num">Advanced</th>
                      <th className="num">Owed now</th>
                      <th className="num">Rate</th>
                      <th>Due</th>
                      <th>Repay by sending USDC to</th>
                    </tr>
                  </thead>
                  <tbody>
                    {draws.map((d) => (
                      <tr key={String(d.id)}>
                        <td>{String(d.id)}</td>
                        <td className="num">{fmt(d.principal)}</td>
                        <td className="num">{fmt(d.debt, 4)}</td>
                        <td className="num">{pct(d.rate)}</td>
                        <td>{until(d.maturity)}</td>
                        <td>
                          <Copy text={d.w} label={`repayment address of draw ${d.id}`} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="block">
            <h3>Latest movements</h3>
            <Movements events={s.events.slice(0, 8)} empty="No movement in the last week" />
          </div>
        </>
      )}
    </section>
  );
}
