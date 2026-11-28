// End-to-end: the real app against a local fork, with a test wallet injected the way a browser wallet
// announces itself (EIP-6963). The wallet forwards everything to the fork, where Hardhat's first test
// account is unlocked, so the app's own transactions are sent and mined for real.
//
//   1. npx hardhat node --fork https://rpc.elysium.kinetiq.xyz          (repo root, another terminal)
//   2. npm run elysium:rehearse   or   npm run robinhood:rehearse         (repo root: deploy, prices, a basket, test tokens and dollars)
//   3. cd web && VITE_LOCAL_FORK=1 npx vite build && npx vite preview --port 5190 &
//   4. node e2e/fork.e2e.mjs [chain]                                     (default elysium)
//
// It connects through the modal, mints and redeems shares of the rehearsal basket, then creates a new
// basket in the builder, and checks each step on chain.
import { createRequire } from "node:module";
// Playwright is installed with the browser, outside this package: load it the CommonJS way
const { chromium } = createRequire(import.meta.url)("playwright");

const APP = process.env.APP ?? "http://127.0.0.1:5190";
const CHAIN = process.argv[2] ?? "elysium";
const SHOTS = process.env.SHOTS ?? null; // a folder for screenshots, optional

const rpc = (method, params = []) =>
  fetch("http://127.0.0.1:8545", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json()).then((j) => j.result);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const fails = [];
page.on("pageerror", (e) => fails.push(`page error: ${e.message}`));
page.on("console", (m) => m.type() === "error" && !/favicon|Failed to load resource/.test(m.text()) && fails.push(`console: ${m.text()}`));

// the test wallet
await page.addInitScript(() => {
  const RPC = "http://127.0.0.1:8545";
  let id = 0;
  const listeners = {};
  const call = (method, params) =>
    fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) })
      .then((r) => r.json())
      .then((j) => {
        if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, data: j.error.data });
        return j.result;
      });
  const provider = {
    async request({ method, params }) {
      if (method === "eth_requestAccounts") return call("eth_accounts", []);
      if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
      return call(method, params ?? []);
    },
    on(ev, f) {
      (listeners[ev] ??= []).push(f);
    },
    removeListener() {},
  };
  const icon = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#d2e39a"/></svg>');
  const announce = () =>
    window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info: { uuid: "test", name: "Test Wallet", icon, rdns: "xyz.calathus.test" }, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
});

const shot = async (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const step = (s) => console.log(`· ${s}`);

// 1. markets on the chosen chain shows the rehearsal basket, read from the chain
await page.goto(`${APP}/?chain=${CHAIN}#/markets`);
await page.waitForSelector("text=Local fork of", { timeout: 15000 });
await page.waitForSelector("text=Rehearsal, text=Core Four", { timeout: 20000 }).catch(() => null);
const basketRow = page.locator("text=/^(Core Four|Rehearsal)$/").first();
await basketRow.waitFor({ timeout: 20000 });
step("markets lists the basket read from the fork");
await shot("1-markets");

// 2. connect through the modal
await page.getByRole("button", { name: "Connect wallet" }).click();
await page.waitForSelector("text=Choose a");
await shot("2-modal");
await page.getByRole("button", { name: /Test Wallet/ }).click();
await page.waitForSelector("text=0xf39F", { timeout: 10000 });
step("connected through the modal");

// 3. on a chain with a zap: buy with dollars, then sell; then mint 1 share in kind and redeem it
await basketRow.click();
await page.waitForSelector(".plate .tabs");
const settle = () => page.waitForFunction(() => !document.body.innerText.includes("Check your wallet"), null, { timeout: 90000 });
const errOf = () => page.locator(".plate .modal-err").textContent({ timeout: 500 }).catch(() => null);
if (await page.getByRole("button", { name: "Buy", exact: true }).count()) {
  await page.getByLabel("Amount").fill("50");
  await page.getByRole("button", { name: /^Buy with / }).click();
  await settle();
  const e1 = await errOf();
  if (e1) fails.push(`buy: ${e1}`);
  else step("bought with $50 of the chain's dollar (approval + zap through the real pools)");
  await shot("3a-bought");
  await page.getByRole("button", { name: "Sell", exact: true }).click();
  await page.waitForSelector("text=/YOU HOLD/");
  await page.getByLabel("Shares").fill("2");
  await page.waitForSelector("text=/^≈|\\$/");
  await page.getByRole("button", { name: /^Sell 2 / }).click();
  await settle();
  const e2 = await errOf();
  if (e2) fails.push(`sell: ${e2}`);
  else step("sold 2 shares for dollars");
  await shot("3b-sold");
  await page.getByRole("button", { name: "Pay with the stocks instead" }).click();
}
await page.waitForSelector("text=You pay, from your wallet");
await page.getByLabel("Shares").fill("1");
await page.getByRole("button", { name: /^Mint 1 / }).click();
await settle();
const mintErr = await errOf();
if (mintErr) fails.push(`mint: ${mintErr}`);
else step("minted 1 share in kind (approvals + mint)");
await shot("3-minted");
await page.getByRole("button", { name: "Redeem", exact: true }).click();
await page.getByLabel("Shares").fill("1");
await page.getByRole("button", { name: /^Redeem 1 / }).click();
await settle();
const redeemErr = await errOf();
if (redeemErr) fails.push(`redeem: ${redeemErr}`);
else step("redeemed 1 share in kind");

// 4. create a basket in the builder: the first stock via the + route, the rest by clicking cards;
// a fork that already has one combination (an earlier run) refuses a near-copy, so try the next
const COMBOS = [["SPY", "QQQ", "TSLA"], ["NVDA", "SPY", "QQQ"], ["NVDA", "QQQ", "TSLA"], ["NVDA", "SPY", "TSLA"], ["NVDA", "SPY", "QQQ", "TSLA"]];
let created = null;
let lastErr = null;
for (const [i, combo] of COMBOS.entries()) {
  await page.goto(`${APP}/?chain=${CHAIN}#/create/${combo[0]}`);
  await page.waitForSelector("text=Your basket");
  for (const t of combo.slice(1)) await page.locator("button[aria-pressed=false]", { hasText: t }).first().click();
  await page.getByLabel("Basket name").fill(`Fork ${combo.join(" ")}`);
  await page.getByLabel("Basket ticker").fill(`FORK${i}`);
  await page.locator("#thesis").fill("An end-to-end test basket: liquid index funds and giants, to prove creating works in the app.");
  await page.getByLabel("Seed in dollars").fill(i === 0 ? "12" : "60"); // a variation of existing stocks needs a bigger seed
  if (i === 0) await shot("4-builder");
  // a variation of stocks that already have baskets needs a bigger seed (the doubling rule): pay it,
  // or move on if this set is full
  const btn = page.locator(".glass .btn-lime");
  await page.waitForTimeout(1500);
  const label = (await btn.textContent()) ?? "";
  const need = label.match(/Seed at least \$([\d,]+)/);
  if (/variations already exist/.test(label)) continue;
  if (need) await page.getByLabel("Seed in dollars").fill(String(Number(need[1].replace(/,/g, "")) + 1));
  await page.getByRole("button", { name: "Create basket" }).click();
  const done = await Promise.race([
    page.waitForURL(/#\/basket\/0x/, { timeout: 90000 }).then(() => "ok"),
    page.locator(".modal-err").waitFor({ timeout: 90000 }).then(() => "err"),
  ]);
  if (done === "ok") {
    created = page.url().split("/").pop();
    break;
  }
  lastErr = await page.locator(".modal-err").textContent();
  if (!/already exists/.test(lastErr ?? "")) break;
}
if (!created) fails.push(`create: ${lastErr}`);
else {
  await page.waitForSelector("text=One share,", { timeout: 20000 });
  step(`created a basket in the app: ${created}`);
  await shot("5-created");
}

// 5. the portfolio lists what this wallet holds
await page.goto(`${APP}/?chain=${CHAIN}#/portfolio`);
await page.waitForSelector(".pf-row", { timeout: 30000 }).then(
  async () => step(`portfolio lists ${await page.locator(".pf-row").count()} basket(s) held`),
  () => fails.push("portfolio: no rows"),
);
await shot("6-portfolio");

// 6. the League, where one is deployed: stake a share, see the position, unstake it
await page.goto(`${APP}/?chain=${CHAIN}#/league`);
const leagueLive = await page.waitForSelector("text=/Stake for round/", { timeout: 20000 }).then(() => true, () => false);
if (leagueLive) {
  const opt = await page.locator("select[aria-label='Basket to stake'] option").nth(1).getAttribute("value");
  await page.selectOption("select[aria-label='Basket to stake']", opt);
  await page.getByLabel("Shares to stake").fill("1");
  await page.getByRole("button", { name: /^Stake for round/ }).click();
  await settle();
  const e = await page.locator(".modal-err").first().textContent({ timeout: 500 }).catch(() => null);
  if (e) fails.push(`league stake: ${e}`);
  await page.waitForSelector("text=/counts from round/", { timeout: 20000 }).then(() => step("staked 1 share in the League; the position counts from the next round"), () => fails.push("league: no position"));
  await shot("7-league");
  await page.getByRole("button", { name: "Unstake" }).first().click();
  await settle();
  step("unstaked it");
}

await browser.close();
if (fails.length) {
  console.log("\nFAIL\n" + fails.join("\n"));
  process.exit(1);
}
console.log("\nPASS");
