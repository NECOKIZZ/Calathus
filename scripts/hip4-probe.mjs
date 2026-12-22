// HIP-4 on HyperEVM, checked against the real chain (docs/HIP4.md).
//
//   read   Read-only, nothing sent. Places OutcomeReadProbe's code by state override and runs it as
//          one eth_call: it deploys our real HyperEvmOutcomeReader inside the call and reads an
//          account's outcome shares and USDC, the side's best bid and ask, the outcome's status and
//          the L1 block. The script reads the same things from Hyperliquid's info API and compares.
//            node scripts/hip4-probe.mjs read [account] [outcome] [side]
//
//   order  Testnet only. Deploys OutcomeProbe, funds its HyperCore account with USDC from the
//          wallet's own HyperCore spot balance (a spotSend the wallet signs, because Circle's testnet
//          bridge only credits accounts that exist on mainnet), sends ONE immediate-or-cancel order on
//          an outcome side from the contract through CoreWriter, waits, and reads the contract's
//          balances to see whether it filled. Then it sends the shares back as a sale and the USDC
//          home. This is the spec's open question: can a contract trade an outcome?
//            PROBE_KEY=0x… node scripts/hip4-probe.mjs order <outcome> <side> <shares> [maxPrice]
//
// `npm run build` first.
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, encodeFunctionData, decodeFunctionResult, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const RPC = process.env.HYPEREVM_TESTNET_RPC_URL ?? "https://rpc.hyperliquid-testnet.xyz/evm";
const INFO = "https://api.hyperliquid-testnet.xyz/info";
const EXCHANGE = "https://api.hyperliquid-testnet.xyz/exchange";
const art = (name) => JSON.parse(readFileSync(new URL(`../artifacts/contracts/probe/OutcomeProbe.sol/${name}.json`, import.meta.url), "utf8"));

const info = (body) =>
  fetch(INFO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => {
    if (!r.ok) throw new Error(`${body.type}: HTTP ${r.status}`);
    return r.json();
  });
const rpc = (method, params) =>
  fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readProbe(account, outcome, side) {
  const a = art("OutcomeReadProbe");
  const HOST = "0x00000000000000000000000000000000c0ffee04";
  const data = encodeFunctionData({ abi: a.abi, functionName: "run", args: [account, outcome, side] });
  const res = await rpc("eth_call", [{ to: HOST, data, gas: "0x1c9c380" }, "latest", { [HOST]: { code: a.deployedBytecode } }]);
  if (res.error) throw new Error(`probe reverted: ${JSON.stringify(res.error)}`);
  return decodeFunctionResult({ abi: a.abi, functionName: "run", data: res.result });
}

async function apiView(account, outcome, side) {
  const enc = outcome * 10 + side;
  const [spot, book] = await Promise.all([info({ type: "spotClearinghouseState", user: account }), info({ type: "l2Book", coin: `#${enc}` })]);
  const bal = (coin) => Number(spot.balances.find((b) => b.coin === coin)?.total ?? 0);
  return { shares: bal(`+${enc}`), usdc: bal("USDC"), bid: Number(book?.levels?.[0]?.[0]?.px ?? 0), ask: Number(book?.levels?.[1]?.[0]?.px ?? 0) };
}

async function read([account, outcome, side]) {
  // defaults: a live testnet binary and an account seen holding it on 22 Dec 2026
  account ??= "0x97dff7fb90ecf7b6d9da2c94296bfb10c62f9632";
  outcome = Number(outcome ?? 12891);
  side = Number(side ?? 0);
  const [r, api] = await Promise.all([readProbe(account, outcome, side), apiView(account, outcome, side)]);
  const [shares, usdc8, bid, ask, status, question, l1] = r;
  const rows = [
    ["shares", Number(shares) / 1e5, api.shares],
    ["USDC", Number(usdc8) / 1e8, api.usdc],
    ["best bid", Number(bid) / 1e8, api.bid],
    ["best ask", Number(ask) / 1e8, api.ask],
  ];
  console.log(`HyperEVM testnet, read-only. Outcome ${outcome} side ${side} (asset ${100_000_000 + outcome * 10 + side}), account ${account}\n`);
  let bad = 0;
  for (const [k, chain, apiV] of rows) {
    const ok = Math.abs(chain - apiV) < 1e-6;
    if (!ok) bad++;
    console.log(`  ${k.padEnd(9)} chain ${String(chain).padEnd(14)} api ${String(apiV).padEnd(14)} ${ok ? "same" : "DIFFERENT"}`);
  }
  console.log(`  status    ${status} (1 trading, 2 or 3 settled)   question ${question === 0xffffffff ? "none" : question}   L1 block ${l1}`);
  if (bad) {
    console.log(`\n${bad} read(s) differ. A trade or a book change between the two reads can do that; run again.`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------- order (testnet)
async function order([outcome, side, shares, maxPrice]) {
  const key = process.env.PROBE_KEY;
  if (!key) throw new Error("PROBE_KEY is not set");
  outcome = Number(outcome);
  side = Number(side);
  shares = BigInt(shares ?? 2);
  const account = privateKeyToAccount(key);
  const chain = defineChain({ id: 998, name: "HyperEVM testnet", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
  const pub = createPublicClient({ chain, transport: http(RPC) });
  const wallet = createWalletClient({ account, chain, transport: http(RPC) });
  const Probe = art("OutcomeProbe");
  const enc = outcome * 10 + side;
  const book = await info({ type: "l2Book", coin: `#${enc}` });
  const ask = Number(book?.levels?.[1]?.[0]?.px ?? 0);
  if (!ask) throw new Error(`#${enc} has no ask on testnet right now`);
  const limit = Number(maxPrice ?? Math.min(0.99, ask * 1.01));
  const px = BigInt(Math.floor(limit * 1e5)) * 1000n;
  const needUsd = Math.ceil(Number(shares) * limit * 100) / 100 + 1; // + $1 in case opening the account costs it
  console.log(`Wallet ${account.address}. Buying ${shares} shares of #${enc} at up to ${Number(px) / 1e8} (ask ${ask}); needs about $${needUsd} on HyperCore.`);

  // 1. Deploy the probe (it stays small enough for a normal HyperEVM block).
  const hash = await wallet.deployContract({ abi: Probe.abi, bytecode: Probe.bytecode });
  const rc = await pub.waitForTransactionReceipt({ hash });
  const probe = rc.contractAddress;
  console.log(`1. OutcomeProbe ${probe} (tx ${hash})`);

  // 2. Fund its HyperCore account from the wallet's HyperCore spot USDC (user-signed spotSend).
  await spotSendUsdc(account, probe, needUsd);
  console.log(`2. Sent $${needUsd} USDC on HyperCore to the probe`);
  for (let i = 0; i < 20; i++) {
    const s = await info({ type: "spotClearinghouseState", user: probe });
    if (Number(s.balances.find((b) => b.coin === "USDC")?.total ?? 0) > 0) break;
    await sleep(1500);
  }
  const before = await probeBalances(pub, probe, Probe.abi, outcome, side);
  console.log(`   probe on Core: ${before.shares} shares, $${before.usdc}`);

  // 3. The order, from the contract through CoreWriter.
  const h3 = await wallet.writeContract({ address: probe, abi: Probe.abi, functionName: "order", args: [outcome, side, true, px, shares] });
  await pub.waitForTransactionReceipt({ hash: h3 });
  console.log(`3. IOC buy sent by the contract (tx ${h3}); waiting 20 s`);
  await sleep(20_000);
  const after = await probeBalances(pub, probe, Probe.abi, outcome, side);
  const fills = await info({ type: "userFills", user: probe });
  console.log(`   probe on Core: ${after.shares} shares, $${after.usdc}`);
  console.log(`   fills on the probe's account: ${JSON.stringify(fills.slice(0, 3))}`);
  const filled = after.shares - before.shares;
  console.log(filled > 0 ? `\nYES: a contract bought ${filled} shares of an outcome through CoreWriter.` : `\nNO FILL. Either the book moved or Core dropped the action; see fills above.`);

  // 4. Sell back and bring the USDC home (best effort).
  if (filled > 0) {
    const bid = Number((await info({ type: "l2Book", coin: `#${enc}` }))?.levels?.[0]?.[0]?.px ?? 0);
    if (bid) {
      const sellPx = BigInt(Math.ceil(bid * 0.99 * 1e5)) * 1000n;
      const h4 = await wallet.writeContract({ address: probe, abi: Probe.abi, functionName: "order", args: [outcome, side, false, sellPx, BigInt(filled)] });
      await pub.waitForTransactionReceipt({ hash: h4 });
      await sleep(20_000);
      const sold = await probeBalances(pub, probe, Probe.abi, outcome, side);
      console.log(`4. IOC sale sent by the contract (tx ${h4}): ${sold.shares} shares, $${sold.usdc} left on Core`);
    }
  }
  const end = await probeBalances(pub, probe, Probe.abi, outcome, side);
  const home = Math.floor(end.usdc * 100) / 100;
  if (home > 0) {
    const h5 = await wallet.writeContract({ address: probe, abi: Probe.abi, functionName: "usdcToEvm", args: [BigInt(Math.round(home * 1e6))] });
    await pub.waitForTransactionReceipt({ hash: h5 });
    console.log(`5. $${home} sent from the probe's Core account to HyperEVM (tx ${h5}); sweep it with sweep(usdc) later.`);
  }
}

async function probeBalances(pub, probe, abi, outcome, side) {
  const [w, u] = await pub.readContract({ address: probe, abi, functionName: "balances", args: [outcome, side] });
  return { shares: Number(w) / 1e5, usdc: Number(u) / 1e8 };
}

/** Hyperliquid's user-signed spotSend (EIP-712, "HyperliquidTransaction:SpotSend"), testnet. */
async function spotSendUsdc(account, destination, amount) {
  const meta = await info({ type: "spotMeta" });
  const usdcTok = meta.tokens.find((t) => t.name === "USDC");
  const action = {
    type: "spotSend",
    signatureChainId: "0x66eee",
    hyperliquidChain: "Testnet",
    destination: destination.toLowerCase(),
    token: `USDC:${usdcTok.tokenId}`,
    amount: String(amount),
    time: Date.now(),
  };
  const signature = await account.signTypedData({
    domain: { name: "HyperliquidSignTransaction", version: "1", chainId: 0x66eee, verifyingContract: "0x0000000000000000000000000000000000000000" },
    types: {
      "HyperliquidTransaction:SpotSend": [
        { name: "hyperliquidChain", type: "string" },
        { name: "destination", type: "string" },
        { name: "token", type: "string" },
        { name: "amount", type: "string" },
        { name: "time", type: "uint64" },
      ],
    },
    primaryType: "HyperliquidTransaction:SpotSend",
    message: { hyperliquidChain: action.hyperliquidChain, destination: action.destination, token: action.token, amount: action.amount, time: BigInt(action.time) },
  });
  const sig = { r: signature.slice(0, 66), s: "0x" + signature.slice(66, 130), v: parseInt(signature.slice(130, 132), 16) };
  const res = await fetch(EXCHANGE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, nonce: action.time, signature: sig }) }).then((r) => r.json());
  if (res.status !== "ok") throw new Error(`spotSend refused: ${JSON.stringify(res)}`);
}

const [mode, ...args] = process.argv.slice(2);
if (mode === "read") await read(args);
else if (mode === "order") await order(args);
else {
  console.error("usage: node scripts/hip4-probe.mjs read [account] [outcome] [side] | order <outcome> <side> <shares> [maxPrice]");
  process.exit(1);
}
void parseAbi;
