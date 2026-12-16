// Shared helpers for the AgentSpend demo (Stellar testnet only).
import * as StellarSdk from "@stellar/stellar-sdk";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

export const RPC_URL = "https://soroban-testnet.stellar.org";
export const HORIZON_URL = "https://horizon-testnet.stellar.org";
export const NETWORK_PASSPHRASE = StellarSdk.Networks.TESTNET;
// Native XLM Stellar Asset Contract on testnet.
export const XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const STROOPS = 10_000_000n;
export const xlm = (n) => BigInt(Math.round(n * 1e7));

export const rpc = new StellarSdk.rpc.Server(RPC_URL);
const STATE_FILE = new URL("./state.json", import.meta.url);

export function loadState() {
  if (!existsSync(STATE_FILE)) return null;
  return JSON.parse(readFileSync(STATE_FILE, "utf8"));
}
export function saveState(state) {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

export async function friendbot(publicKey) {
  const res = await fetch(
    `https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`
  );
  if (!res.ok && res.status !== 400) {
    throw new Error(`friendbot failed: ${res.status}`);
  }
}

/// Invoke a contract function, sign with `keypair`, wait for confirmation.
/// Returns { hash, returnValue } or throws with the simulation error text.
export async function invoke(keypair, contractId, method, args = []) {
  const account = await rpc.getAccount(keypair.publicKey());
  const contract = new StellarSdk.Contract(contractId);
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(120)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (StellarSdk.rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error);
  }
  const prepared = StellarSdk.rpc.assembleTransaction(tx, sim).build();
  prepared.sign(keypair);
  const sent = await rpc.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`send failed: ${JSON.stringify(sent.errorResult)}`);
  }
  let result = await rpc.getTransaction(sent.hash);
  for (let i = 0; i < 30 && result.status === "NOT_FOUND"; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    result = await rpc.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS") {
    throw new Error(`tx ${sent.hash} status ${result.status}`);
  }
  return { hash: sent.hash, returnValue: result.returnValue };
}

/// Read-only contract call via simulation.
export async function read(contractId, method, args = []) {
  const dummy = StellarSdk.Keypair.random();
  const account = new StellarSdk.Account(dummy.publicKey(), "0");
  const contract = new StellarSdk.Contract(contractId);
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await rpc.simulateTransaction(tx);
  if (StellarSdk.rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error);
  }
  return StellarSdk.scValToNative(sim.result.retval);
}

export const addr = (pk) => StellarSdk.Address.fromString(pk).toScVal();
export const i128 = (v) => StellarSdk.nativeToScVal(BigInt(v), { type: "i128" });
export const bool = (v) => StellarSdk.nativeToScVal(v, { type: "bool" });
export const fmtXlm = (stroops) =>
  `${(Number(BigInt(stroops)) / 1e7).toFixed(7).replace(/0+$/, "").replace(/\.$/, ".0")} XLM`;
