// InverseToken contract client (HyperEVM) via viem.
//
// Reads are parallel eth_calls (no Multicall3 assumption on HyperEVM).
// Writes simulate first, then send, then wait for the receipt. In dry-run
// every write short-circuits to a description of the intended call.
//
// Money moves are only the token's operator functions, whose destinations
// are the token itself; there is no path here that sends USDC anywhere else.

import { createPublicClient, createWalletClient, defineChain, http } from "viem";
import { DEFAULTS, resetDue } from "./planner.mjs";
import { privateKeyToAccount } from "viem/accounts";

// Exactly the views and operator functions the runner uses, matching
// contracts/InverseToken.sol at the agent-model head. state() returns the
// IHyperCoreAccountReader.AccountState tuple: USD fields are 6-decimal
// units, prices 1e18.
export const INVERSE_TOKEN_ABI = [
  {
    type: "function",
    name: "state",
    stateMutability: "view",
    inputs: [],
    outputs: [
      {
        type: "tuple",
        components: [
          { name: "signedNotionalUsd", type: "int256" },
          { name: "perpAccountValueUsd", type: "int256" },
          { name: "spotUsdcUsd", type: "uint256" },
          { name: "markPx", type: "uint256" },
          { name: "spotPx", type: "uint256" },
          { name: "coreTime", type: "uint64" },
          { name: "l1Block", type: "uint64" },
        ],
      },
    ],
  },
  { type: "function", name: "idleUsd", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "totalAssetsUsd", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "navPerShare", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "trackingGapBps", stateMutability: "view", inputs: [], outputs: [{ type: "int256" }] },
  { type: "function", name: "queuedShares", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "isFrozen", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "queuedMintUsd", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "processMints", stateMutability: "nonpayable", inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "seeded", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "breakerTripped", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "lastCheckpointAt", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "lastResetDay", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "guardian", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "perpAsset", stateMutability: "view", inputs: [], outputs: [{ type: "uint32" }] },
  { type: "function", name: "perpDexIndex", stateMutability: "view", inputs: [], outputs: [{ type: "uint32" }] },
  {
    type: "function",
    name: "agents",
    stateMutability: "view",
    inputs: [{ type: "uint256" }],
    outputs: [{ type: "address" }],
  },
  { type: "function", name: "bridgeToCore", stateMutability: "nonpayable", inputs: [{ type: "uint256" }], outputs: [] },
  { type: "function", name: "bridgeToEvm", stateMutability: "nonpayable", inputs: [{ type: "uint256" }], outputs: [] },
  { type: "function", name: "moveToPerp", stateMutability: "nonpayable", inputs: [{ type: "uint256" }], outputs: [] },
  { type: "function", name: "moveToSpot", stateMutability: "nonpayable", inputs: [{ type: "uint256" }], outputs: [] },
  { type: "function", name: "checkpoint", stateMutability: "nonpayable", inputs: [], outputs: [] },
  {
    type: "function",
    name: "processRedemptions",
    stateMutability: "nonpayable",
    inputs: [{ type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
  { type: "function", name: "tripBreaker", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "checkTracking", stateMutability: "nonpayable", inputs: [], outputs: [{ type: "int256" }] },
];

/** USD number -> 6-decimal units, floored (never move more than planned). */
export function usdToUnits(usd) {
  return BigInt(Math.floor(usd * 1e6));
}

/** 6-decimal units (bigint) -> USD number. */
export function unitsToUsd(units) {
  return Number(units) / 1e6;
}

export function hyperEvmChain(config) {
  return defineChain({
    id: config.chainId,
    name: config.network === "mainnet" ? "HyperEVM" : "HyperEVM Testnet",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  });
}

/**
 * @param {object} config runner config
 * @param {{publicClient?: object, walletClient?: object}} [deps] injectable for tests
 */
export function createContractClient(config, deps = {}) {
  const chain = hyperEvmChain(config);
  const account = config.agentPrivateKey
    ? privateKeyToAccount(config.agentPrivateKey)
    : null;
  const publicClient =
    deps.publicClient ??
    createPublicClient({ chain, transport: http(config.rpcUrl) });
  const walletClient =
    deps.walletClient ??
    (account
      ? createWalletClient({ account, chain, transport: http(config.rpcUrl) })
      : null);
  const address = config.tokenAddress;

  const read = (functionName, args = []) =>
    publicClient.readContract({ address, abi: INVERSE_TOKEN_ABI, functionName, args });

  async function write(functionName, args = []) {
    const described = {
      functionName,
      args: args.map((a) => (typeof a === "bigint" ? a.toString() : a)),
    };
    if (config.dryRun) return { status: "dry-run", ...described, hash: null };
    if (!walletClient || !account) throw new Error(`write ${functionName}: no agent key`);
    // Simulate first so a revert (frozen, not operator, not due) costs no gas
    // and surfaces as a clean error the runner can log and retry next cycle.
    const { request, result } = await publicClient.simulateContract({
      address,
      abi: INVERSE_TOKEN_ABI,
      functionName,
      args,
      account,
    });
    const hash = await walletClient.writeContract(request);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(`write ${functionName}: tx ${hash} reverted`);
    }
    return { status: "sent", ...described, hash, result };
  }

  return {
    account,
    address,

    /**
     * Read the full token state bundle, normalized to USD numbers.
     * navPerShare / queued gross / tracking gap are optional: they can
     * revert before seeding or with residual NAV, and the runner should
     * report that rather than crash. Core reads throw.
     */
    async readState() {
      const optional = async (p) => {
        try {
          return { value: await p, error: null };
        } catch (err) {
          return { value: null, error: String(err?.shortMessage ?? err?.message ?? err) };
        }
      };
      const [
        state,
        idleUsd,
        totalAssetsUsd,
        isFrozen,
        seeded,
        breakerTripped,
        lastCheckpointAt,
        lastResetDay,
        agent0,
        agent1,
        agent2,
        navPerShare,
        queuedShares,
        trackingGap,
        queuedMint,
        guardian,
      ] = await Promise.all([
        read("state"),
        read("idleUsd"),
        read("totalAssetsUsd"),
        read("isFrozen"),
        read("seeded"),
        read("breakerTripped"),
        read("lastCheckpointAt"),
        read("lastResetDay"),
        read("agents", [0n]),
        read("agents", [1n]),
        read("agents", [2n]),
        optional(read("navPerShare")),
        optional(read("queuedShares")),
        optional(read("trackingGapBps")),
        optional(read("queuedMintUsd")),
        read("guardian"),
      ]);

      // Leverage, the queue's gross value and whether a rebalance is due are worked out here
      // from what the token stores, the same way the contract does internally; the token
      // dropped those views (20 Dec 2026) to stay under the contract size limit.
      const absN = state.signedNotionalUsd < 0n ? -state.signedNotionalUsd : state.signedNotionalUsd;
      const leverageBps = totalAssetsUsd > 0n ? (absN * 10000n) / totalAssetsUsd : 0n;
      const queuedGross =
        queuedShares.value === null || navPerShare.value === null
          ? { value: null, error: queuedShares.error ?? navPerShare.error }
          : { value: (queuedShares.value * navPerShare.value + 10n ** 30n - 1n) / 10n ** 30n, error: null };
      const lev = Number(leverageBps);
      const rebalanceDue =
        seeded &&
        (state.signedNotionalUsd > 0n ||
          lev < DEFAULTS.bandLowBps ||
          lev > DEFAULTS.bandHighBps ||
          resetDue(new Date(), Number(lastResetDay)));
      // The token's isOperator view went internal (20 Dec 2026, size limit); a key is an operator
      // exactly when it is the guardian or sits in one of the three agent slots, as on chain.
      const me = config.agentAddress?.toLowerCase();
      const isOperator = me
        ? { value: [guardian, agent0, agent1, agent2].some((a) => String(a).toLowerCase() === me), error: null }
        : { value: null, error: "no agent key configured" };
      return {
        signedNotionalUsd: unitsToUsd(state.signedNotionalUsd),
        perpAccountValueUsd: unitsToUsd(state.perpAccountValueUsd),
        spotUsdcUsd: unitsToUsd(state.spotUsdcUsd),
        markPx: Number(state.markPx) / 1e18,
        spotPx: Number(state.spotPx) / 1e18,
        coreTime: Number(state.coreTime),
        l1Block: Number(state.l1Block),
        idleUsd: unitsToUsd(idleUsd),
        navUsd: unitsToUsd(totalAssetsUsd),
        navPerShare: navPerShare.value === null ? null : Number(navPerShare.value) / 1e18,
        leverageBps: Number(leverageBps),
        rebalanceDue,
        trackingGapBps: trackingGap.value === null ? null : Number(trackingGap.value),
        queuedGrossUsd: queuedGross.value === null ? null : unitsToUsd(queuedGross.value),
        queuedMintUsd: queuedMint.value === null ? 0 : unitsToUsd(queuedMint.value),
        isFrozen,
        seeded,
        breakerTripped,
        lastCheckpointAt: Number(lastCheckpointAt),
        lastResetDay: Number(lastResetDay),
        agents: [agent0, agent1, agent2],
        isOperator: isOperator.value,
        readErrors: {
          navPerShare: navPerShare.error,
          queuedGrossUsd: queuedGross.error,
          trackingGapBps: trackingGap.error,
          isOperator: isOperator.error,
        },
      };
    },

    /**
     * Fail closed if config disagrees with the token's immutable market.
     * Note the contract's perpAsset is the precompile READ index (xyz NVDA:
     * 10002), not the order asset id (110002); config derives both.
     */
    async validateOnChainConfig() {
      const [perpAsset, perpDexIndex] = await Promise.all([
        read("perpAsset"),
        read("perpDexIndex"),
      ]);
      if (Number(perpDexIndex) !== config.perpDexIndex) {
        throw new Error(
          `contract perpDexIndex ${perpDexIndex} != PERP_DEX_INDEX ${config.perpDexIndex}`,
        );
      }
      if (Number(perpAsset) !== config.perpReadIndex) {
        throw new Error(
          `contract perpAsset (read index) ${perpAsset} != derived read index ` +
            `${config.perpReadIndex} (asset id ${config.perpAssetId}); check PERP_ASSET_ID/PERP_DEX_INDEX`,
        );
      }
      return { perpAsset: Number(perpAsset), perpDexIndex: Number(perpDexIndex) };
    },

    bridgeToCore: (usd) => write("bridgeToCore", [usdToUnits(usd)]),
    bridgeToEvm: (usd) => write("bridgeToEvm", [usdToUnits(usd)]),
    moveToPerp: (usd) => write("moveToPerp", [usdToUnits(usd)]),
    moveToSpot: (usd) => write("moveToSpot", [usdToUnits(usd)]),
    checkpoint: () => write("checkpoint", []),
    processRedemptions: (n) => write("processRedemptions", [BigInt(n)]),
    processMints: (n) => write("processMints", [BigInt(n)]),
    tripBreaker: () => write("tripBreaker", []),
  };
}
