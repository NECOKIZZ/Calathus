// Hyperliquid info + exchange clients for the agent runner.
//
// Trading only. This module deliberately contains no withdrawal, transfer or
// approve-agent code paths: the agent key is trade-only on Hyperliquid, and
// money moves happen through the InverseToken contract's own operator
// functions (see contract.mjs), which can only shuffle the token's USDC
// between its own balances.
//
// L1 action signing (Hyperliquid docs / official SDK): msgpack-encode the
// action in exact key order, append the nonce as uint64 big-endian and a
// vault marker byte (0x00 = no vault), keccak256 that as `connectionId`,
// then EIP-712 sign Agent{source, connectionId} under domain
// {name:"Exchange", version:"1", chainId:1337, verifyingContract:0x0}.
// `source` is "a" on mainnet and "b" on testnet.

import { keccak256, parseSignature } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { encodeMsgpack } from "./msgpack.mjs";

export const AGENT_DOMAIN = Object.freeze({
  name: "Exchange",
  version: "1",
  chainId: 1337,
  verifyingContract: "0x0000000000000000000000000000000000000000",
});

export const AGENT_TYPES = Object.freeze({
  Agent: [
    { name: "source", type: "string" },
    { name: "connectionId", type: "bytes32" },
  ],
});

/**
 * Build an IOC limit order action in Hyperliquid's exact key order:
 * type, orders, grouping; per order a, b, p, s, r, t. Key order is part of
 * the signed hash, so do not reorder or spread into this object.
 */
export function buildOrderAction({ assetId, isBuy, price, size }) {
  return {
    type: "order",
    orders: [
      {
        a: assetId,
        b: isBuy,
        p: String(price),
        s: String(size),
        r: false, // never reduce-only: the hedge must be able to flip sign
        t: { limit: { tif: "Ioc" } },
      },
    ],
    grouping: "na",
  };
}

/**
 * connectionId hash for an L1 action.
 * @param {object} action
 * @param {number|bigint} nonce milliseconds since epoch in practice
 * @param {string|null} [vaultAddress] null for the token's own account
 * @returns {`0x${string}`} keccak256 hex
 */
export function actionHash(action, nonce, vaultAddress = null) {
  const encoded = encodeMsgpack(action);
  const nonceBytes = new Uint8Array(8);
  let rest = BigInt(nonce);
  for (let i = 7; i >= 0; i--) {
    nonceBytes[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  let tail;
  if (vaultAddress) {
    const addr = vaultAddress.replace(/^0x/, "");
    if (!/^[0-9a-fA-F]{40}$/.test(addr)) throw new Error(`bad vault address ${vaultAddress}`);
    tail = new Uint8Array(21);
    tail[0] = 0x01;
    for (let i = 0; i < 20; i++) tail[i + 1] = parseInt(addr.slice(i * 2, i * 2 + 2), 16);
  } else {
    tail = Uint8Array.from([0x00]);
  }
  const preimage = new Uint8Array(encoded.length + nonceBytes.length + tail.length);
  preimage.set(encoded, 0);
  preimage.set(nonceBytes, encoded.length);
  preimage.set(tail, encoded.length + nonceBytes.length);
  return keccak256(preimage);
}

/**
 * Sign an L1 action with the agent key. Returns the /exchange envelope.
 * @param {{account: object, action: object, nonce: number, source: 'a'|'b',
 *          vaultAddress?: string|null}} input
 */
export async function signL1Action({ account, action, nonce, source, vaultAddress = null }) {
  if (source !== "a" && source !== "b") throw new Error(`bad agent source ${source}`);
  const connectionId = actionHash(action, nonce, vaultAddress);
  const signatureHex = await account.signTypedData({
    domain: AGENT_DOMAIN,
    types: AGENT_TYPES,
    primaryType: "Agent",
    message: { source, connectionId },
  });
  const { r, s, v } = parseSignature(signatureHex);
  return {
    action,
    nonce,
    signature: { r, s, v: Number(v) },
    ...(vaultAddress ? { vaultAddress } : {}),
  };
}

/** Parse a /exchange order response; throws on any error status. */
export function parseExchangeResponse(json) {
  if (!json || typeof json !== "object") throw new Error("exchange: empty response");
  if (json.status === "err") throw new Error(`exchange error: ${json.response ?? "unknown"}`);
  const statuses = json.response?.data?.statuses;
  if (!Array.isArray(statuses) || statuses.length === 0) {
    throw new Error(`exchange: unexpected response ${JSON.stringify(json).slice(0, 300)}`);
  }
  const first = statuses[0];
  if (first.error) throw new Error(`exchange order error: ${first.error}`);
  if (first.filled) {
    return {
      status: "filled",
      filledSize: Number(first.filled.totalSz),
      avgPx: Number(first.filled.avgPx),
      oid: first.filled.oid ?? null,
      raw: json,
    };
  }
  if (first.resting) {
    // IOC orders should not rest; surface it rather than assuming a fill.
    return { status: "resting", filledSize: 0, avgPx: null, oid: first.resting.oid ?? null, raw: json };
  }
  throw new Error(`exchange: unknown order status ${JSON.stringify(first).slice(0, 200)}`);
}

/**
 * Create the Hyperliquid client.
 * @param {object} config runner config (hlApiUrl, agentSource, dryRun, ...)
 * @param {{fetchImpl?: typeof fetch, nowFn?: () => number}} [deps]
 */
export function createHyperliquidClient(config, deps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowFn = deps.nowFn ?? (() => Date.now());
  const account = config.agentPrivateKey
    ? privateKeyToAccount(config.agentPrivateKey)
    : null;

  async function post(path, body) {
    const res = await fetchImpl(`${config.hlApiUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`hyperliquid ${path}: HTTP ${res.status}, non-JSON body`);
    }
    if (!res.ok) {
      throw new Error(`hyperliquid ${path}: HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    return json;
  }

  const info = (body) => post("/info", body);

  return {
    account,
    info,

    /** Perp clearinghouse state for a dex (dex name omitted = main dex). */
    clearinghouseState(user, dexName) {
      return info({
        type: "clearinghouseState",
        user,
        ...(dexName ? { dex: dexName } : {}),
      });
    },

    spotClearinghouseState(user) {
      return info({ type: "spotClearinghouseState", user });
    },

    /** [meta, assetCtxs] for a dex; meta.universe[i] is index i in that dex. */
    metaAndAssetCtxs(dexName) {
      return info({ type: "metaAndAssetCtxs", ...(dexName ? { dex: dexName } : {}) });
    },

    perpDexs() {
      return info({ type: "perpDexs" });
    },

    /**
     * Validate configured coin / asset id / szDecimals against live meta.
     * Fails closed on any mismatch: trading the wrong asset id is the one
     * mistake an agent key can actually make. Reads only; safe in dry-run.
     */
    async validateMarket() {
      const [meta, ctxs] = await this.metaAndAssetCtxs(config.dexName);
      const universe = meta?.universe;
      if (!Array.isArray(universe)) throw new Error("validateMarket: meta has no universe");
      let index = universe.findIndex((u) => u.name === config.coin);
      if (index === -1 && config.dexName) {
        // Some dex metas list bare names; accept a unique suffix match only.
        const suffix = config.coin.split(":")[1];
        const matches = universe
          .map((u, i) => [u, i])
          .filter(([u]) => u.name === suffix);
        if (matches.length === 1) index = matches[0][1];
      }
      if (index === -1) {
        throw new Error(`validateMarket: coin ${config.coin} not in ${config.dexName || "main"} dex meta`);
      }
      const entry = universe[index];
      const expectedAssetId = config.dexName
        ? 100000 + config.perpDexIndex * 10000 + index
        : index;
      if (expectedAssetId !== config.perpAssetId) {
        throw new Error(
          `validateMarket: PERP_ASSET_ID ${config.perpAssetId} != meta-derived ${expectedAssetId} ` +
            `for ${config.coin} (dex ${config.perpDexIndex}, index ${index})`,
        );
      }
      if (entry.szDecimals !== config.szDecimals) {
        throw new Error(
          `validateMarket: SZ_DECIMALS ${config.szDecimals} != meta szDecimals ${entry.szDecimals} for ${config.coin}`,
        );
      }
      const ctx = Array.isArray(ctxs) ? ctxs[index] : null;
      return {
        coin: config.coin,
        indexInMeta: index,
        assetId: expectedAssetId,
        szDecimals: entry.szDecimals,
        markPx: ctx?.markPx !== undefined ? Number(ctx.markPx) : null,
        maxLeverage: entry.maxLeverage ?? null,
      };
    },

    /**
     * Place one IOC limit order signed by the agent key. In dry-run this
     * sends nothing and returns the intended order.
     */
    async placeIocOrder({ assetId, isBuy, price, size }) {
      const action = buildOrderAction({ assetId, isBuy, price, size });
      if (config.dryRun) {
        return { status: "dry-run", action, filledSize: 0, avgPx: null, oid: null };
      }
      if (!account) throw new Error("placeIocOrder: no agent key configured");
      const nonce = nowFn();
      const envelope = await signL1Action({
        account,
        action,
        nonce,
        source: config.agentSource,
      });
      const json = await post("/exchange", envelope);
      return parseExchangeResponse(json);
    },
  };
}

/** Position for a coin from a clearinghouseState response, or null. */
export function positionOf(clearinghouse, coin) {
  const positions = clearinghouse?.assetPositions ?? [];
  const found = positions.find((p) => p.position?.coin === coin);
  if (!found) return null;
  const p = found.position;
  return {
    coin: p.coin,
    szi: Number(p.szi),
    positionValueUsd: Number(p.positionValue),
    unrealizedPnlUsd: Number(p.unrealizedPnl),
    marginUsedUsd: Number(p.marginUsed),
  };
}

/** Spot USDC total from a spotClearinghouseState response. */
export function spotUsdcOf(spotState) {
  const balances = spotState?.balances ?? [];
  const usdc = balances.find((b) => b.coin === "USDC");
  return usdc ? Number(usdc.total) : 0;
}
