#!/usr/bin/env node
// CLI entry: node src/index.mjs [--once]
//
// Reads runner/.env if present (process env wins). Dry-run is the default;
// see README.md before setting DRY_RUN=false anywhere.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, parseEnvFile } from "./config.mjs";
import { createContractClient } from "./contract.mjs";
import { createHyperliquidClient } from "./hyperliquid.mjs";
import { createRunner } from "./runner.mjs";

const HELP = `Calathus agent runner

Usage: node src/index.mjs [--once]

  --once   run a single cycle and exit (default: loop every POLL_SECONDS)
  --help   this text

Config comes from the environment or runner/.env (see .env.example).
DRY_RUN defaults to true: intended actions are logged, nothing is sent.
`;

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  const unknown = args.filter((a) => a !== "--once");
  if (unknown.length > 0) {
    process.stderr.write(`unknown argument: ${unknown[0]}\n\n${HELP}`);
    return 2;
  }

  const runnerDir = dirname(dirname(fileURLToPath(import.meta.url)));
  const envPath = join(runnerDir, ".env");
  const fileEnv = existsSync(envPath) ? parseEnvFile(readFileSync(envPath, "utf8")) : {};
  const env = { ...fileEnv, ...process.env };

  let config;
  try {
    config = loadConfig(env);
  } catch (err) {
    process.stderr.write(`${err.message}\nSee runner/.env.example\n`);
    return 2;
  }

  const runner = createRunner({
    config,
    contract: createContractClient(config),
    hyperliquid: createHyperliquidClient(config),
  });

  const onSignal = (signal) => {
    process.stdout.write(
      `${JSON.stringify({ level: "info", event: "shutdown", signal })}\n`,
    );
    runner.stop();
    // Give an in-flight cycle a chance to finish, then exit regardless.
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));

  await runner.runLoop({ once: args.includes("--once") });
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`runner failed: ${err?.shortMessage ?? err?.message ?? err}\n`);
    process.exit(1);
  },
);
