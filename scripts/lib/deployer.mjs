// Shared plumbing for the deploy and rehearsal scripts: clients for a chain (or a local fork of it),
// contract artifacts, and send/deploy helpers that wait for receipts and stop on any revert.
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const ROOT = new URL("../../", import.meta.url);
export const LOCAL_RPC = "http://127.0.0.1:8545";
// Hardhat's first default account: a public, well-known test key, only ever used on a local fork
export const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

export const CHAINS = {
  elysium: { id: 99901, name: "Elysium", rpc: "https://rpc.elysium.kinetiq.xyz", gas: "HYPE", env: "ELYSIUM_RPC_URL" },
  robinhood: { id: 4663, name: "Robinhood Chain", rpc: "https://rpc.mainnet.chain.robinhood.com", gas: "ETH", env: "RH_RPC_URL" },
  base: { id: 8453, name: "Base", rpc: "https://mainnet.base.org", gas: "ETH", env: "BASE_RPC_URL" },
  hyperevm: { id: 999, name: "HyperEVM", rpc: "https://rpc.hyperliquid.xyz/evm", gas: "HYPE", env: "HYPEREVM_RPC_URL" },
  hyperevmTestnet: { id: 998, name: "HyperEVM testnet", rpc: "https://rpc.hyperliquid-testnet.xyz/evm", gas: "HYPE", env: "HYPEREVM_TESTNET_RPC_URL" },
};

export const artifact = (path, name) =>
  JSON.parse(readFileSync(new URL(`artifacts/contracts/${path}/${name}.json`, ROOT), "utf8"));

export async function connect(chainKey, { rehearse, key }) {
  const c = CHAINS[chainKey];
  if (!c) throw new Error(`unknown chain ${chainKey}; one of ${Object.keys(CHAINS).join(", ")}`);
  const rpcUrl = rehearse ? LOCAL_RPC : (process.env[c.env] ?? c.rpc);
  const transport = http(rpcUrl);
  const probe = createPublicClient({ transport });
  const id = await probe.getChainId();
  if (!rehearse && id !== c.id) throw new Error(`expected ${c.name} (${c.id}), got chain ${id}`);
  const chain = defineChain({ id, name: c.name, nativeCurrency: { name: c.gas, symbol: c.gas, decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
  const pub = createPublicClient({ chain, transport });
  const account = privateKeyToAccount(rehearse ? TEST_KEY : key);
  const wallet = createWalletClient({ account, chain, transport });

  async function send(label, req) {
    const hash = await wallet.writeContract({ ...req, account, chain });
    const rc = await pub.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`${label} reverted (${hash})`);
    console.log(`  ${label}  ${hash}`);
    return rc;
  }
  async function deploy(label, a, args) {
    const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args, account, chain });
    const rc = await pub.waitForTransactionReceipt({ hash });
    if (rc.status !== "success" || !rc.contractAddress) throw new Error(`${label} deploy failed (${hash})`);
    console.log(`  ${label} ${rc.contractAddress}`);
    return rc.contractAddress;
  }
  const raw = (method, params) =>
    fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
  return { c, id, pub, wallet, account, send, deploy, raw, rpcUrl };
}
