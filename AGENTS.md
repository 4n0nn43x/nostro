# AGENTS.md

Instructions for coding agents and judges working in this repository.

## One command

```bash
npm install && npm run demo
```

Runs the full lifecycle on Stellar testnet with fresh accounts (friendbot) and the prebuilt contracts in `artifacts/`. Needs Node 22.12+ and internet access, nothing else. Takes about 6 minutes and writes every transaction to `proofs/testnet-run.json`.

## Setup

| Tool | Version | Needed for |
|---|---|---|
| Node | 22.12+ | demo, scripts, web app |
| Rust | stable, target `wasm32v1-none` | contract tests and builds |
| Stellar CLI | 30.x | `make wasm` |

```bash
rustup target add wasm32v1-none
cargo install --locked stellar-cli   # or a release binary
```

## Commands

| Command | What it does |
|---|---|
| `make test` | `cargo test --workspace`: 47 contract tests, property test included |
| `python3 scripts/mutate.py` | Removes each of 7 defenses in turn and checks that a test fails (about 10 minutes); see `docs/security.md` |
| `make lint` | `cargo fmt --check`, `cargo clippy -D warnings`, TypeScript typecheck |
| `make wasm` | Build the three contracts and refresh `artifacts/` |
| `npm run demo` | Full lifecycle on testnet, proof in `proofs/` |
| `npm run line` | A visitor's credit line on the practice facility, checked end to end against the hosted desk (`-- --no-default` skips the default) |
| `npm run app` | Web app on http://localhost:5173 |
| `npm run deploy` | New long-lived facility on testnet, writes `deployments/testnet.json` and the keys to `.env` (`-- practice` for the fast one visitors use, `deployments/practice.json`) |
| `npm run keeper` | Credit desk and settlement agent for both facilities (`-- practice` for one, `-- --once` for one pass). Run one keeper per desk key |
| `npm run verify` | Keyless check that testnet runs this repository: deployed code equals `artifacts/`, the share's flags and admin, live facility solvency and NAV, every recorded transaction successful |
| `npm run nav` | Check that both live facilities have a NAV fresh enough to lend; with `NOSTRO_NAV_SECRET`, first publish it if the keeper has gone two hours without (GitHub Actions runs this every 30 minutes). `-- --register` creates and allows that backup publisher key |
| `npm run upgrade` | Upgrade the live facilities and funds in place to the wasm in `artifacts/` (`-- practice` for one), recorded in `deployments/` |
| `npm run measure` | Fees and confirmation times of a proof file into `docs/measurements.md` |

## Layout

- `contracts/facility`: credit line. `src/lib.rs` (entry points, then helpers), `src/types.rs` (storage types, errors, events), `src/test.rs` (scenario tests), `src/test/prop.rs` (property test)
- `contracts/fund`: fund transfer agent and SAC admin of the share token
- `contracts/oracle`: SEP-40 NAV feed
- `sdk/nostro.ts`: network constants, transaction helpers, contract clients, event scans; runs in Node and in the browser
- `sdk/line.ts`: a visitor's credit line (`Line`) and the desk's reading of applications, used by the web app, the keeper and `npm run line`
- `sdk/scenario.ts`: the lifecycle, shared by `npm run demo` and the web app
- `scripts/`: CLI entry points; `scripts/env.ts` holds the repository root and the `.env` loader they share
- `app/`: React + Vite web app

## Conventions

- Amounts are `i128` in the token's 7 decimals; prices use 8 decimals (SEP-40). Basis points use `BPS = 10_000`.
- Every state-changing entry point that moves a time-dependent amount from a user (`repay`, `roll`, `buy_collateral`, `settle_default`) takes a fixed authorized amount and refunds the excess in the same call. Keep that pattern: a signed nested transfer must not depend on the ledger time.
- Errors are numbered in `types.rs`; the TypeScript names live in `FACILITY_ERRORS` in `sdk/nostro.ts`. Add new errors at the end of both.
- Inbound transfers to W addresses are settled with `settle_inbound`, keyed by transaction hash and event index: the contract refuses a second settlement, so retrying is always safe.
- Storage types are kept as they are, so `npm run upgrade` can swap the code of live contracts: add new keys or new types rather than fields to stored structs.
- Never commit `.env`: it holds the testnet keys written by `npm run deploy`.
- After changing a contract: `make test`, `make wasm`, then `npm run demo` to check it on testnet.
