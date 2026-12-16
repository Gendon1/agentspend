# 🛡️ AgentSpend — spending guardrails for AI agents on Stellar

**Agents got wallets. Now they need guardrails.**

AI agents are starting to pay for APIs and services autonomously (x402 / MPP
just went live on Stellar mainnet). But handing an agent a funded wallet is
scary: a prompt injection, a buggy loop, or a compromised key can drain it in
minutes. AgentSpend puts the budget in a Soroban vault contract that enforces
the rules on-chain, so the agent *physically cannot* overspend:

- **Per-transaction cap** — no single payment above the limit.
- **Daily cap** — total spend per UTC day, resets automatically.
- **Merchant allowlist** — the agent can only pay approved addresses.
- **Owner controls** — fund, adjust caps, manage the allowlist, withdraw the
  unspent budget at any time. The agent key alone can do none of these.

Built for **Stellar Hacks: Full Orbit** (Dec 2026). Testnet deployment below;
the contract is token-agnostic (any SEP-41 token, e.g. USDC on mainnet).

## Live testnet deployment (verify it yourself)

| | |
|---|---|
| Vault contract | [`CBTWBDOZCLIKL4AQOZQGTZZCVR34THPQXYWEVRIXZB6OOLCMUK2O5TWV`](https://stellar.expert/explorer/testnet/contract/CBTWBDOZCLIKL4AQOZQGTZZCVR34THPQXYWEVRIXZB6OOLCMUK2O5TWV) |
| Deploy tx | [`a63aa161…c1cd`](https://stellar.expert/explorer/testnet/tx/a63aa161c4dad6bc85eb63f9837522915bc4055456698b088dbd44d9f0ddc1cd) |
| Init tx (caps: 1 XLM/tx, 2.5 XLM/day) | [`b9b8a2d3…e192`](https://stellar.expert/explorer/testnet/tx/b9b8a2d3260583a0544ff6d68f9614c7d3cae1f96fd12f6332117f60ab88e192) |
| Deposit 100 XLM tx | [`a7759b06…e2f6`](https://stellar.expert/explorer/testnet/tx/a7759b06838e13c62ef51e3d82e34e43b66e0f5fb548cadf9000d78b3e8ee2f6) |
| Allowlist merchant tx | [`0c62f41f…bbfc`](https://stellar.expert/explorer/testnet/tx/0c62f41fc4e4455d254851031d74ba85e96e09490c732d4ef4da95908ae9bbfc) |
| Agent pays API 0.5 XLM (x402 flow) | [`615666bf…1345`](https://stellar.expert/explorer/testnet/tx/615666bfa0c13652b6f22e9bfd5681ec70fb9b769f1f1afe8c4cde3e10e31345) |
| Agent pays 1 XLM | [`f611f742…6652`](https://stellar.expert/explorer/testnet/tx/f611f742c86e6d6fd2e9529baa74a51a064de7301f2707af7e1fa78e8c816652) |
| Agent pays 1 XLM (daily cap now full) | [`51c1c68c…c0d0`](https://stellar.expert/explorer/testnet/tx/51c1c68ca2020e55f72922ec862897e2174845b907b8de97c0f32550fad5c0d0) |

Blocked attempts (5 XLM over per-tx cap, non-allowlisted merchant, payment
past the daily cap) revert in simulation and never reach the ledger — run
the demo to see them fail live.

## How it works

```
Owner ──deposit──▶ ┌─────────────────────────────┐
Owner ──caps/allowlist──▶ │  AgentSpend Vault (Soroban)  │
                   │  per-tx cap · daily cap ·     │
AI agent ──pay───▶ │  merchant allowlist           │ ──▶ Merchant / API
                   └─────────────────────────────┘
        pay() reverts if any guardrail is violated
```

1. Owner deploys the vault, sets caps, allowlists merchants, deposits budget.
2. Agent hits a paid API → HTTP 402 with payment terms (x402-style).
3. Agent calls `pay(merchant, amount)` on the vault. The contract checks
   allowlist + caps + balance, then transfers. Any violation reverts.
4. Agent retries the API with the tx hash; the API verifies on-chain and
   serves the data.

## Run it (one command after clone)

Prereqs: Node 18+, Rust + `wasm32v1-none` target (only to rebuild the
contract; a prebuilt deployment is already live above).

```bash
cd demo && npm install && npm run setup && npm run demo
```

`setup` creates fresh testnet accounts (friendbot), deploys your own vault,
funds it with 100 testnet XLM, allowlists the demo merchant.
`demo` runs the full x402 flow plus the three blocked-payment scenarios and
prints every tx hash.

Contract tests: `cargo test -p agentspend-vault` (5 tests: allowed payment,
per-tx cap, daily cap, daily reset, non-allowlisted merchant).
Rebuild wasm: `cargo build -p agentspend-vault --target wasm32v1-none --release`.

Dashboard: open `ui/index.html` (static, GitHub-Pages ready) — shows vault
config, balance, spent-today, and the demo run log with explorer links.

## Repo layout

- `contracts/vault/src/lib.rs` — the Soroban vault (init, deposit, pay,
  set_allowed, set_caps, withdraw, views) + unit tests.
- `demo/setup.mjs` — deploy + configure on testnet.
- `demo/demo.mjs` — mock x402 API + agent scenarios.
- `demo/lib.mjs` — Soroban RPC helpers.
- `ui/index.html` — static dashboard.
- `deployment.json` — the live testnet deployment referenced above.

## Honest limitations

- The mock API verifies payment by tx existence/success, not by parsing the
  transfer amount/recipient from contract events (production x402 facilitators
  do this properly).
- Daily cap uses UTC days; per-merchant caps and expiry are natural next steps.
- Testnet only for the hackathon; mainnet would use USDC SAC and an audited
  build.

## Who is it for?

Anyone giving an AI agent a budget: indie devs running research/data agents,
teams letting agents buy compute or API calls, and x402 service operators who
want customers to pay safely. The owner keeps custody of the rules; the agent
only ever holds a capped spending key.

MIT licence.
