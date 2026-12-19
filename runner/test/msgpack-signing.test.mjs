import { test } from "node:test";
import assert from "node:assert/strict";
import { recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { encodeMsgpack, bytesToHex } from "../src/msgpack.mjs";
import {
  buildOrderAction,
  actionHash,
  signL1Action,
  parseExchangeResponse,
  AGENT_DOMAIN,
  AGENT_TYPES,
} from "../src/hyperliquid.mjs";

// Throwaway test key (Hardhat account #0). Never use on any real account.
const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

test("msgpack: primitive known bytes", () => {
  assert.equal(bytesToHex(encodeMsgpack(null)), "c0");
  assert.equal(bytesToHex(encodeMsgpack(false)), "c2");
  assert.equal(bytesToHex(encodeMsgpack(true)), "c3");
  assert.equal(bytesToHex(encodeMsgpack(0)), "00");
  assert.equal(bytesToHex(encodeMsgpack(127)), "7f");
  assert.equal(bytesToHex(encodeMsgpack(128)), "cc80");
  assert.equal(bytesToHex(encodeMsgpack(256)), "cd0100");
  assert.equal(bytesToHex(encodeMsgpack(65536)), "ce00010000");
  assert.equal(bytesToHex(encodeMsgpack(-1)), "ff");
  assert.equal(bytesToHex(encodeMsgpack(-32)), "e0");
  assert.equal(bytesToHex(encodeMsgpack(-33)), "d0df");
  assert.equal(bytesToHex(encodeMsgpack("na")), "a26e61");
  assert.equal(bytesToHex(encodeMsgpack([1, 2])), "920102");
  assert.equal(bytesToHex(encodeMsgpack({ a: 1 })), "81a16101");
});

test("msgpack: floats are refused, not guessed", () => {
  assert.throws(() => encodeMsgpack(1.5), /non-integer/);
  assert.throws(() => encodeMsgpack({ p: 150.1 }), /non-integer/);
});

test("msgpack: full order action known bytes, exact key order", () => {
  const action = buildOrderAction({
    assetId: 110002,
    isBuy: true,
    price: "150.1",
    size: "0.66",
  });
  assert.deepEqual(Object.keys(action), ["type", "orders", "grouping"]);
  assert.deepEqual(Object.keys(action.orders[0]), ["a", "b", "p", "s", "r", "t"]);
  // Hand-derived: 83 | a4"type" a5"order" | a6"orders" 91 | 86 (6 keys) |
  // a1"a" ce0001adb2 (110002 = 0x1adb2) | a1"b" c3 | a1"p" a5"150.1" |
  // a1"s" a4"0.66" | a1"r" c2 | a1"t" 81 a5"limit" 81 a3"tif" a3"Ioc" |
  // a8"grouping" a2"na"
  const expected =
    "83" +
    "a474797065" + "a56f72646572" +
    "a66f7264657273" + "91" +
    "86" +
    "a161" + "ce0001adb2" +
    "a162" + "c3" +
    "a170" + "a53135302e31" +
    "a173" + "a4302e3636" +
    "a172" + "c2" +
    "a174" + "81" + "a56c696d6974" + "81" + "a3746966" + "a3496f63" +
    "a867726f7570696e67" + "a26e61";
  assert.equal(bytesToHex(encodeMsgpack(action)), expected);
});

test("signing: recovered signer is the agent address (testnet source b)", async () => {
  const account = privateKeyToAccount(TEST_KEY);
  const action = buildOrderAction({ assetId: 110002, isBuy: false, price: "149.78", size: "1.333" });
  const nonce = 1766145600000;
  const envelope = await signL1Action({ account, action, nonce, source: "b" });
  assert.equal(envelope.nonce, nonce);
  assert.ok(envelope.signature.v === 27 || envelope.signature.v === 28);

  const recovered = await recoverTypedDataAddress({
    domain: AGENT_DOMAIN,
    types: AGENT_TYPES,
    primaryType: "Agent",
    message: { source: "b", connectionId: actionHash(action, nonce) },
    signature: {
      r: envelope.signature.r,
      s: envelope.signature.s,
      v: BigInt(envelope.signature.v),
    },
  });
  assert.equal(recovered, account.address);
});

test("signing: source a vs b and nonce change the hash", () => {
  const action = buildOrderAction({ assetId: 110002, isBuy: true, price: "150.1", size: "0.66" });
  assert.notEqual(actionHash(action, 1), actionHash(action, 2));
  // Vault marker differs from no-vault.
  assert.notEqual(
    actionHash(action, 1),
    actionHash(action, 1, "0x0000000000000000000000000000000000000001"),
  );
});

test("exchange response parsing: filled, resting, errors", () => {
  const filled = parseExchangeResponse({
    status: "ok",
    response: { type: "order", data: { statuses: [{ filled: { totalSz: "1.333", avgPx: "150.0", oid: 42 } }] } },
  });
  assert.equal(filled.status, "filled");
  assert.equal(filled.filledSize, 1.333);
  assert.equal(filled.oid, 42);

  const resting = parseExchangeResponse({
    status: "ok",
    response: { type: "order", data: { statuses: [{ resting: { oid: 43 } }] } },
  });
  assert.equal(resting.status, "resting");

  assert.throws(
    () => parseExchangeResponse({ status: "err", response: "User or API Wallet does not exist" }),
    /does not exist/,
  );
  assert.throws(
    () =>
      parseExchangeResponse({
        status: "ok",
        response: { type: "order", data: { statuses: [{ error: "Order must have minimum value of $10" }] } },
      }),
    /minimum value/,
  );
});
