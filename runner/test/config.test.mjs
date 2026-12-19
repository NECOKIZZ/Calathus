import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, parseEnvFile, redactedConfig } from "../src/config.mjs";

const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const validEnv = {
  TOKEN_ADDRESS: "0x1111111111111111111111111111111111111111",
  COIN: "xyz:NVDA",
  PERP_DEX_INDEX: "1",
  PERP_ASSET_ID: "110002",
  PERP_READ_INDEX: "10002",
  SZ_DECIMALS: "3",
};

test("config: dry-run and testnet by default, no key needed", () => {
  const config = loadConfig({ ...validEnv });
  assert.equal(config.network, "testnet");
  assert.equal(config.dryRun, true);
  assert.equal(config.chainId, 998);
  assert.equal(config.agentSource, "b");
  assert.equal(config.agentAddress, null);
  assert.equal(config.perpReadIndex, 10002);
  assert.equal(config.indexInMeta, 2);
  assert.equal(config.dexName, "xyz");
});

test("config: only DRY_RUN=false disables dry-run", () => {
  for (const value of ["true", "0", "no", "yes", ""]) {
    const config = loadConfig({ ...validEnv, DRY_RUN: value });
    assert.equal(config.dryRun, true, `DRY_RUN=${value} must stay dry`);
  }
  const live = loadConfig({ ...validEnv, DRY_RUN: "false", AGENT_PRIVATE_KEY: TEST_KEY });
  assert.equal(live.dryRun, false);
  assert.equal(live.agentAddress, "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
});

test("config: live without a key fails closed", () => {
  assert.throws(() => loadConfig({ ...validEnv, DRY_RUN: "false" }), /AGENT_PRIVATE_KEY/);
});

test("config: mainnet needs both explicit opt-ins", () => {
  assert.throws(
    () => loadConfig({ ...validEnv, NETWORK: "mainnet", AGENT_PRIVATE_KEY: TEST_KEY }),
    /ALLOW_MAINNET/,
  );
  assert.throws(
    () =>
      loadConfig({
        ...validEnv,
        NETWORK: "mainnet",
        ALLOW_MAINNET: "I_UNDERSTAND_MAINNET",
        AGENT_PRIVATE_KEY: TEST_KEY,
      }),
    /DRY_RUN/,
  );
  const mainnet = loadConfig({
    ...validEnv,
    NETWORK: "mainnet",
    ALLOW_MAINNET: "I_UNDERSTAND_MAINNET",
    DRY_RUN: "false",
    AGENT_PRIVATE_KEY: TEST_KEY,
  });
  assert.equal(mainnet.chainId, 999);
  assert.equal(mainnet.agentSource, "a");
  assert.equal(mainnet.hlApiUrl, "https://api.hyperliquid.xyz");
});

test("config: swapped asset id / read index fails closed", () => {
  // Read index in the asset-id slot: the trap found on chain.
  assert.throws(
    () => loadConfig({ ...validEnv, PERP_ASSET_ID: "10002", PERP_READ_INDEX: "" }),
    /PERP_ASSET_ID/,
  );
  assert.throws(
    () => loadConfig({ ...validEnv, PERP_READ_INDEX: "110002" }),
    /PERP_READ_INDEX/,
  );
  assert.throws(() => loadConfig({ ...validEnv, PERP_DEX_INDEX: "2" }), /PERP_ASSET_ID/);
});

test("config: required fields and bad values throw", () => {
  assert.throws(() => loadConfig({}), /TOKEN_ADDRESS/);
  assert.throws(() => loadConfig({ ...validEnv, TOKEN_ADDRESS: "0x123" }), /TOKEN_ADDRESS/);
  assert.throws(() => loadConfig({ ...validEnv, COIN: "" }), /COIN/);
  assert.throws(() => loadConfig({ ...validEnv, NETWORK: "devnet" }), /NETWORK/);
  assert.throws(() => loadConfig({ ...validEnv, MAX_TRADE_USD: "5" }), /MAX_TRADE_USD/);
  assert.throws(() => loadConfig({ ...validEnv, POLL_SECONDS: "1" }), /POLL_SECONDS/);
  assert.throws(
    () => loadConfig({ ...validEnv, AGENT_PRIVATE_KEY: "not-a-key" }),
    /AGENT_PRIVATE_KEY/,
  );
});

test("config: agent key from file, trimmed, never in redacted config", () => {
  const config = loadConfig(
    { ...validEnv, AGENT_KEY_FILE: "/tmp/agent.key" },
    { readFile: () => `  ${TEST_KEY}\n` },
  );
  assert.equal(config.agentAddress, "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
  const redacted = JSON.stringify(redactedConfig(config));
  assert.ok(!redacted.includes(TEST_KEY));
  assert.ok(!redacted.includes(TEST_KEY.slice(2, 20)));
  assert.throws(
    () =>
      loadConfig(
        { ...validEnv, AGENT_KEY_FILE: "/nope" },
        {
          readFile: () => {
            throw new Error("ENOENT");
          },
        },
      ),
    /AGENT_KEY_FILE/,
  );
});

test("config: main-dex coin has asset id = meta index", () => {
  const config = loadConfig({
    ...validEnv,
    COIN: "BTC",
    PERP_DEX_INDEX: "0",
    PERP_ASSET_ID: "0",
    PERP_READ_INDEX: "",
    SZ_DECIMALS: "5",
  });
  assert.equal(config.dexName, "");
  assert.equal(config.perpReadIndex, 0);
  assert.throws(
    () => loadConfig({ ...validEnv, COIN: "BTC", PERP_DEX_INDEX: "1", PERP_ASSET_ID: "0" }),
    /PERP_DEX_INDEX/,
  );
});

test("parseEnvFile: comments, quotes, blank lines", () => {
  const env = parseEnvFile("# comment\nA=1\nB=\"two\"\n\nC='three'\nBADLINE\nD=\n");
  assert.deepEqual(env, { A: "1", B: "two", C: "three", D: "" });
});
