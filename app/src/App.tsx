import { C, NET } from "./data.ts";
import { Facility, useSnapshot } from "./Facility.tsx";
import { Gap } from "./Gap.tsx";
import { RunPanel } from "./RunPanel.tsx";
import { receipt, useRun } from "./run.ts";
import { Link, Mark, Receipt, short } from "./ui.tsx";

const SOURCE = "https://github.com/4n0nn43x/nostro";
const RECORDED_NAV = 1.15691246; // live USDY NAV at the recorded run, until the chain answers

const OBSTACLES = [
  {
    problem: "Only holders the fund approves may own its shares",
    answer: "Seized shares are auctioned to approved holders, and the share itself rejects anyone else",
    tx: receipt("liquidator buys"),
  },
  {
    problem: "83% of tokenized asset value has no on-chain market to sell into",
    answer: "What the auction leaves is redeemed with the fund at NAV",
    tx: receipt("facility redeems"),
  },
  {
    problem: "The fund closes on weekends and bond market holidays",
    answer: "The calendar is on-chain: no new credit while the fund is closed, repayments at any time",
    tx: receipt("operator marks"),
  },
  {
    problem: "A bank transfer does not say which loan it repays",
    answer: "Every draw has its own Stellar W address, so a plain USDC transfer names the loan",
    tx: receipt("settlement bank pays"),
  },
];

export function App() {
  const { run, start } = useRun();
  const facility = useSnapshot();
  const s = facility.snap;
  const startHere = () => {
    start();
    document.getElementById("run")?.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <>
      <header className="top">
        <a href="#main" className="brand">
          <Mark /> Nostro
        </a>
        <nav>
          <a href="#run">The loan</a>
          <a href="#why">The collateral</a>
          <a href="#facility">Live facility</a>
          <Link href={SOURCE}>Source</Link>
        </nav>
      </header>

      <main id="main">
        <section className="hero">
          <div className="hero-text">
            <h1>Credit for the days between paying out and getting paid</h1>
            <p>Remittance companies pay recipients before their customers' money settles. With Nostro they pledge the tokenized T-bill fund shares they already hold, and draw USDC on Stellar in seconds.</p>
            <div className="actions">
              <button className="primary" disabled={run.state === "running"} onClick={startHere}>
                {run.state === "running" ? "Running on testnet" : "Run it on testnet"}
              </button>
              <a className="secondary" href="#run">
                See a recorded run
              </a>
            </div>
            <p className="caption">36 real transactions in about 6 minutes, no wallet needed</p>
          </div>
          <Gap nav={s?.nav ? Number(s.nav.price) / 1e8 : RECORDED_NAV} ltv={(s?.ltvBps ?? 9_000) / 10_000} />
        </section>

        <RunPanel run={run} start={start} />

        <section id="why">
          <header className="section-head">
            <h2>Why fund shares rarely back a loan, and what changes here</h2>
          </header>
          <p className="lede">
            Stellar holds $3.56B of tokenized real-world assets, and about 0.1% of that value is used as collateral, according to <Link href="https://www.onebullex.com/news/articles/stellar-rwa-value-hits-3-56-billion-but-issuer-controls-block-defi-collateral-use">RedStone, October 2026</Link>.
          </p>
          <ul className="obstacles">
            {OBSTACLES.map((o) => (
              <li key={o.problem}>
                <strong>{o.problem}</strong>
                <span>{o.answer}</span>
                <span className="num">
                  <Receipt url={o.tx} />
                </span>
              </li>
            ))}
          </ul>
        </section>

        <Facility {...facility} />
      </main>

      <footer>
        <span>Stellar testnet contracts</span>
        {(["facility", "fund", "oracle", "tmmf"] as const).map((k) => (
          <span key={k}>
            {k === "tmmf" ? "tMMF" : k} <Link href={`${NET.explorer}/contract/${C[k]}`} mono>{short(C[k])}</Link>
          </span>
        ))}
      </footer>
    </>
  );
}
