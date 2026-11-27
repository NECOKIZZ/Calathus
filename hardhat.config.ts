import { defineConfig } from "hardhat/config";

export default defineConfig({
  solidity: {
    version: "0.8.28",
    settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true },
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
