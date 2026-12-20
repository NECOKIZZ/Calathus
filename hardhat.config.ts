import { defineConfig } from "hardhat/config";

export default defineConfig({
  solidity: {
    compilers: [{ version: "0.8.28", settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true } }],
    // InverseToken sits close to the 24,576-byte limit: compiled for size (runs: 1), which costs
    // a little more gas per call. Measured 20 Dec 2026: 24,538 bytes with the quick-resale charge.
    overrides: { "contracts/InverseToken.sol": { version: "0.8.28", settings: { optimizer: { enabled: true, runs: 1 }, viaIR: true } } },
  },
  paths: { tests: { solidity: "test" } },
  test: {
    solidity: {
      // fork tests (test/fork/) only run with FORK=true
      forking: {
        rpcEndpoints: {
          bsc: "https://bsc-dataseed.bnbchain.org",
          robinhood: "https://rpc.mainnet.chain.robinhood.com",
        },
      },
    },
  },
});
