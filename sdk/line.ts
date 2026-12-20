// A visitor's own credit line on the practice facility: open an account, get
// approved by the desk, pledge fund shares, draw, repay, lend. Used by the web
// app (app/src/Line.tsx) and by scripts/line.ts, with a local key or a wallet.
import { Address, Asset, Operation, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  NET,
  U,
  USDC,
  USDC_SAC,
  client,
  fund,
  invoke,
  muxedContract,
  reader,
  retry,
  sacTransfer,
  server,
  sleep,
  submit,
  view,
  type Ctr,
  type FacilityEvent,
  type Signer,
} from "./nostro.ts";

export type Deployment = {
  start_ledger: number;
  contracts: { facility: string; oracle: string; fund: string; tmmf: string; usdc: string };
  accounts: { desk: string; issuer: string; payout: string };
};

/** An application is a payment of 1 XLM to the desk with this memo. The fee pays the desk's transactions. */
export const APPLY_MEMO = "credit line";
const APPLY_FEE = "1";
/**
 * What a visitor can ask the fund's transfer agent to do to its own account,
 * as the issuer would: a payment of 0.1 XLM to the desk with one of these
 * memos. The agent signs the fund's own call, so the contracts stay the real
 * ones: only the request travels as a payment.
 */
export const ISSUER_MEMO = { freeze: "issuer freeze", unfreeze: "issuer unfreeze", clawback: "issuer clawback" } as const;
export type IssuerAct = keyof typeof ISSUER_MEMO;
const REQUEST_FEE = "0.1";
/** Shares one clawback request takes back, or what is pledged when less. */
export const CLAWBACK = 100n * U;
const SWAP_XLM = "2500";
/** Cash moved into the fund when the line opens, so the visitor has shares to pledge. */
const TREASURY = 3_000n * U;
const YEAR = 31_536_000n;

export type DrawState = { id: bigint; principal: bigint; interest: bigint; rate: bigint; last: number; maturity: number; w: string };
export type Lot = { debt: bigint; started: number; shares: bigint; pending: number; surplus: bigint };
export type LineState = {
  approved: boolean;
  cash: bigint;
  shares: bigint;
  pledged: bigint;
  limit: bigint;
  rate: bigint;
  /** Most debt the pledged shares support right now: the loan-to-value limit, cut to its after-hours share while the fund is closed. */
  borrowLimit: bigint;
  value: bigint;
  draws: DrawState[];
  callDeadline: number;
  defaulted: boolean;
  lot: Lot | null;
  poolShares: bigint;
  lent: bigint;
  free: bigint;
  nav: bigint;
  /** When the NAV was struck, in seconds. */
  navAt: number;
  /** Frozen by the fund: its SAC no longer authorizes this account. */
  frozen: boolean;
  marketOpen: boolean;
  /** Share of each limit lent while the fund is closed, in bps (0: none). */
  afterHours: number;
  paused: boolean;
};
export type Terms = { ltvBps: number; liqBps: number; maxTenor: number; grace: number; auction: number; maxPriceAge: number };

const B = (v: unknown) => BigInt(v as bigint);

/** Debt of a draw at `at` (seconds), accrued like the contract does. */
export const owed = (d: DrawState, at: number) => d.principal + d.interest + (d.principal * d.rate * BigInt(Math.max(0, Math.floor(at) - d.last))) / (10_000n * YEAR);
/** What to send to close a draw: the debt five minutes from now, so interest accrued on the way is covered. */
export const payoff = (d: DrawState, at: number) => owed(d, at + 300) + 1n;

export class Line {
  readonly address: string;
  private ctr: Promise<{ fac: Ctr; fund: Ctr; read: Ctr; oracle: Ctr }>;

  constructor(
    readonly dep: Deployment,
    readonly by: Signer,
  ) {
    this.address = by.publicKey();
    const c = dep.contracts;
    this.ctr = Promise.all([client(c.facility, by, "facility"), client(c.fund, by, "fund"), reader(c.facility, dep.accounts.desk, "facility"), reader(c.oracle, dep.accounts.desk, "oracle")]).then(
      ([fac, fund, read, oracle]) => ({ fac, fund, read, oracle }),
    );
  }

  private get tmmf() {
    return new Asset("TMMF", this.dep.accounts.issuer);
  }

  /** Apply to the desk. The first time, also get trustlines and test USDC. */
  apply(first: boolean) {
    const pay = Operation.payment({ destination: this.dep.accounts.desk, asset: Asset.native(), amount: APPLY_FEE });
    const setup = [
      Operation.changeTrust({ asset: USDC }),
      Operation.changeTrust({ asset: this.tmmf }),
      Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: SWAP_XLM, destination: this.address, destAsset: USDC, destMin: "1", path: [] }),
    ];
    return submit(this.by, first ? [...setup, pay] : [pay], "application", APPLY_MEMO);
  }

  /** Ask the fund's transfer agent to freeze this account, lift the freeze or claw back pledged shares. */
  askIssuer(act: IssuerAct) {
    return submit(this.by, [Operation.payment({ destination: this.dep.accounts.desk, asset: Asset.native(), amount: REQUEST_FEE })], `issuer ${act}`, ISSUER_MEMO[act]);
  }

  /** Wait until `done` holds for the line's state. */
  async until(done: (s: LineState) => boolean, timeoutMs = 90_000): Promise<LineState> {
    for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(2_000)) {
      const s = await this.state().catch(() => null);
      if (s && done(s)) return s;
    }
    throw new Error("the fund's transfer agent did not answer in time");
  }

  /** Wait until the desk has approved this account. */
  async approved(timeoutMs = 90_000) {
    const { read } = await this.ctr;
    for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(2_000)) {
      const b = await view(read, "borrower", { borrower: this.address });
      if (b?.active) return;
    }
    throw new Error("the desk did not answer in time");
  }

  /** Open the line from nothing. `onStage` gets each finished stage and its transaction, if any. */
  async open(onStage: (stage: number, hash?: string) => void = () => {}) {
    await fund(this.by);
    onStage(1);
    onStage(2, (await this.apply(true)).hash);
    await this.approved();
    onStage(3);
    const { cash } = await this.balances();
    const put = cash > TREASURY ? TREASURY : cash / 2n;
    const { fund: f } = await this.ctr;
    onStage(4, (await invoke(f, "subscribe", { investor: this.address, cash: put }, "buy fund shares")).hash);
  }

  async balances() {
    const of = async (a: Asset) => B((await retry(() => server.getAssetBalance(this.address, a))).balanceEntry?.amount ?? 0);
    const [cash, shares] = await Promise.all([of(USDC), of(this.tmmf)]);
    return { cash, shares };
  }

  async terms(): Promise<Terms> {
    const { read } = await this.ctr;
    const [p, c] = await Promise.all([view(read, "params"), view(read, "collateral_cfg", { asset: this.dep.contracts.tmmf })]);
    return { ltvBps: c.ltv_bps, liqBps: c.liq_bps, maxTenor: Number(p.max_tenor), grace: Number(p.grace_period), auction: Number(p.auction_duration), maxPriceAge: Number(p.max_price_age) };
  }

  async state(): Promise<LineState> {
    const { read, oracle, fund } = await this.ctr;
    const { tmmf, facility } = this.dep.contracts;
    const me = { borrower: this.address };
    const [bal, b, free, poolShares, nav, holder, marketOpen, afterHours, paused] = await Promise.all([
      this.balances(),
      view(read, "borrower", me),
      view(read, "free_liquidity"),
      view(read, "shares_of", { lender: this.address }),
      view(oracle, "lastprice", { asset: { tag: "Stellar", values: [tmmf] } }),
      view(fund, "is_holder", { holder: this.address }).catch(() => true),
      view(read, "market_open"),
      view(read, "after_hours"),
      view(read, "paused"),
    ]);
    const usable = BigInt(marketOpen ? 10_000 : Number(afterHours));
    const [p, lot, lent, draws] = await Promise.all([
      b && view(read, "position", me),
      b?.defaulted ? view(read, "lot", me) : null,
      B(poolShares) > 0n ? view(read, "preview_withdraw", { shares: poolShares }) : 0n,
      Promise.all(
        ((b?.draws ?? []) as bigint[]).map(async (id): Promise<DrawState | null> => {
          const d = await view(read, "draw_info", { draw_id: id });
          return d && { id: B(id), principal: B(d.principal), interest: B(d.interest), rate: B(d.rate_bps), last: Number(d.last), maturity: Number(d.maturity), w: muxedContract(facility, B(id)) };
        }),
      ),
    ]);
    const amount = (m: unknown) => ([...((m ?? []) as Iterable<[string, bigint]>)] as [string, bigint][]).reduce((a, [, v]) => a + B(v), 0n);
    return {
      ...bal,
      approved: Boolean(b?.active),
      pledged: amount(b?.collateral),
      limit: B(b?.limit ?? 0),
      rate: B(b?.rate_bps ?? 0),
      borrowLimit: (B(p?.borrow_limit ?? 0) * usable) / 10_000n,
      value: B(p?.collateral_value ?? 0),
      draws: draws.filter((d) => d !== null),
      callDeadline: Number(b?.call_deadline ?? 0),
      defaulted: Boolean(b?.defaulted),
      lot: lot && { debt: B(lot.debt), started: Number(lot.started), shares: amount(lot.collateral), pending: lot.pending.length, surplus: B(lot.surplus) },
      poolShares: B(poolShares),
      lent: B(lent),
      free: B(free),
      nav: B(nav?.price ?? 0),
      navAt: Number(nav?.timestamp ?? 0),
      frozen: b ? !holder : false,
      marketOpen: Boolean(marketOpen),
      afterHours: Number(afterHours),
      paused: Boolean(paused),
    };
  }

  // ---------------------------------------------------------- what the visitor can do

  async pledge(amount: bigint) {
    return invoke((await this.ctr).fac, "deposit_collateral", { borrower: this.address, asset: this.dep.contracts.tmmf, amount }, "pledge");
  }
  async takeBack(amount: bigint) {
    return invoke((await this.ctr).fac, "withdraw_collateral", { borrower: this.address, asset: this.dep.contracts.tmmf, amount }, "take shares back");
  }
  async draw(amount: bigint, tenor: number, to: string) {
    return invoke((await this.ctr).fac, "draw", { borrower: this.address, amount, tenor: BigInt(tenor), to }, "draw");
  }
  /** A plain USDC transfer to the draw's W address. The desk attributes it from `to_muxed_id`. */
  repay(d: DrawState, amount: bigint) {
    return sacTransfer(this.by, USDC_SAC, d.w, amount, "repay", undefined, true);
  }
  async lend(amount: bigint) {
    return invoke((await this.ctr).fac, "deposit", { lender: this.address, amount }, "lend");
  }
  async unlend(shares: bigint) {
    return invoke((await this.ctr).fac, "withdraw", { lender: this.address, shares }, "withdraw");
  }

  /** Everything the facility and the fund recorded about this account since `from`, newest first. */
  async history(from: number): Promise<FacilityEvent[]> {
    const me = new Address(this.address).toScVal().toXDR("base64");
    const latest = (await server.getLatestLedger()).sequence;
    const { events } = await server.getEvents({
      startLedger: Math.max(from, latest - 9_000),
      filters: [{ type: "contract", contractIds: [this.dep.contracts.facility, this.dep.contracts.fund], topics: [["*", me], ["*", me, "*"]] }],
      limit: 200,
    });
    return events
      .map((ev) => {
        const t = ev.topic.map((x) => scValToNative(x));
        return { name: String(t[0]), topics: t.slice(1), data: scValToNative(ev.value), txHash: ev.txHash, ledger: ev.ledger, at: ev.ledgerClosedAt };
      })
      .reverse();
  }
}

export type Request = { id: string; from: string; memo: string };

/** XLM payments to `desk` since `from` that carry a text memo, oldest first: applications and requests to the issuer. */
export async function requests(desk: string, from: number): Promise<Request[]> {
  const t = (v: xdr.ScVal) => v.toXDR("base64");
  const { events } = await server.getEvents({
    startLedger: from,
    filters: [{ type: "contract", contractIds: [Asset.native().contractId(NET.passphrase)], topics: [[t(xdr.ScVal.scvSymbol("transfer")), "*", t(new Address(desk).toScVal()), "*"]] }],
    limit: 1_000,
  });
  return events.flatMap((ev) => {
    const memo = scValToNative(ev.value)?.to_muxed_id;
    return typeof memo === "string" ? [{ id: ev.id, from: String(scValToNative(ev.topic[1])), memo }] : [];
  });
}

/** Accounts that applied to `desk` since `from`, oldest first. */
export async function applications(desk: string, from: number): Promise<string[]> {
  return (await requests(desk, from)).filter((r) => r.memo === APPLY_MEMO).map((r) => r.from);
}
