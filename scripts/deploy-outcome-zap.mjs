// Deploys the outcome desk (contracts/hip4/OutcomeZap.sol) for a basket deployment and names it in the
// ZapRouter, so baskets holding outcome tokens can be created, bought and sold with dollars. The router
// must be one with zapInWith / zapCreateWith (Dec 2026 or later), and the factory one with
// Kind.OUTCOME; the router's owner runs this (setOutcomeZap), or passes OWNER_DOES_IT=1 and calls
// setOutcomeZap themselves.
//
// Then, per outcome token a basket may hold, the factory's owner lists it:
//   factory.setToken(<vault>, 5 /* Kind.OUTCOME */, true)
// and the factory's price adapter must price it (OutcomePriceAdapter: the bid before settlement, the
// payout after; its fallback is the adapter the factory had).
//
//   DEPLOYER_KEY=0x… node scripts/deploy-outcome-zap.mjs [--mainnet]
import { readFileSync, writeFileSync } from "node:fs";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";

const MAINNET = process.argv.includes("--mainnet");
const OUT = new URL(`deployments/${MAINNET ? "hyperevm" : "hyperevmTestnet"}.json`, ROOT);
const dep = JSON.parse(readFileSync(OUT, "utf8"));
const Desk = artifact("hip4/OutcomeZap.sol", "OutcomeZap");
const Router = artifact("ZapRouter.sol", "ZapRouter");
const { deploy, send } = await connect(MAINNET ? "hyperevm" : "hyperevmTestnet", { key: process.env.DEPLOYER_KEY });

if (!dep.zap || !dep.factory) throw new Error("no ZapRouter or factory in the deployment file");
dep.outcomeZap ??= await deploy("OutcomeZap", Desk, [dep.zap, dep.factory]);
writeFileSync(OUT, JSON.stringify(dep, null, 1) + "\n");
if (!process.env.OWNER_DOES_IT) await send("name the outcome desk in the router", { address: dep.zap, abi: Router.abi, functionName: "setOutcomeZap", args: [dep.outcomeZap] });
console.log(`OutcomeZap ${dep.outcomeZap}`);
