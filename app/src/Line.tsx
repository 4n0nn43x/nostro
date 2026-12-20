// Where the visitor is the remittance company: every button here is a
// transaction they sign on the practice facility.
import { Address } from "@stellar/stellar-sdk";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { CLAWBACK, owed, type LineState, type Terms } from "../../sdk/line.ts";
import { muxedAccount } from "../../sdk/nostro.ts";
import { NET, fmt } from "./data.ts";
import { Movements } from "./Facility.tsx";
import { Check, Copy, Cross, Link, Meter, Receipt, clock, nav, pct, short, span } from "./ui.tsx";
import { DEP, type Act, type Asking, type LineApi, type Note } from "./useLine.ts";

const UNIT = 10_000_000n;
const YEAR = 31_536_000;
const TENORS = [60, 300, 600];
const minutes = (s: number) => (s === 60 ? "1 minute" : `${s / 60} minutes`);
const plain = (v: bigint) => (Number(v / 100_000n) / 100).toFixed(2);

/** "1,234.5" to 7-decimal units, null when it is not an amount. */
function units(text: string): bigint | null {
  const m = text.replaceAll(",", "").trim().match(/^(\d+)(?:\.(\d{0,7})\d*)?$/);
  const v = m && BigInt(m[1]) * UNIT + BigInt((m[2] ?? "").padEnd(7, "0"));
  return v || null;
}

/** Seconds since `from`, ticking while it is set. */
function useElapsed(from: number | null) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (from === null) return;
    const i = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(i);
  }, [from]);
  return from === null ? 0 : Math.max(0, Math.floor((now - from) / 1000));
}

const STAGES = [
  { title: "Create a testnet account", text: "Funded by the Stellar test faucet" },
  { title: "Apply to the credit desk", text: "You buy test USDC and pay the desk 1 XLM with the memo “credit line”, in one transaction" },
  { title: "Get approved", text: "The fund registers you as a holder, then the desk sets your limit and rate on-chain" },
  { title: "Buy fund shares", text: "3,000 USDC of your treasury goes into the tokenized T-bill fund" },
];

function Opening({ done }: { done: (string | undefined)[] }) {
  const [start] = useState(Date.now);
  const elapsed = useElapsed(start);
  return (
    <>
      <p className="lede" aria-live="polite">
        About 30 seconds in all, {elapsed} s so far. Each stage is a real testnet transaction; you can leave this tab and come back.
      </p>
      <ol className="stages">
        {STAGES.map((s, i) => (
          <li key={s.title} className={i < done.length ? "past" : i === done.length ? "now" : "next"}>
            <span className="chapter-mark">{i < done.length ? <Check /> : i + 1}</span>
            <span className="chapter-title">
              <strong>{s.title}</strong>
              <span>{s.text}</span>
            </span>
            <span className="num">{done[i] && <Receipt url={done[i]} />}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

function Closed({ api }: { api: LineApi }) {
  return (
    <div className="closed">
      <div>
        <p className="lede">You are the remittance company. Opening a line gives you a testnet account, an approved limit of 2,500 USDC and a treasury of cash and fund shares. After that, you decide.</p>
        <div className="actions">
          <button className="primary" onClick={() => api.open(false)}>Open my credit line</button>
          <button className="secondary" onClick={() => api.open(true)}>Use my Freighter wallet</button>
        </div>
        <p className="caption">Takes less than a minute. Without a wallet, the test key stays in this browser.</p>
        {api.error && <p className="note bad" role="alert">The line did not open: {api.error}</p>}
      </div>
      <ul className="can-do">
        <li>Pledge fund shares and watch your credit limit appear</li>
        <li>Send USDC to a payout partner, or to your own address</li>
        <li>Ask for too much and let the contract refuse</li>
        <li>Repay with a plain transfer that names its own loan</li>
        <li>Play the fund issuer: freeze your own account or claw shares back, and watch the facility follow</li>
        <li>Or miss the due date and live the margin call, the seizure and the recovery</li>
      </ul>
    </div>
  );
}

/** Where the line stands, in one sentence, and the action that makes sense next. */
function situation(s: LineState, t: Terms, now: number, drew: boolean): { text: string; bad?: boolean; next?: Act } {
  if (s.lot) {
    const ends = s.lot.started + t.auction;
    if (s.lot.debt === 0n) return { text: "The debt is covered. Your unsold shares are on their way back", bad: true };
    if (s.lot.pending) return { text: "Nobody bought at auction, so the fund is redeeming at NAV what the debt needs", bad: true };
    if (now < ends) return { text: `Shares seized. Holders the fund approved can buy them below NAV for ${clock(ends - now)}`, bad: true };
    return { text: "The auction is over, the rest goes to the fund for redemption", bad: true };
  }
  if (s.callDeadline) return now < s.callDeadline ? { text: `Margin call: repay within ${clock(s.callDeadline - now)} or your shares are seized`, bad: true, next: "repay" } : { text: "Time is up, your shares are being seized", bad: true };
  if (!s.approved) return { text: "Default closed. The shares the debt did not need are back in your treasury", next: "apply" };
  const due = Math.min(...s.draws.map((d) => d.maturity));
  if (s.draws.length) {
    if (due <= now) return { text: "Your advance is overdue, the desk is opening a margin call", bad: true, next: "repay" };
    return { text: `The payout is made. You owe ${fmt(s.draws.reduce((a, d) => a + owed(d, now), 0n))} USDC, due in ${clock(due - now)}`, next: "repay" };
  }
  if (s.frozen) return { text: "The fund froze your account: your pledged shares unlock no credit until it lifts the freeze", bad: true };
  if (s.pledged === 0n) return { text: s.shares ? "Pledge fund shares to unlock your credit" : "Your treasury holds no fund shares", next: "pledge" };
  return { text: `You can draw up to ${fmt(room(s))} USDC`, next: drew ? "back" : "draw" };
}

const least = (...v: bigint[]) => v.reduce((a, b) => (a < b ? a : b));
/** Credit left: the desk's limit, the pledged shares and the pool all cap it. */
function room(s: LineState) {
  const debt = s.draws.reduce((a, d) => a + d.principal + d.interest, 0n);
  const left = least(s.limit - debt, s.borrowLimit - debt, s.free);
  return left > 0n ? left : 0n;
}

function Outcome({ note, acts, children }: { note: Note | null; acts: Act[]; children?: ReactNode }) {
  if (!note || !acts.includes(note.act)) return null;
  return (
    <p className={`note ${note.tone}`} role="status">
      {note.tone === "ok" && <Check />}
      <span>
        {note.tone === "refused" && <strong>Refused by the contract: </strong>}
        {note.text}
        {note.url && (
          <>
            , receipt <Receipt url={note.url} />
          </>
        )}
        {note.tone === "ok" && children}
      </span>
    </p>
  );
}

function Amount({ label, unit, value, set }: { label: string; unit: string; value: string; set: (v: string) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <span className="amount">
        <input inputMode="decimal" autoComplete="off" value={value} onChange={(e) => set(e.target.value)} />
        <i>{unit}</i>
      </span>
    </label>
  );
}

/** One thing the visitor can do: what it changes, its fields, its button, its outcome. */
function Action({ title, text, next, busy, button, onSubmit, children, after }: { title: string; text: ReactNode; next: boolean; busy: boolean | "other"; button: string; onSubmit: () => void; children?: ReactNode; after?: ReactNode }) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <form className={next ? "act next" : "act"} onSubmit={submit}>
      <h3>{title}</h3>
      <p>{text}</p>
      <div className="act-row">
        {children}
        <button className={next ? "primary" : "secondary"} disabled={Boolean(busy)}>
          {busy === true ? "Confirming" : button}
        </button>
      </div>
      {after}
    </form>
  );
}

type Guard = { ok: boolean; title: string; text: string };

/** What the contract checks before it lends, read from the chain, in the visitor's terms. */
function guards(s: LineState, t: Terms, now: number, debt: bigint): Guard[] {
  const age = now - s.navAt;
  const cushion = debt > 0n && s.value > 0n ? 1 - Number(debt) / ((Number(s.value) * t.liqBps) / 10_000) : 1;
  return [
    s.navAt > 0 && age < t.maxPriceAge
      ? { ok: true, title: "The fund's price is fresh", text: `NAV ${nav(s.nav)}, struck ${span(age)} ago from RedStone. Advances need one under ${span(t.maxPriceAge)} old.` }
      : { ok: false, title: "The fund's price is too old", text: `Advances need a NAV under ${span(t.maxPriceAge)} old. Repayments still go through.` },
    s.marketOpen
      ? { ok: true, title: "The fund redeems today", text: "Its shares can be sold back at NAV, so they can back new credit." }
      : s.afterHours
        ? { ok: true, title: "The fund is closed today, credit stays open", text: `Weekend or bond-market holiday: seized shares would wait for the fund to reopen, so advances use ${pct(s.afterHours, 0)} of your limit, ${pct((t.ltvBps * s.afterHours) / 10_000, 0)} of NAV, until it does.` }
        : { ok: false, title: "The fund is closed today", text: "Weekend or bond-market holiday: no new advances, repayments still go through." },
    s.paused
      ? { ok: false, title: "The facility is paused", text: "No new advances until its admin resumes it. Repayments still go through." }
      : { ok: true, title: "The facility is running", text: "Its admin can pause new credit, never move your shares or your cash." },
    s.frozen
      ? { ok: false, title: "The fund froze your account", text: "Your shares still secure what you owe, but they unlock no new credit." }
      : { ok: true, title: "The fund approves your account", text: "Only holders the fund approves can own its shares, and yours count toward credit." },
    s.callDeadline
      ? { ok: false, title: "A margin call is open", text: "Repay before the countdown ends, or your pledged shares are seized." }
      : debt === 0n
        ? { ok: true, title: "Nothing owed", text: `A margin call opens only if your debt passes ${pct(t.liqBps, 0)} of your pledged shares' value.` }
        : { ok: cushion > 0, title: `The NAV can fall ${(Math.max(0, cushion) * 100).toFixed(1)}% before a margin call`, text: `Borrowing stops at ${pct(t.ltvBps, 0)} of your shares' value, a margin call opens at ${pct(t.liqBps, 0)}.` },
    s.free > 0n
      ? { ok: true, title: "The pool has cash to lend", text: `${fmt(s.free)} USDC free right now.` }
      : { ok: false, title: "The pool is fully lent", text: "New advances wait for repayments." },
  ];
}

function Guards({ s, t, now, debt }: { s: LineState; t: Terms; now: number; debt: bigint }) {
  return (
    <div className="guards">
      <h3>What the contract checks before it lends</h3>
      <ul>
        {guards(s, t, now, debt).map((g) => (
          <li key={g.title} className={g.ok ? "ok" : "bad"}>
            {g.ok ? <Check /> : <Cross />}
            <span>
              <strong>{g.title}</strong>
              <span>{g.text}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="caption">Read from testnet every few seconds. Each line is a rule in the facility's code: when one turns red, the contract refuses new advances by itself.</p>
    </div>
  );
}

const ASKED: Record<Asking["act"], string> = { freeze: "freeze your account", unfreeze: "lift the freeze", clawback: "claw back pledged shares" };

/** The visitor plays the fund issuer on its own account, through the fund's transfer agent. */
function Issuer({ api, s }: { api: LineApi; s: LineState }) {
  const { asking, busy, note } = api;
  const elapsed = useElapsed(asking?.since ?? null);
  const held = s.pledged + (s.lot?.shares ?? 0n);
  const take = held < CLAWBACK ? held : CLAWBACK;
  return (
    <div className="act">
      <h3>Play the fund issuer</h3>
      <p>A regulated fund can freeze any holder and claw its shares back, even shares pledged here. Ask the fund's transfer agent to do it to your account, then try to draw or take shares back.</p>
      <div className="act-row">
        <button type="button" className="secondary" disabled={Boolean(busy)} onClick={() => api.issuer(s.frozen ? "unfreeze" : "freeze")}>
          {busy === "freeze" || busy === "unfreeze" ? "Asking the fund" : s.frozen ? "Lift the freeze" : "Freeze my account"}
        </button>
        <button type="button" className="secondary" disabled={Boolean(busy) || take === 0n} onClick={() => api.issuer("clawback")}>
          {busy === "clawback" ? "Asking the fund" : take ? `Claw back ${fmt(take)} tMMF` : "Claw back: nothing pledged"}
        </button>
      </div>
      {asking && (
        <ol className="stages small" aria-live="polite">
          <li className={asking.sent ? "past" : "now"}>
            <span className="chapter-mark">{asking.sent ? <Check /> : 1}</span>
            <span className="chapter-title">
              <strong>You ask the fund to {ASKED[asking.act]}</strong>
              <span>A 0.1 XLM payment to the desk, with the request as its memo</span>
            </span>
            <span className="num">{asking.sent && <Receipt url={asking.sent} />}</span>
          </li>
          <li className={asking.sent ? "now" : "next"}>
            <span className="chapter-mark">2</span>
            <span className="chapter-title">
              <strong>The transfer agent signs the fund's call</strong>
              <span>{asking.act === "clawback" ? "The facility takes the shares off your pledge in the same transaction" : "The fund changes your status on the share itself"}</span>
            </span>
            <span className="num muted">{elapsed} s</span>
          </li>
        </ol>
      )}
      <Outcome note={note} acts={["freeze", "unfreeze", "clawback"]} />
      <p className="caption">The agent usually answers within 10 to 25 seconds. A freeze can be lifted; a clawback is final, like the real thing.</p>
    </div>
  );
}

function Workspace({ api, s, t }: { api: LineApi; s: LineState; t: Terms }) {
  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now() / 1000), 1_000);
    return () => clearInterval(i);
  }, []);
  // null: follow what the visitor holds, until they type an amount
  const [pledge, setPledge] = useState<string | null>(null);
  const pledgeValue = pledge ?? plain(s.shares);
  const [amount, setAmount] = useState("1000");
  const [tenor, setTenor] = useState(300);
  const [dest, setDest] = useState<"partner" | "other">("partner");
  const [other, setOther] = useState("");
  const [back, setBack] = useState<string | null>(null);
  const [lend, setLend] = useState("500");
  const [paying, setPaying] = useState<bigint | null>(null); // the advance being repaid

  const { busy, note, say } = api;
  const drew = api.events.some((e) => e.name === "drawn");
  const at = situation(s, t, now, drew);
  const debt = s.draws.reduce((a, d) => a + owed(d, now), 0n);
  const used = s.value ? Number(debt) / Number(s.value) : 0;
  const is = (a: Act) => (busy === a ? true : busy ? "other" : false);
  const partner = muxedAccount(DEP.accounts.payout, BigInt(parseInt(api.line!.address.slice(-4), 36)));
  const unlocks = (v: bigint | null) => ((v ?? 0n) * s.nav * BigInt(t.ltvBps)) / 1_000_000_000_000n;
  // shares the debt does not need, with a hair of margin for interest on the way
  const spare = s.draws.length ? s.pledged - (s.pledged * ((debt * 10_001n) / 10_000n)) / (s.borrowLimit || 1n) : s.pledged;
  const backValue = back ?? plain(spare > 0n ? spare : 0n);

  /** Check an amount here when the answer is the visitor's own balance, not a rule of the contract. */
  const read = (act: Act, text: string, have?: bigint, unit = "USDC") => {
    // the prefilled figure is rounded down to cents: it means everything
    const v = have && text === plain(have) ? have : units(text);
    if (!v) say({ act, tone: "bad", text: "Enter an amount above zero" });
    else if (have !== undefined && v > have) say({ act, tone: "bad", text: `You hold ${fmt(have)} ${unit}` });
    else return v;
    return null;
  };
  const askFor = (text: string) => {
    const v = read("draw", text);
    let to = partner;
    if (dest === "other") {
      try {
        Address.fromString((to = other.trim()));
      } catch {
        return say({ act: "draw", tone: "bad", text: "Enter a Stellar address that starts with G, M, C or W" });
      }
    }
    if (v) api.draw(v, tenor, to, dest === "partner" ? "the payout partner" : short(to));
  };
  const drawing = units(amount) ?? 0n;

  return (
    <>
      <div className="desk">
        <div className="standing">
          <p className={at.bad ? "headline bad" : "headline"} role="status">{at.text}</p>
          <Meter used={used} ltvBps={t.ltvBps} liqBps={t.liqBps} />
          <dl className="ledger">
            <div><dt>Cash in your treasury</dt><dd>{fmt(s.cash)} USDC</dd></div>
            <div><dt>Fund shares in your treasury</dt><dd>{fmt(s.shares)} tMMF</dd></div>
            <div><dt>Fund shares pledged</dt><dd>{fmt(s.pledged)} tMMF</dd></div>
            <div><dt>You owe</dt><dd>{debt ? fmt(debt, 5) : "0.00"} USDC</dd></div>
            <div><dt>You can still draw</dt><dd>{fmt(s.approved && !s.callDeadline ? room(s) : 0n)} USDC</dd></div>
            {s.lent > 0n && <div><dt>You lent to the pool</dt><dd>{fmt(s.lent, 5)} USDC</dd></div>}
          </dl>
          <Guards s={s} t={t} now={now} debt={debt} />
        </div>

        <div className="acts">
          {!s.approved && !s.lot && (
            <Action title="Apply again" text="A default closes the line. The desk reopens it when you apply again with 1 XLM." next busy={is("apply")} button="Apply again" onSubmit={api.apply} />
          )}
          <Outcome note={note} acts={["apply"]} />

          {s.draws.map((d, i) => (
            <Action
              key={String(d.id)}
              title={`Repay advance ${d.id}`}
              text={
                <>
                  Send USDC to <Copy text={d.w} label={`repayment address of advance ${d.id}`} /> from any wallet or bank. The address is the loan number, so the transfer needs no message, and anything above the debt comes back. Or wait {d.maturity > now ? clock(d.maturity - now) : "a little longer"} and see what a missed date costs.
                </>
              }
              next={at.next === "repay" && i === 0}
              busy={busy === "repay" && paying !== d.id ? "other" : is("repay")}
              button={`Repay ${fmt(owed(d, now))} USDC`}
              onSubmit={() => {
                if (owed(d, now) > s.cash) return say({ act: "repay", tone: "bad", text: `You hold ${fmt(s.cash)} USDC` });
                setPaying(d.id);
                api.repay(d);
              }}
            />
          ))}
          <Outcome note={note} acts={["repay"]}>{s.draws.length ? ". The desk is reading the loan number from the transfer" : ". The desk read the loan number and closed the advance"}</Outcome>

          {s.shares > 0n && !s.lot && s.approved && (
            <Action
              title="Pledge fund shares"
              text={`Unlocks ${fmt(unlocks(units(pledgeValue)))} USDC of credit at ${pct(t.ltvBps, 0)} of the fund's NAV. You keep the yield.`}
              next={at.next === "pledge"}
              busy={is("pledge")}
              button="Pledge"
              onSubmit={() => {
                const v = read("pledge", pledgeValue, s.shares, "tMMF");
                if (v) api.pledge(v).then(() => setPledge(null));
              }}
            >
              <Amount label="Fund shares" unit="tMMF" value={pledgeValue} set={setPledge} />
            </Action>
          )}
          <Outcome note={note} acts={["pledge"]} />

          {s.approved && !s.lot && (
            <Action
              title="Draw USDC for a payout"
              text={
                <>
                  {pct(s.rate, 0)} a year, charged by the second: {((Number(drawing) / 1e7) * (Number(s.rate) / 1e4) * (tenor / YEAR)).toFixed(4)} USDC until the due date.{" "}
                  <button type="button" className="text" disabled={Boolean(busy)} onClick={() => (setAmount("10000"), askFor("10000"))}>
                    Ask for 10,000 and get refused
                  </button>
                </>
              }
              next={at.next === "draw"}
              busy={is("draw")}
              button="Draw"
              onSubmit={() => askFor(amount)}
              after={<Outcome note={note} acts={["draw"]} />}
            >
              <Amount label="Amount" unit="USDC" value={amount} set={setAmount} />
              <label className="field">
                <span>Due in</span>
                <select value={tenor} onChange={(e) => setTenor(+e.target.value)}>
                  {TENORS.map((x) => <option key={x} value={x}>{minutes(x)}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Pay to</span>
                <select value={dest} onChange={(e) => setDest(e.target.value as typeof dest)}>
                  <option value="partner">Payout partner</option>
                  <option value="other">Another address</option>
                </select>
              </label>
              {dest === "other" && (
                <label className="field wide">
                  <span>Stellar address with a USDC trustline</span>
                  <input className="mono" spellCheck={false} autoComplete="off" value={other} onChange={(e) => setOther(e.target.value)} placeholder="G, M, C or W address" />
                </label>
              )}
            </Action>
          )}

          {s.pledged > 0n && !s.callDeadline && (
            <Action
              title="Take shares back"
              text={s.frozen ? "The fund froze your account, so the share itself refuses to move to you. Try it." : s.draws.length ? "Only what your debt does not need. Try all of them and the contract refuses." : "Nothing is owed, so every pledged share can leave."}
              next={at.next === "back"}
              busy={is("back")}
              button="Take back"
              onSubmit={() => {
                const v = read("back", backValue, s.pledged, "pledged tMMF");
                if (v) api.takeBack(v).then(() => setBack(null));
              }}
            >
              <Amount label="Fund shares" unit="tMMF" value={backValue} set={setBack} />
            </Action>
          )}
          <Outcome note={note} acts={["back"]} />

          {s.approved && <Issuer api={api} s={s} />}

          <Action
            title="Or be the lender"
            text={`Borrowers' interest goes to the pool's lenders, after a 10% first-loss reserve. ${fmt(s.free)} USDC is free to withdraw now.`}
            next={false}
            busy={is("lend")}
            button="Lend"
            onSubmit={() => {
              const v = read("lend", lend, s.cash);
              if (v) api.lend(v);
            }}
            after={<Outcome note={note} acts={["lend", "unlend"]} />}
          >
            <Amount label="Amount" unit="USDC" value={lend} set={setLend} />
            {s.lent > 0n && (
              <button type="button" className="secondary" disabled={Boolean(busy)} onClick={() => api.unlend(s.poolShares)}>
                {busy === "unlend" ? "Confirming" : `Withdraw ${fmt(s.lent)}`}
              </button>
            )}
          </Action>
        </div>
      </div>

      <div className="block">
        <h3>What the chain recorded on your line</h3>
        <Movements events={api.events} empty="Nothing yet" />
      </div>
    </>
  );
}

export function YourLine({ api }: { api: LineApi }) {
  const { line, state, terms, stages } = api;
  return (
    <section id="line">
      <header className="section-head">
        <h2>{line ? "Your credit line" : stages ? "Opening your credit line" : "Open a credit line and use it"}</h2>
        {line && (
          <p className="muted">
            Testnet account <Link href={`${NET.explorer}/account/${line.address}`} mono>{short(line.address)}</Link>, <button className="text" onClick={api.reset}>close it and start over</button>
          </p>
        )}
      </header>
      {stages ? <Opening done={stages} /> : line ? state && terms ? <Workspace key={line.address} api={api} s={state} t={terms} /> : api.error ? <p className="note bad" role="alert">Testnet did not answer: {api.error}. Reload the page to try again.</p> : <div className="loading" aria-hidden="true" /> : <Closed api={api} />}
      <p className="caption">
        Lines open on the <Link href={`${NET.explorer}/contract/${DEP.contracts.facility}`}>practice facility</Link>: the contracts of the live facility below on a faster clock, with advances of 1 to 10 minutes, a 1-minute margin call and no closing days.
      </p>
    </section>
  );
}
