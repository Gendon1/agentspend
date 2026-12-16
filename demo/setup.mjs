// One-time setup: create testnet accounts, deploy the vault, fund it,
// allowlist the demo merchant. Writes state.json (testnet keys only —
// never reuse these anywhere near real funds).
import * as StellarSdk from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import {
  rpc, NETWORK_PASSPHRASE, XLM_SAC, xlm, friendbot, invoke,
  addr, i128, bool, loadState, saveState,
} from "./lib.mjs";

const WASM = new URL(
  "../target/wasm32v1-none/release/agentspend_vault.wasm",
  import.meta.url
);

async function deploy(owner, wasm) {
  const account = await rpc.getAccount(owner.publicKey());
  const uploadTx = new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(StellarSdk.Operation.uploadContractWasm({ wasm }))
    .setTimeout(120)
    .build();
  const sim = await rpc.simulateTransaction(uploadTx);
  if (StellarSdk.rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const prepared = StellarSdk.rpc.assembleTransaction(uploadTx, sim).build();
  prepared.sign(owner);
  const sent = await rpc.sendTransaction(prepared);
  let res = await rpc.getTransaction(sent.hash);
  for (let i = 0; i < 30 && res.status === "NOT_FOUND"; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    res = await rpc.getTransaction(sent.hash);
  }
  if (res.status !== "SUCCESS") throw new Error(`upload ${res.status}`);
  const wasmHash = StellarSdk.scValToNative(res.returnValue);

  const account2 = await rpc.getAccount(owner.publicKey());
  const createTx = new StellarSdk.TransactionBuilder(account2, {
    fee: "1000000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      StellarSdk.Operation.createCustomContract({
        address: StellarSdk.Address.fromString(owner.publicKey()),
        wasmHash,
        salt: StellarSdk.hash(Buffer.from(`agentspend-${Date.now()}`)),
      })
    )
    .setTimeout(120)
    .build();
  const sim2 = await rpc.simulateTransaction(createTx);
  if (StellarSdk.rpc.Api.isSimulationError(sim2)) throw new Error(sim2.error);
  const prepared2 = StellarSdk.rpc.assembleTransaction(createTx, sim2).build();
  prepared2.sign(owner);
  const sent2 = await rpc.sendTransaction(prepared2);
  let res2 = await rpc.getTransaction(sent2.hash);
  for (let i = 0; i < 30 && res2.status === "NOT_FOUND"; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    res2 = await rpc.getTransaction(sent2.hash);
  }
  if (res2.status !== "SUCCESS") throw new Error(`create ${res2.status}`);
  return { contractId: StellarSdk.scValToNative(res2.returnValue), deployTx: sent2.hash };
}

const existing = loadState();
if (existing?.contractId) {
  console.log(`Already set up. Vault: ${existing.contractId}`);
  console.log("Delete demo/state.json to start over.");
  process.exit(0);
}

const owner = StellarSdk.Keypair.random();
const agent = StellarSdk.Keypair.random();
const merchant = StellarSdk.Keypair.random(); // the mock API operator
const stranger = StellarSdk.Keypair.random(); // never allowlisted

console.log("Funding testnet accounts via friendbot…");
await Promise.all(
  [owner, agent, merchant, stranger].map((k) => friendbot(k.publicKey()))
);

console.log("Deploying vault contract…");
const wasm = readFileSync(WASM);
const { contractId, deployTx } = await deploy(owner, wasm);
console.log(`Vault deployed: ${contractId} (tx ${deployTx})`);

// Guardrails: max 1 XLM per payment, max 2.5 XLM per day.
const PER_TX_CAP = xlm(1);
const DAILY_CAP = xlm(2.5);
const init = await invoke(owner, contractId, "init", [
  addr(owner.publicKey()),
  addr(agent.publicKey()),
  addr(XLM_SAC),
  i128(PER_TX_CAP),
  i128(DAILY_CAP),
]);
console.log(`init tx ${init.hash}`);

const dep = await invoke(owner, contractId, "deposit", [i128(xlm(100))]);
console.log(`deposit 100 XLM tx ${dep.hash}`);

const allow = await invoke(owner, contractId, "set_allowed", [
  addr(merchant.publicKey()),
  bool(true),
]);
console.log(`allowlist merchant tx ${allow.hash}`);

saveState({
  contractId,
  deployTx,
  initTx: init.hash,
  depositTx: dep.hash,
  allowlistTx: allow.hash,
  perTxCapXlm: 1,
  dailyCapXlm: 2.5,
  owner: { publicKey: owner.publicKey(), secret: owner.secret() },
  agent: { publicKey: agent.publicKey(), secret: agent.secret() },
  merchant: { publicKey: merchant.publicKey(), secret: merchant.secret() },
  stranger: { publicKey: stranger.publicKey(), secret: stranger.secret() },
});
console.log("\nSetup complete. Run: npm run demo");
