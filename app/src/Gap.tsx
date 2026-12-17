// The product in one picture: the days between paying a recipient and
// receiving the customer's money, covered by an advance on fund shares.
import { useState } from "react";
import { num } from "./ui.tsx";

const MAX_DAYS = 7; // the facility's max_tenor
const RATE = 0.09; // the approved borrower's rate on the testnet facility

export function Gap({ nav, ltv }: { nav: number; ltv: number }) {
  const [amount, setAmount] = useState(10_000);
  const [days, setDays] = useState(3);
  const shares = Math.ceil(amount / (ltv * nav));
  const cost = (amount * RATE * days) / 365;
  const end = `${(days / MAX_DAYS) * 100}%`;
  const dayLabel = `${days} ${days === 1 ? "day" : "days"}`;

  return (
    <figure className="gap">
      <div className="gap-plot" style={{ "--end": end } as React.CSSProperties}>
        <div className="gap-grid" aria-hidden="true">
          {Array.from({ length: MAX_DAYS }, (_, i) => (
            <span key={i}>{i === 0 ? "Today" : `Day ${i}`}</span>
          ))}
        </div>
        <p className="gap-start">
          <span>Recipient is paid</span>
        </p>
        <div className="gap-lane">
          <p>
            <span>
              <strong>{num(amount)} USDC</strong> advanced by Nostro
            </span>
          </p>
          <div className="bar advance" />
        </div>
        <div className="gap-lane">
          <p>
            <span>
              <strong>{num(shares)} fund shares</strong> pledged from treasury
            </span>
          </p>
          <div className="bar treasury">
            <div className="bar pledged" />
          </div>
        </div>
        <p className={days > 3 ? "gap-end flip" : "gap-end"}>Customer's money arrives</p>
      </div>

      <div className="gap-controls">
        <label>
          <span>Payout</span>
          <output>{num(amount)} USDC</output>
          <input type="range" min={500} max={25_000} step={500} value={amount} onChange={(e) => setAmount(+e.target.value)} />
        </label>
        <label>
          <span>Settlement takes</span>
          <output>{dayLabel}</output>
          <input type="range" min={1} max={MAX_DAYS} step={1} value={days} onChange={(e) => setDays(+e.target.value)} />
        </label>
        <p className="gap-cost">
          <span>Cost of the advance</span>
          <strong>{num(cost, 2)} USDC</strong>
        </p>
      </div>
      <figcaption>
        At {RATE * 100}% a year and {Math.round(ltv * 100)}% of the fund's NAV of {nav.toFixed(6)}, the terms of the live testnet facility
      </figcaption>
    </figure>
  );
}
