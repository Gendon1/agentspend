// AgentSpend end-to-end demo.
//
// A mock paid API speaks x402-style: first request gets HTTP 402 with
// payment terms, the AI agent pays through its guardrail vault on Stellar
// testnet, retries with the tx hash, and the API serves the data after
// verifying the on-chain payment. Then we show the vault blocking:
//   1. a payment above the per-transaction cap,
//   2. a payment to a non-allowlisted merchant,
//   3. payments that would exceed the daily cap.
import * as StellarSdk from "@stellar/stellar-sdk";
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import {
  rpc, xlm, invoke, read, addr, i128, loadState, fmtXlm,
} from "./lib.mjs";

const state = loadState();
if (!state) {
  console.error("No state.json — run `npm run setup` first.");
  process.exit(1);
}
const agent = StellarSdk.Keypair.fromSecret(state.agent.secret);
const merchantPk = state.merchant.publicKey;
const PRICE = xlm(0.5); // API costs 0.5 XLM per call

// --- mock paid API (x402-style) ---
const api = createServer(async (req, res) => {
  const proof = req.headers["x-payment-tx"];
  if (!proof) {
    res.writeHead(402, { "content-type": "application/json" });
    return res.end(JSON.stringify({
      error: "payment required",
      accepts: [{
        scheme: "exact", network: "stellar-testnet",
        asset: "XLM", amount: PRICE.toString(), payTo: merchantPk,
        vault: state.contractId,
      }],
    }));
  }
  // Verify the payment really landed on-chain via Soroban RPC.
  const tx = await rpc.getTransaction(proof).catch(() => null);
  if (!tx || tx.status !== "SUCCESS") {
    res.writeHead(402, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "payment not confirmed" }));
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({
    data: { city: "Jakarta", tempC: 31, condition: "partly cloudy" },
    paidWithTx: proof,
  }));
});
await new Promise((r) => api.listen(0, r));
const apiUrl = `http://127.0.0.1:${api.address().port}/weather`;

const log = [];
function record(step, ok, detail, hash) {
  log.push({ step, ok, detail, hash: hash ?? null, at: new Date().toISOString() });
  console.log(`${ok ? "✅" : "⛔"} ${step} — ${detail}${hash ? `\n   tx ${hash}` : ""}`);
}

async function agentPay(merchant, amount, label) {
  try {
    const { hash } = await invoke(agent, state.contractId, "pay", [
      addr(merchant), i128(amount),
    ]);
    record(label, true, `paid ${fmtXlm(amount)}`, hash);
    return hash;
  } catch (e) {
    const reason = /Error\(Contract, #(\d+)\)/.exec(e.message)?.[1];
    const names = {
      4: "MerchantNotAllowed", 5: "PerTxCapExceeded", 6: "DailyCapExceeded",
    };
    record(label, false, `blocked by vault: ${names[reason] ?? e.message.slice(0, 120)}`);
    return null;
  }
}

console.log(`Vault ${state.contractId}`);
console.log(`Caps: ${state.perTxCapXlm} XLM/tx, ${state.dailyCapXlm} XLM/day\n`);

// 1. x402 flow: 402 -> pay through vault -> retry with proof -> 200
const first = await fetch(apiUrl);
const terms = await first.json();
console.log(`API replied ${first.status}: pay ${fmtXlm(terms.accepts[0].amount)} to ${terms.accepts[0].payTo.slice(0, 8)}…`);
const hash = await agentPay(merchantPk, PRICE, "Agent buys weather data (0.5 XLM)");
const second = await fetch(apiUrl, { headers: { "x-payment-tx": hash } });
console.log(`API replied ${second.status}:`, JSON.stringify(await second.json()), "\n");

// 2. Agent tries to overspend per transaction (prompt-injection scenario)
await agentPay(merchantPk, xlm(5), "Agent tries 5 XLM payment (cap 1 XLM)");

// 3. Agent tries to pay an unknown merchant
await agentPay(state.stranger.publicKey, xlm(0.1), "Agent pays non-allowlisted merchant");

// 4. Drain the daily cap with legit payments, then one too many
await agentPay(merchantPk, xlm(1), "Agent buys bulk data (1 XLM)");
await agentPay(merchantPk, xlm(1), "Agent buys bulk data again (1 XLM)");
await agentPay(merchantPk, xlm(0.5), "Agent tries one more (daily cap 2.5 XLM)");

const spent = await read(state.contractId, "spent_today");
const balance = await read(state.contractId, "balance");
console.log(`\nSpent today: ${fmtXlm(spent)} / ${state.dailyCapXlm} XLM`);
console.log(`Vault balance: ${fmtXlm(balance)}`);

writeFileSync(
  new URL("./demo-log.json", import.meta.url),
  JSON.stringify({ contractId: state.contractId, log }, null, 2)
);
api.close();
