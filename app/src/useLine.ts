// The visitor's own credit line on the practice facility. The account is a
// testnet key kept in this browser, or the visitor's Freighter wallet.
import { Keypair } from "@stellar/stellar-sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import practice from "../../deployments/practice.json";
import { Line, payoff, type Deployment, type DrawState, type IssuerAct, type LineState, type Terms } from "../../sdk/line.ts";
import { Refused, server, txUrl, type FacilityEvent, type Wallet } from "../../sdk/nostro.ts";
import { NET, fmt } from "./data.ts"; // data.ts also sets the wasm loader

export const DEP = practice as Deployment;
const KEY = "nostro.line";

/** `since` is the ledger the line was opened at: its history starts there. */
type Saved = { secret?: string; wallet?: string; since: number };
export type Act = "apply" | "pledge" | "draw" | "repay" | "back" | "lend" | "unlend" | IssuerAct;
/** A request to the fund's transfer agent on its way: when it started and the visitor's own receipt. */
export type Asking = { act: IssuerAct; since: number; sent?: string };
export type Note = { act: Act; tone: "ok" | "refused" | "bad"; text: string; url?: string };

const load = (): Saved | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
};
const store = (s: Saved | null) => {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    // private mode: the line lasts as long as the tab
  }
};

const wallet = (address: string): Wallet => ({
  publicKey: () => address,
  signTransaction: async (xdr, opts) => (await import("@stellar/freighter-api")).signTransaction(xdr, opts),
});

async function connectFreighter(): Promise<string> {
  const api = await import("@stellar/freighter-api");
  if (!(await api.isConnected()).isConnected) throw new Error("Freighter was not found in this browser");
  const access = await api.requestAccess();
  if (access.error || !access.address) throw new Error(access.error?.message ?? "Freighter did not share an address");
  if ((await api.getNetworkDetails()).networkPassphrase !== NET.passphrase) throw new Error("Switch Freighter to Testnet, then try again");
  return access.address;
}

const lineOf = (s: Saved) => new Line(DEP, s.secret ? Keypair.fromSecret(s.secret) : wallet(s.wallet!));
const why = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 220);

/** What a refusal means for the visitor. */
function explain(e: Refused, s: LineState, t: Terms): string {
  switch (e.code) {
    case "OverLimit":
      return `the desk approved you for ${fmt(s.limit)} USDC in total.`;
    case "NotAuthorized":
      return "the fund froze your account, so fund shares cannot move to or from it. Lift the freeze first.";
    case "OverCollateralLimit":
      if (s.frozen) return "the fund froze your account, so your pledged shares no longer count toward credit. They still secure what you owe.";
      if (s.pledged === 0n) return "nothing is pledged yet, so there is nothing to lend against.";
      if (!s.marketOpen) return `the fund is closed today, so advances stop at ${(t.ltvBps * s.afterHours) / 1_000_000}% of the value of your pledged shares instead of ${t.ltvBps / 100}%.`;
      return `your debt would pass ${t.ltvBps / 100}% of the value of your pledged shares.`;
    case "InsufficientLiquidity":
      return `the pool has ${fmt(s.free)} USDC free right now.`;
    case "MarginCallActive":
    case "Overdue":
      return "an advance is overdue. Repay it first.";
    case "InDefault":
      return "your line is in default until the seized shares have covered the debt.";
    case "BorrowerInactive":
    case "UnknownBorrower":
      return "your line is closed. Apply again first.";
    case "BadTenor":
      return `an advance lasts ${t.maxTenor / 60} minutes at most here.`;
    case "TrustlineMissing":
    case "AccountMissing":
      return "this address has no USDC trustline on testnet, so it cannot receive the payout.";
    case "InsufficientBalance":
      return "your treasury does not hold that much.";
    case "PriceStale":
    case "PriceMissing":
      return "the fund's NAV is too old to lend against.";
    default:
      return `${e.code}.`;
  }
}

export function useLine() {
  const [line, setLine] = useState<Line | null>(null);
  const [state, setState] = useState<LineState | null>(null);
  const [terms, setTerms] = useState<Terms | null>(null);
  const [events, setEvents] = useState<FacilityEvent[]>([]);
  /** Stages finished while the line opens, with their transactions. Null when not opening. */
  const [stages, setStages] = useState<(string | undefined)[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Act | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const since = useRef(0);

  const refresh = useCallback(async (l: Line) => {
    const [s, h] = await Promise.all([l.state(), l.history(since.current).catch(() => null)]);
    setState(s);
    if (h) setEvents(h);
    return s;
  }, []);

  const enter = useCallback(
    async (l: Line, from: number) => {
      since.current = from;
      setTerms(await l.terms());
      await refresh(l);
      setLine(l);
    },
    [refresh],
  );

  // come back to the line this browser opened earlier
  useEffect(() => {
    const s = load();
    if (!s) return;
    const l = lineOf(s);
    setLine(l);
    enter(l, s.since).catch((e) => setError(why(e)));
  }, [enter]);

  useEffect(() => {
    if (!line) return;
    const t = setInterval(() => document.visibilityState === "visible" && refresh(line).catch(() => {}), 4_000);
    return () => clearInterval(t);
  }, [line, refresh]);

  const open = useCallback(
    async (withWallet: boolean) => {
      setError("");
      setNote(null);
      setStages([]);
      try {
        const address = withWallet ? await connectFreighter() : "";
        const from = (await server.getLatestLedger()).sequence;
        const s: Saved = withWallet ? { wallet: address, since: from } : { secret: Keypair.random().secret(), since: from };
        const l = lineOf(s);
        // a wallet that came earlier already has its line
        const known = withWallet && (await l.state().catch(() => null))?.approved;
        if (!known) await l.open((n, hash) => setStages((x) => Object.assign([...(x ?? [])], { [n - 1]: hash && txUrl(hash) })));
        store(s);
        await enter(l, from);
      } catch (e) {
        setError(why(e));
      }
      setStages(null);
    },
    [enter],
  );

  const reset = useCallback(() => {
    store(null);
    setLine(null);
    setState(null);
    setEvents([]);
    setNote(null);
    setError("");
  }, []);

  const act = async (name: Act, run: (l: Line, s: LineState) => Promise<{ hash: string; ms: number }>, done: string) => {
    if (!line || !state || !terms || busy) return;
    setBusy(name);
    setNote(null);
    try {
      const r = await run(line, state);
      await refresh(line).catch(() => {}); // the receipt and the new figures appear together
      setNote({ act: name, tone: "ok", text: `${done} in ${(r.ms / 1000).toFixed(1)} s`, url: txUrl(r.hash) });
    } catch (e) {
      setNote(e instanceof Refused ? { act: name, tone: "refused", text: explain(e, state, terms) } : { act: name, tone: "bad", text: why(e) });
    }
    setBusy(null);
  };

  /** Ask the fund's transfer agent to act on this account, then wait for the chain to show it. */
  const issuer = async (act: IssuerAct) => {
    if (!line || !state || busy) return;
    setBusy(act);
    setNote(null);
    const t0 = Date.now();
    setAsking({ act, since: t0 });
    const held = (s: LineState) => s.pledged + (s.lot?.shares ?? 0n);
    const before = state;
    let sent = false;
    try {
      const r = await line.askIssuer(act);
      sent = true;
      setAsking({ act, since: t0, sent: txUrl(r.hash) });
      const after = await line.until(act === "freeze" ? (s) => s.frozen : act === "unfreeze" ? (s) => !s.frozen : (s) => held(s) < held(before));
      const h = await line.history(since.current).catch(() => null);
      setState(after);
      if (h) setEvents(h);
      const agent = h?.find((e) => e.name === (act === "clawback" ? "issuer_clawback" : "holder_status"));
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      const text =
        act === "freeze"
          ? `Frozen by the fund in ${secs} s. Your shares still secure what you owe, but they unlock no new credit`
          : act === "unfreeze"
            ? `The fund lifted the freeze in ${secs} s. Your pledged shares count toward credit again`
            : `The fund clawed back ${fmt(held(before) - held(after))} tMMF in ${secs} s, and the facility took them off your pledge in the same transaction${after.callDeadline && !before.callDeadline ? ". What is left no longer covers your debt, so a margin call opened" : ""}`;
      setNote({ act, tone: "ok", text, url: agent && txUrl(agent.txHash) });
    } catch (e) {
      setNote({ act, tone: "bad", text: sent ? `${why(e)}. Your request stays on the ledger, and the agent acts on it as soon as it is back` : `The request was not sent: ${why(e)}` });
    }
    setAsking(null);
    setBusy(null);
  };

  return {
    line,
    state,
    terms,
    events,
    stages,
    error,
    busy,
    note,
    asking,
    issuer,
    open,
    reset,
    say: setNote,
    apply: () => act("apply", async (l) => {
      const r = await l.apply(false);
      await l.approved();
      return r;
    }, "Approved again"),
    pledge: (v: bigint) => act("pledge", (l) => l.pledge(v), `${fmt(v)} fund shares pledged`),
    draw: (v: bigint, tenor: number, to: string, who: string) => act("draw", (l) => l.draw(v, tenor, to), `${fmt(v)} USDC delivered to ${who}`),
    repay: (d: DrawState) => act("repay", (l) => l.repay(d, payoff(d, Date.now() / 1000)), "Transfer sent"),
    takeBack: (v: bigint) => act("back", (l) => l.takeBack(v), `${fmt(v)} fund shares back in your treasury`),
    lend: (v: bigint) => act("lend", (l) => l.lend(v), `${fmt(v)} USDC lent to the pool`),
    unlend: (shares: bigint) => act("unlend", (l) => l.unlend(shares), "Withdrawn from the pool"),
  };
}
export type LineApi = ReturnType<typeof useLine>;
