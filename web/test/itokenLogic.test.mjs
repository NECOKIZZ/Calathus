// Unit tests for reading an i token buy or sale from its receipt. Node strips the types from itokenLogic.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { buyResult, itokenEvents, sellResult } from "../src/itokenLogic.ts";

const TOKEN = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const ME = "0x3333333333333333333333333333333333333333";
const E18 = 10n ** 18n;

function log(eventName, args, data, address = TOKEN) {
  const ev = itokenEvents.find((e) => e.name === eventName);
  const nonIndexed = ev.inputs.filter((i) => !i.indexed);
  return {
    address,
    topics: encodeEventTopics({ abi: itokenEvents, eventName, args }),
    data: encodeAbiParameters(nonIndexed, data),
  };
}

test("a buy that went through reports the shares from the receipt, not the simulation", () => {
  const rc = { logs: [log("Minted", { payer: ME, receiver: ME }, [100_000_000n, 3n * E18, 50_000n])] };
  assert.deepEqual(buyResult(rc, TOKEN, ME), { shares: 3n * E18, queueId: null });
});

test("a buy that waited reports its queue id, even if the simulation said it would go through", () => {
  const rc = { logs: [log("MintQueued", { id: 7n, payer: ME, receiver: ME }, [100_000_000n])] };
  assert.deepEqual(buyResult(rc, TOKEN, ME), { shares: 0n, queueId: 7n });
});

test("events from another contract or payer are ignored", () => {
  const rc = { logs: [log("Minted", { payer: ME, receiver: ME }, [1n, 5n, 0n], OTHER), log("Minted", { payer: OTHER, receiver: OTHER }, [1n, 9n, 0n])] };
  assert.deepEqual(buyResult(rc, TOKEN, ME), { shares: 0n, queueId: null });
});

test("a sale reports what was paid now and what waits in the queue", () => {
  const rc = {
    logs: [
      log("Redeemed", { owner: ME, receiver: ME }, [2n * E18, 20_000_000n, 20_000n, 0n, 10_000n]),
      log("RedeemQueued", { id: 4n, owner: ME, receiver: ME }, [E18]),
    ],
  };
  assert.deepEqual(sellResult(rc, TOKEN, ME), { paidUsd: 20_000_000n, queuedShares: E18 });
  assert.deepEqual(sellResult(null, TOKEN, ME), { paidUsd: 0n, queuedShares: 0n });
});
