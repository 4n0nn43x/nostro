// Reads the live state of the shared testnet deployment.
import dep from "../../deployments/testnet.json";
import {
  NET,
  facilityEvents,
  fmt,
  muxedContract,
  reader,
  redstoneUsdy,
  server,
  setWasmLoader,
  view,
  type FacilityEvent,
} from "../../sdk/nostro.ts";

setWasmLoader(async (file) => new Uint8Array(await (await fetch(`${import.meta.env.BASE_URL}wasm/${file}`)).arrayBuffer()));

export { dep, NET, fmt };
export const C = dep.contracts;

export type DrawRow = { id: bigint; principal: bigint; debt: bigint; rate: number; maturity: number; w: string };
export type BorrowerRow = {
  address: string;
  limit: bigint;
  rate: number;
  active: boolean;
  debt: bigint;
  value: bigint;
  borrowLimit: bigint;
  health: bigint;
  overdue: boolean;
  callDeadline: number;
  defaulted: boolean;
  fresh: boolean;
  draws: DrawRow[];
};
export type Snapshot = {
  pool: Record<string, bigint>;
  assets: bigint;
  free: bigint;
  utilization: bigint;
  sharePrice: bigint;
  nav: { price: bigint; timestamp: number } | null;
  mainnetNav: { price: bigint; timestamp: number } | null;
  marketOpen: boolean;
  afterHours: number;
  params: Record<string, bigint | number>;
  ltvBps: number;
  liqBps: number;
  borrowers: BorrowerRow[];
  events: FacilityEvent[];
  at: number;
};

const B = (v: unknown) => BigInt(v as bigint);

export async function snapshot(): Promise<Snapshot> {
  const src = dep.accounts.desk;
  const fac = await reader(C.facility, src, "facility");
  const oracle = await reader(C.oracle, src, "oracle");
  const latest = (await server.getLatestLedger()).sequence;
  const [pool, assets, free, utilization, sharePrice, nav, marketOpen, afterHours, params, cfg, events, mainnet] = await Promise.all([
    view(fac, "pool"),
    view(fac, "lender_assets"),
    view(fac, "free_liquidity"),
    view(fac, "utilization_bps"),
    view(fac, "share_price"),
    view(oracle, "lastprice", { asset: { tag: "Stellar", values: [C.tmmf] } }),
    view(fac, "market_open"),
    view(fac, "after_hours"),
    view(fac, "params"),
    view(fac, "collateral_cfg", { asset: C.tmmf }),
    facilityEvents(C.facility, (dep as { start_ledger?: number }).start_ledger ?? latest - 9_000).catch(() => []),
    redstoneUsdy().catch(() => null),
  ]);
  const known = new Set<string>(dep.borrowers);
  for (const ev of events) if (ev.name === "borrower_set") known.add(String(ev.topics[0]));
  const borrowers: BorrowerRow[] = [];
  for (const a of known) {
    const b = await view(fac, "borrower", { borrower: a });
    if (!b) continue;
    const p = await view(fac, "position", { borrower: a });
    const draws: DrawRow[] = [];
    for (const id of b.draws as bigint[]) {
      const d = await view(fac, "draw_info", { draw_id: id });
      const debt = await view(fac, "draw_debt", { draw_id: id });
      draws.push({ id: B(id), principal: B(d.principal), debt: B(debt), rate: d.rate_bps, maturity: Number(d.maturity), w: muxedContract(C.facility, B(id)) });
    }
    borrowers.push({
      address: a,
      limit: B(b.limit),
      rate: b.rate_bps,
      active: b.active,
      debt: B(p.debt),
      value: B(p.collateral_value),
      borrowLimit: B(p.borrow_limit),
      health: B(p.health_bps),
      overdue: p.overdue,
      callDeadline: Number(p.call_deadline),
      defaulted: p.defaulted,
      fresh: p.price_fresh,
      draws,
    });
  }
  return {
    pool: Object.fromEntries(Object.entries(pool).map(([k, v]) => [k, B(v)])),
    assets: B(assets),
    free: B(free),
    utilization: B(utilization),
    sharePrice: B(sharePrice),
    nav: nav ? { price: B(nav.price), timestamp: Number(nav.timestamp) } : null,
    mainnetNav: mainnet ? { price: B(mainnet.price), timestamp: Number(mainnet.timestamp) } : null,
    marketOpen,
    afterHours: Number(afterHours),
    params,
    ltvBps: cfg.ltv_bps,
    liqBps: cfg.liq_bps,
    borrowers,
    events: events.slice(-25).reverse(),
    at: Date.now(),
  };
}
