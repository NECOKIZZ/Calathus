// The shared failure reader: every screen's error line comes from reasonOf, so it must name the
// real reason for each shape of error viem and the wallet hand back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { ContractFunctionExecutionError, ContractFunctionRevertedError, parseAbi } from "viem";

const out = join(mkdtempSync(join(process.cwd(), "node_modules", ".errors-test-")), "errors.mjs");
await build({ entryPoints: ["src/errors.ts"], bundle: true, format: "esm", platform: "node", outfile: out, packages: "external", logLevel: "silent" });
const { reasonOf } = await import(out);

const wrap = (cause) => new ContractFunctionExecutionError(cause, { abi: [], functionName: "zapCreate" });

test("a token's require message is read, not shown as 'Error'", () => {
  const abi = parseAbi(["error Error(string)"]);
  const data = "0x08c379a0" + "0000000000000000000000000000000000000000000000000000000000000020" + "0000000000000000000000000000000000000000000000000000000000000026" + Buffer.from("ERC20: transfer amount exceeds balance").toString("hex").padEnd(128, "0");
  const e = wrap(new ContractFunctionRevertedError({ abi, data, functionName: "zapCreate" }));
  assert.match(reasonOf(e, "USDC"), /doesn't hold enough USDC/);
});

test("an error the call's ABI didn't list is named from the contracts", () => {
  const e = wrap(new ContractFunctionRevertedError({ abi: [], data: "0xa8cab3d1", functionName: "mint" }));
  assert.match(reasonOf(e), /paused for a moment while its money moves/);
  const seed = wrap(new ContractFunctionRevertedError({ abi: [], data: "0xdea6e721" + "0".repeat(128), functionName: "fill" }));
  assert.match(reasonOf(seed), /hasn't reached its target/);
});

test("a decoded custom error gets its plain words", () => {
  // a decoded name maps through REASONS; an unknown one is still named, with its arguments
  assert.match(reasonOf({ cause: { data: { errorName: "NotExpired", args: [] } } }), /Refunds open once/);
  assert.equal(reasonOf({ cause: { data: { errorName: "Mystery", args: [1n] } } }), "The contract refused this: Mystery (1).");
});

test("declines, busy wallets and long library text", () => {
  assert.equal(reasonOf({ code: 4001 }), "You declined in your wallet.");
  assert.equal(reasonOf({ cause: { code: 4001 } }), "You declined in your wallet.");
  assert.equal(reasonOf({ code: -32002, message: "x" }), "Your wallet already has a request open. Check it.");
  assert.equal(reasonOf(new Error("First line.\nRequest body: {…}")), "First line.");
});

test("raw revert data from a replayed call: a require message and a panic are read out", () => {
  const msg = Buffer.from("ERC20: transfer amount exceeds balance").toString("hex").padEnd(128, "0");
  const raw = "0x08c379a0" + "0".repeat(62) + "20" + "0".repeat(62) + "26" + msg;
  assert.match(reasonOf({ cause: { data: raw } }, "USDC"), /doesn't hold enough USDC/);
  const panic = "0x4e487b71" + "0".repeat(62) + "11";
  assert.match(reasonOf({ cause: { data: panic } }), /internal check \(panic 17\)/);
  assert.match(reasonOf({ cause: { data: "0x19abf40e" } }), /prices haven't been updated/);
});
