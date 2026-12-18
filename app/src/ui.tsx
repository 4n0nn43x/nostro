import { useState, type ReactNode } from "react";

export const short = (a: string, n = 6) => `${a.slice(0, n)}…${a.slice(-4)}`;
export const pct = (bps: bigint | number, dp = 2) => `${(Number(bps) / 100).toFixed(dp)}%`;
export const nav = (p: bigint) => (Number(p) / 1e8).toFixed(6);
export const num = (v: number, dp = 0) => v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
export const dur = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};
export const span = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86400).toFixed(1)} days`;
};
/** Countdown, 1:05. */
export const clock = (sec: number) => {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
export const ago = (ts: number) => `${span(Date.now() / 1000 - ts)} ago`;
export const until = (ts: number) => (ts * 1000 <= Date.now() ? "due now" : `in ${span(ts - Date.now() / 1000)}`);

export function Link({ href, children, mono }: { href: string; children: ReactNode; mono?: boolean }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={mono ? "mono" : undefined}>
      {children}
    </a>
  );
}

/** Link to a transaction, labelled with the start of its hash. */
export const Receipt = ({ url }: { url: string }) => (
  <Link href={url} mono>
    {url.split("/").pop()!.slice(0, 8)}
  </Link>
);

export function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="copy mono"
      title={text}
      aria-label={`Copy ${label}`}
      onClick={() =>
        navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        })
      }
    >
      {done ? "Copied" : short(text, 8)}
    </button>
  );
}

/** Debt as a share of collateral value, with the two thresholds. */
export const Meter = ({ used, ltvBps, liqBps }: { used: number; ltvBps: number; liqBps: number }) => (
  <div className="meter" role="img" aria-label={`Debt is ${(used * 100).toFixed(1)}% of collateral value, borrowing stops at ${pct(ltvBps, 0)}, margin call at ${pct(liqBps, 0)}`}>
    <div className="bar advance" style={{ transform: `scaleX(${Math.min(1, used)})` }} hidden={!used} />
    <i style={{ left: pct(ltvBps) }} />
    <i className="limit" style={{ left: pct(liqBps) }} />
  </div>
);

/** Two dates and the money that bridges them. */
export const Mark = () => (
  <svg width="22" height="20" viewBox="0 0 22 20" aria-hidden="true">
    <path d="M1.5 1v18M20.5 1v18" stroke="currentColor" strokeWidth="3" />
    <path d="M3 7h16v6H3z" fill="var(--advance)" />
  </svg>
);

export const Check = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

export const Cross = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);
