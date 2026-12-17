# Nostro

**Stellar holds $3.56B of tokenized real-world assets, yet about 0.1% of that value backs a loan (RedStone Research, October 2026).** Nostro turns the biggest idle pile, tokenized T-bill and money market fund shares, into prefunding credit for the companies that move money on Stellar: a remittance company pledges its fund shares, draws USDC to pay out in the destination country before its customer's money settles, and repays when it does. The full lifecycle runs on testnet in one command: 36 transactions, about 6 minutes, every one linked in [`proofs/testnet-run.json`](proofs/testnet-run.json).

- Soroban contracts in Rust: [`contracts/facility`](contracts/facility/src/lib.rs) (the credit line), [`contracts/fund`](contracts/fund/src/lib.rs) (a fund transfer agent), [`contracts/oracle`](contracts/oracle/src/lib.rs) (SEP-40 NAV feed)
- 39 contract tests, including a property test that replays 64 random sequences of up to 60 operations against the whole stack and checks the accounting after every step
- A live facility on testnet with production parameters: [`deployments/testnet.json`](deployments/testnet.json), [facility on stellar.expert](https://stellar.expert/explorer/testnet/contract/CCACONNTQFWPEA7TMA5JY4MFOAKM3WI74NAWG3SB6BPAYANLQJHOQZQ6)
- A web app that shows that facility live and can run the whole lifecycle from the browser, with no wallet

## The problem

Cross-border payment companies pay out before they get paid. A US remittance company sending pesos to Mexico or shillings to Tanzania must hold cash at its payout partner days ahead of each customer's settlement. That cash earns nothing and costs the sender: the World Bank puts the global average cost of sending $200 at 6.49% (Remittance Prices Worldwide, Q1 2025), and the BIS Committee on Payments and Market Infrastructures finds that funding costs drive the high price of cross-border payments, while short overlaps between national settlement hours force providers to preposition liquidity (CPMI Brief 13, May 2026).

The same companies already park treasury in tokenized money market funds on Stellar, where Franklin Templeton's BENJI, Ondo's USDY and Etherfuse's bonds live next to USDC. Those shares should be the obvious collateral for a two-day advance, but they are almost never used. RedStone found why in October 2026: 83% of tokenized RWA value has no on-chain market where a lender could sell seized collateral, and issuer controls (AUTH_REQUIRED, freeze, clawback) stop permissionless liquidation. Lending protocols built for free-floating tokens cannot take them.

## What Nostro does

Nostro is a credit facility designed around those controls instead of against them.

| Step | What happens on-chain |
|---|---|
| Lenders fund the pool | USDC in, transferable pool shares out; interest accrues per second; a FIFO queue pays exits as repayments arrive |
| The credit desk approves a borrower | Limit and rate per borrower, set by the operator (a remittance company, an anchor, a PSP) |
| The borrower pledges fund shares | The fund issuer approves the facility as a holder; the shares never leave the issuer's control perimeter |
| Draw | USDC goes straight to the payout partner, to a muxed M address (sub-account id) or a muxed contract W address (CAP-84) |
| Repay | Anyone can repay. A bank or anchor can also send a plain USDC transfer to the draw's own W address: the `to_muxed_id` in the transfer event names the draw, and the settlement agent attributes it |
| New credit gates | Only while the fund's market is open (on-chain New York calendar with the US bond market holidays) and its NAV is fresh (SEP-40 oracle, 36 h) |
| Margin call | Anyone can open one when debt passes 95% of collateral value or a draw is overdue; the borrower has 24 h to cure |
| Default | The pledged shares move into a lot. Two exits that work for permissioned assets: a Dutch auction (1% to 5% under NAV) open only to holders the fund approved, enforced by the asset itself, and redemption at NAV with the fund's transfer agent. Only what the debt needs is sold; the rest goes back to the borrower |
| Losses | A first-loss reserve funded by 10% of interest absorbs shortfalls before lenders |

```mermaid
sequenceDiagram
    participant L as Lender
    participant F as Facility
    participant B as Remittance company
    participant P as Payout partner (M address)
    participant K as Settlement bank
    participant T as Fund transfer agent
    L->>F: deposit USDC, get shares
    B->>F: pledge tMMF shares (issuer-approved holder)
    B->>F: draw 2,500 USDC
    F->>P: USDC to M...(id 7)
    K->>F: USDC to W(facility, draw 1)
    Note over F: agent reads to_muxed_id = 1, apply_inbound
    B--xF: misses a maturity
    F->>F: margin call, 24 h cure, liquidate into a lot
    F->>T: Dutch auction to approved holders, then redeem the rest at NAV
    F->>B: unsold shares and surplus returned
    F->>L: share price keeps the interest, reserve takes first loss
```

## Try it

**In the browser.** Open https://4n0nn43x.github.io/nostro/ (or `npm run app` with Node 22.12+ and http://localhost:5173), then press **Run it on testnet**. The page creates its own testnet accounts, so no wallet or faucet is needed, and it shows the latest step, the time left and a receipt for every transaction. Before you press it, the same seven steps show a recorded run with its receipts. The sliders at the top price an advance on the facility's terms. Further down, the page reads the long-lived facility from chain: how far the fund's NAV can fall before a margin call, the lender pool, the NAV next to RedStone's live USDY price on mainnet, open draws with their W repayment address, and the latest movements.

**In a terminal.**

```bash
npm install
npm run demo
```

The script needs only Node and internet access. It funds 7 fresh accounts with friendbot, buys Circle's testnet USDC on the Stellar DEX, issues a fund asset with `AUTH_REQUIRED | AUTH_REVOCABLE | AUTH_CLAWBACK_ENABLED`, deploys the three contracts from [`artifacts/`](artifacts), and plays the lifecycle: a prefunded payout repaid through a W address, a holiday that blocks new credit, a missed maturity, a margin call, a liquidation, an auction fill, a redemption at NAV and the lender's exit. It prints each transaction with its stellar.expert link and writes them to `proofs/testnet-run.json`.

## Verify in 5 minutes

| Check | Command | Expected |
|---|---|---|
| Contract tests | `cargo test --workspace` | 39 passed (facility 29 with the property test, fund 5, oracle 5) |
| Build the wasm | `make wasm` (Stellar CLI 30) | facility 53 KB, fund 11 KB, oracle 7 KB |
| End to end on testnet | `npm run demo` | "Done in about 360 s, 36 transactions" |
| Fees and timings of a run | `npm run measure` | table in [`docs/measurements.md`](docs/measurements.md) |

Testnet runs to read without running anything: [`proofs/testnet-run.json`](proofs/testnet-run.json) (lifecycle) and [`deployments/testnet.json`](deployments/testnet.json) (live facility, with its deployment transactions).

## Built on Stellar, not next to it

| Stellar feature | Where | Why Nostro needs it |
|---|---|---|
| Classic asset issuer flags: `AUTH_REQUIRED`, `AUTH_REVOCABLE`, `AUTH_CLAWBACK_ENABLED` | [`sdk/scenario.ts:109`](sdk/scenario.ts#L109) | The collateral is a regulated fund share; the issuer decides who may hold it |
| Stellar Asset Contract admin handed to a contract | [`contracts/fund/src/lib.rs:150`](contracts/fund/src/lib.rs#L150), [`:160`](contracts/fund/src/lib.rs#L160), [`:170`](contracts/fund/src/lib.rs#L170), [`:216`](contracts/fund/src/lib.rs#L216) | The fund's transfer agent onboards, freezes, claws back and mints through `set_authorized`, `clawback`, `mint` |
| Issuer approval as the liquidation whitelist | [`contracts/facility/src/lib.rs:762`](contracts/facility/src/lib.rs#L762) | The auction sends shares with a plain SAC transfer; the asset refuses any buyer the fund did not approve |
| `MuxedAddress` payouts (CAP-84) | [`contracts/facility/src/lib.rs:477`](contracts/facility/src/lib.rs#L477), [`:534`](contracts/facility/src/lib.rs#L534) | Draws land in the payout partner's sub-account |
| Muxed contract W addresses and `to_muxed_id` events | [`sdk/nostro.ts:279`](sdk/nostro.ts#L279), [`sdk/nostro.ts:323`](sdk/nostro.ts#L323), [`contracts/facility/src/lib.rs:563`](contracts/facility/src/lib.rs#L563) | Each draw has its own repayment address that any bank or wallet can pay |
| SEP-40 oracle interface, RedStone layout | [`contracts/oracle/src/lib.rs:108`](contracts/oracle/src/lib.rs#L108), [`contracts/facility/src/lib.rs:33`](contracts/facility/src/lib.rs#L33) | The facility reads RedStone on mainnet without a code change |
| RedStone on mainnet (USDY NAV) | [`sdk/nostro.ts:289`](sdk/nostro.ts#L289) | The testnet NAV mirrors the live USDY price |
| `authorize_as_current_contract` | [`contracts/facility/src/lib.rs:808`](contracts/facility/src/lib.rs#L808) | The facility pre-authorizes the fund burning its seized shares during redemption |
| Constructors, `#[contractevent]`, TTL extension | [`contracts/facility/src/lib.rs:76`](contracts/facility/src/lib.rs#L76), [`types.rs`](contracts/facility/src/types.rs), [`lib.rs:1066`](contracts/facility/src/lib.rs#L1066) | One-transaction deployment, indexable events, state that does not expire |
| Upgrades through `update_current_contract` | [`contracts/facility/src/lib.rs:229`](contracts/facility/src/lib.rs#L229) | Admin-controlled code upgrades |
| Classic DEX path payments | [`sdk/scenario.ts:78`](sdk/scenario.ts#L78) | Test accounts buy real Circle testnet USDC |
| Fixed signed amounts with in-call refunds | [`contracts/facility/src/lib.rs:1079`](contracts/facility/src/lib.rs#L1079), test [`test.rs:649`](contracts/facility/src/test.rs#L649) | Interest and auction prices move between simulation and execution; signatures must not |

## Numbers

- 39 contract tests; the property test checks after every random step that token balance covers pool cash plus amounts owed, that open draws carry exactly the pool's principal, that shares are conserved and that the share price only falls when a loss is booked ([`prop.rs`](contracts/facility/src/test/prop.rs))
- Lifecycle on testnet from a fresh clone: 36 transactions in 368 s including 4 enforced waits (maturity, cure window, auction window, settlement delay), 4.57 XLM of fees in total, median confirmation 3.6 s from submission ([`docs/measurements.md`](docs/measurements.md))
- Wasm: facility 53,409 bytes, fund 11,406 bytes, oracle 7,274 bytes (limit 131,072)

## On testnet and on mainnet

On testnet, the fund share tMMF is issued by Nostro's fund contract and priced at the live USDY NAV that RedStone publishes on Stellar mainnet; lenders and borrowers use Circle's testnet USDC. On mainnet the facility reads RedStone's SEP-40 contract (`CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF`), lists the issuer's own share token as collateral, and uses the issuer's transfer agent as its redemption desk. The contracts do not change.

## Repository

| Path | Content |
|---|---|
| [`contracts/facility`](contracts/facility) | Credit facility, tests and property test |
| [`contracts/fund`](contracts/fund) | Fund transfer agent: holder registry, NAV, subscribe, redeem with settlement delay |
| [`contracts/oracle`](contracts/oracle) | SEP-40 NAV oracle with publisher allow-list and bounded history |
| [`sdk`](sdk) | TypeScript toolkit and lifecycle scenario, shared by the CLI and the browser |
| [`scripts`](scripts) | `demo`, `deploy`, `keeper`, `measure` |
| [`app`](app) | Web app: priced example, in-browser run with receipts, live facility |
| [`docs/architecture.md`](docs/architecture.md) | Accounting, risk parameters, default path, roles |
| [`AGENTS.md`](AGENTS.md) | Setup and commands for coding agents and judges |

## Sources

- RedStone Research on Stellar RWAs, October 2026, reported by [onebullex](https://www.onebullex.com/news/articles/stellar-rwa-value-hits-3-56-billion-but-issuer-controls-block-defi-collateral-use) and [crypto.news](https://crypto.news/stellars-3b-rwa-market-faces-a-2m-defi-gap/)
- World Bank, [Remittance Prices Worldwide, Q1 2025](https://remittanceprices.worldbank.org/sites/default/files/rpw_main_report_and_annex_q125_1_0.pdf)
- BIS CPMI, [Brief 13, May 2026](https://www.bis.org/cpmi/publ/brief13.pdf)
- Stellar, [oracle providers and RedStone contract addresses](https://developers.stellar.org/docs/data/oracles/oracle-providers)

## License

Apache-2.0
