// One regression test for every contract, keeper and page finding in docs/REVIEW.md. Each fails on commit 6944fb9.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { encodeFunctionData, hexToBytes, parseEther, toHex } from "viem";
import * as keeperModule from "../../keeper/index.mjs";
import { ROOT } from "../../scripts/compile.mjs";
import { create, loadJson } from "../../scripts/net.mjs";
import { OUTCOMES, createVault, marketId } from "../../scripts/stack.mjs";
import { openPage } from "../page_env.mjs";
import { CAP, DAY, ETHENA, LIDO, PAGES, start } from "./world.mjs";

const { CapWardenKeeper } = keeperModule;
const { VETO_SOFT, CLEARED, UNCLEAR } = OUTCOMES;
const PORT = 8596;
let w, snapshot;
before(async () => { w = await start(PORT); });
after(() => w?.node.kill());
beforeEach(async () => {
  if (snapshot) await w.chain.revert({ id: snapshot });
  snapshot = await w.chain.snapshot();
});
const evidence = loadJson(`${ROOT}/keeper/evidence.json`);
const keeperOf = (court, extra = {}) => new CapWardenKeeper({
  pub: w.pub, guardian: w.guardian, vaultAbi: w.built.vault.abi, court, evidence, fromBlock: 0n,
  send: (r) => w.run(w.keeper, { address: r.address, abi: r.abi }, r.functionName, r.args), ...extra,
});
const page = async (extra = {}) => {
  const p = openPage({ rpc: `http://127.0.0.1:${PORT}`, deployment: { guardian: w.guardian.address, vault: w.vault.address, entry: w.entry.address, fromBlock: "0", markets: w.ids }, ...extra });
  await p.loadConfig();
  await p.load();
  assert.equal(p.S.status, "ready", p.S.error);
  return p;
};
const me = () => w.depositor.account.address;
const weth = () => w.token(w.at.weth);
/** The consumer's functions took an extra argument from one version to the next; the ABI says which one this is. */
const inputs = (name, args) => args.slice(0, w.entry.abi.find((f) => f.name === name).inputs.length);
const enter = async (amount, mandates = 1n) => {
  await w.run(w.depositor, weth(), "mint", [me(), amount]);
  await w.run(w.depositor, weth(), "approve", [w.entry.address, amount]);
  await w.run(w.depositor, w.entry, "deposit", inputs("deposit", [w.vault.address, amount, 0n, DAY, mandates]));
};
const order = async (mandates = 1n) => {
  await w.run(w.depositor, w.entry, "setExitOrder", [w.vault.address, DAY, mandates, 0n]);
  await w.run(w.depositor, w.vault, "approve", [w.entry.address, 2n ** 256n - 1n]);
};
const openMarket = async () => {
  await w.submit("safe", parseEther("1000000"));
  await w.pass(DAY);
  await w.run(w.stranger, w.vault, "acceptCap", [w.markets.safe]);
  await w.run(w.curator, w.vault, "setSupplyQueue", [[w.ids.safe]]);
};
/** Somebody borrows from the vault's market on the real Morpho Blue, so interest makes a share worth more than 1. */
const earnInterest = async (days) => {
  const morpho = { address: w.at.morpho, abi: w.built.morpho.abi };
  const who = w.stranger.account.address;
  await w.run(w.stranger, w.token(w.at.wsteth), "mint", [who, parseEther("100000")]);
  await w.run(w.stranger, w.token(w.at.wsteth), "approve", [w.at.morpho, parseEther("100000")]);
  await w.run(w.stranger, morpho, "supplyCollateral", [w.markets.safe, parseEther("100000"), who, "0x"]);
  await w.run(w.stranger, morpho, "borrow", [w.markets.safe, parseEther("9"), 0n, who, who]);
  await w.pass(BigInt(days) * DAY);
  await w.run(w.stranger, weth(), "mint", [who, parseEther("1000")]);
  await w.run(w.stranger, weth(), "approve", [w.at.morpho, parseEther("1000")]);
  const [, shares] = await w.read(morpho, "position", [w.ids.safe, who]);
  await w.run(w.stranger, morpho, "repay", [w.markets.safe, 0n, shares, who, "0x"]);
};

test("finding 06: a hexadecimal address is not a host", async () => {
  const other = await createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { salt: toHex(61, { size: 32 }) });
  for (const host of ["127.0.0.0x1", "docs.lido.1a", "a.b"]) {
    await w.refuses(w.run(w.owner, w.guardian, "publishMandate", [other.address, w.mandate({ hosts: [host] })]), "BadHost");
  }
});

test("finding 07: one page cannot be judged again under another spelling of its link", async () => {
  await w.submit("safe");
  await w.rule(await w.open("safe", LIDO), CLEARED);
  for (const other of ["https://docs.lido.fi//deployed-contracts/", "https://docs.lido.fi/./deployed-contracts/"]) {
    await w.refuses(w.open("safe", [other, LIDO[1]]), "EvidenceNotAllowed");
  }
  await w.refuses(w.open("safe", ["https://docs.lido.fi/deployed-contracts", LIDO[1]]), "AlreadyRuled");
});

test("finding 25: capital letters do not make a second case for one page", async () => {
  await w.submit("safe");
  await w.rule(await w.open("safe", LIDO), CLEARED);
  for (const other of ["https://docs.lido.fi/guides/Lido-tokens-integration-guide", "https://docs.lido.fi/guides/lido-tokens-integration-guidE"]) {
    await w.refuses(w.open("safe", [LIDO[0], other]), "EvidenceNotAllowed");
  }
});

test("finding 08: a symbol the court cannot decode does not stop the court", async () => {
  // GenVM decodes a Solidity string as strict UTF-8, so one bad byte would make every decide() fail.
  const name = `0x${"20".padStart(64, "0")}${"02".padStart(64, "0")}${"ff41".padEnd(64, "0")}`;
  const code = `7f${name.slice(2, 66)}5f527f${name.slice(66, 130)}6020527f${name.slice(130)}60405260605ff3`;
  const size = (code.length / 2).toString(16).padStart(2, "0");
  const hash = await w.stranger.sendTransaction({ data: `0x60${size}8060095f395ff3${code}` });
  const { contractAddress } = await w.pub.waitForTransactionReceipt({ hash });
  const raw = await w.pub.call({ to: w.guardian.address, data: encodeFunctionData({ abi: w.guardian.abi, functionName: "symbolOf", args: [contractAddress] }) });
  const bytes = hexToBytes(raw.data);
  const text = bytes.slice(64, 64 + bytes[63]);
  new TextDecoder("utf-8", { fatal: true }).decode(text);
  assert.equal(text.length, 0);
});

test("finding 08: a mandate the court cannot decode is refused", async () => {
  const other = await createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { salt: toHex(62, { size: 32 }) });
  await w.refuses(w.run(w.owner, w.guardian, "publishMandate", [other.address, w.mandate({ collateralClass: "Only staked \u202eether" })]), "BadMandate");
});

test("finding 09: asking for another round does not hide the public warning", async () => {
  await w.submit("imitation");
  await w.rule(await w.open("imitation", LIDO), UNCLEAR);
  assert.match((await page()).banner(), /could not be proven/);
  await w.open("imitation", LIDO, { who: w.curator });
  assert.match((await page()).banner(), /could not be proven/);
});

test("finding 09: a flood of cases does not hide the public warning", async () => {
  await w.submit("imitation");
  await w.rule(await w.open("imitation", LIDO), UNCLEAR);
  for (let i = 0; i < 51; i++) await w.open("imitation", [`https://docs.lido.fi/${i}`, LIDO[1]], { who: w.curator });
  assert.match((await page()).banner(), /could not be proven/);
});

test("finding 10: many submitted markets do not push a pending cap off the page", async () => {
  const morpho = { address: w.at.morpho, abi: w.built.morpho.abi };
  let last;
  for (let i = 1; i <= 62; i++) {
    const { address } = await create(w.pub, w.owner, w.built.oracle, [BigInt(i)]);
    last = { ...w.markets.safe, oracle: address };
    await w.run(w.owner, morpho, "createMarket", [last]);
    await w.run(w.curator, w.vault, "submitCap", [last, CAP]);
  }
  const p = await page();
  assert.ok(p.S.markets.some((m) => m.id === marketId(last).toLowerCase() && m.validAt > 0));
});

test("finding 11: the keeper does not pay for the same cap again and again", async () => {
  await w.submit("imitation");
  const court = w.localCourt();
  const keeper = keeperOf(court);
  await keeper.tick();
  const first = court.rulings.size;
  for (let i = 0; i < 6; i++) {
    await w.open("imitation", LIDO, { who: w.curator });
    await keeper.tick();
  }
  assert.ok(court.rulings.size - first <= 3, `${court.rulings.size - first} extra rulings were paid for`);
});

test("finding 11: the keeper does not pay to tidy up a stranger's cases", async () => {
  await w.submit("wrongClass");
  for (let i = 0; i < 30; i++) await w.open("wrongClass", [`https://docs.lido.fi/${i}`, LIDO[1]], { who: w.curator });
  await w.run(w.curator, w.vault, "revokePendingCap", [w.ids.wrongClass]);
  const closed = (await keeperOf(w.localCourt()).tick()).filter((r) => r.step === "closed").length;
  assert.ok(closed <= 5, `${closed} transactions were paid for`);
});

test("finding 12: a case that was closed while its cap is pending is taken up again", async () => {
  const v = await createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { timelock: 7n * DAY, salt: toHex(63, { size: 32 }) });
  const vault = w.vaultAt(v.address);
  await w.run(w.owner, w.guardian, "publishMandate", [v.address, w.mandate()]);
  await w.run(w.owner, vault, "submitGuardian", [w.guardian.address]);
  await w.run(w.owner, vault, "submitCap", [w.markets.wrongClass, CAP]);
  const court = w.localCourt({ pages: {} });
  const keeper = keeperOf(court);
  await keeper.tick();
  await w.pass(3n * DAY + 1n);
  const { value, validAt } = await w.pending("wrongClass", vault);
  const id = await w.read(w.guardian, "caseIdOf", [v.address, w.ids.wrongClass, value, validAt, ...ETHENA]);
  await w.run(w.curator, w.guardian, "closeCase", [id]);
  court.pages = PAGES;
  await keeper.tick();
  assert.equal((await w.pending("wrongClass", vault)).validAt, 0n);
});

test("finding 13: an exit order ends after a full exit although interest leaves dust", async () => {
  await openMarket();
  await enter(parseEther("10"));
  await order();
  await earnInterest(30);
  await w.run(w.owner, w.vault, "submitGuardian", [w.stranger.account.address]);
  await w.run(w.stranger, w.entry, "exitFor", [me(), w.vault.address]);
  assert.ok((await w.read(w.vault, "convertToAssets", [await w.read(w.vault, "balanceOf", [me()])])) <= 1n);
  assert.equal((await w.read(w.entry, "exitOrders", [me(), w.vault.address]))[0], false);
});

test("finding 14: an old exit order does not push out a user who came back", async () => {
  await openMarket();
  await enter(CAP);
  await order();
  await w.run(w.depositor, w.vault, "redeem", [CAP, me(), me()]);
  await w.run(w.owner, w.guardian, "publishMandate", [w.vault.address, w.mandate()]);
  await enter(CAP, 2n);
  await assert.rejects(w.run(w.stranger, w.entry, "exitFor", [me(), w.vault.address]));
  assert.equal(await w.read(w.vault, "balanceOf", [me()]), CAP);
});

test("finding 15: a link cannot replace the contract that receives a token approval", async () => {
  const evil = w.stranger.account.address;
  const p = openPage({ rpc: `http://127.0.0.1:${PORT}`, query: `&entry=${evil}`, deployment: { guardian: w.guardian.address, entry: w.entry.address } });
  await p.loadConfig();
  assert.notEqual(String(p.C.entry).toLowerCase(), evil.toLowerCase());
});

test("finding 16: the page's deposit works after the share price has grown, and still limits the loss", async () => {
  await openMarket();
  await enter(parseEther("10"));
  await earnInterest(700);
  assert.ok((await w.read(w.vault, "convertToAssets", [parseEther("1")])) > parseEther("1.02"));
  const amount = parseEther("5");
  await w.run(w.depositor, weth(), "mint", [me(), amount]);
  const p = await page();
  p.me = { address: me() };
  await p.load();
  p.fields.amt = "5";
  await p.ACT.deposit();
  await settle();
  const call = p.calls.find((c) => c[3] === "deposit");
  await w.run(w.depositor, weth(), "approve", [w.entry.address, amount]);
  await w.run(w.depositor, w.entry, "deposit", call[4]);
  const fair = await w.read(w.vault, "convertToShares", [amount]);
  assert.ok(call[4][2] * 100n >= fair * 98n && call[4][2] <= fair);
});

test("finding 17: amounts follow the decimals of the vault's token", async () => {
  // A token with 6 decimals, written as the standard test token with one constant changed.
  const six = await create(w.pub, w.owner, { abi: w.built.token.abi, bytecode: sixDecimals() }, ["Test dollar", "tUSD"]);
  assert.equal(Number(await w.pub.readContract({ address: six.address, abi: w.built.token.abi, functionName: "decimals" })), 6);
  const v = await createVault(w.pub, w.owner, w.built, w.at.factory, six.address, { salt: toHex(64, { size: 32 }) });
  await w.run(w.owner, w.guardian, "publishMandate", [v.address, w.mandate({ maxCap: 1_000_000n * 10n ** 6n })]);
  const p = openPage({ rpc: `http://127.0.0.1:${PORT}`, deployment: { guardian: w.guardian.address, vault: v.address, entry: w.entry.address, fromBlock: "0" } });
  await p.loadConfig();
  await p.load();
  assert.match(p.VIEWS.vault(), /1,000,000 tUSD/);
});

test("finding 18: exit order approval covers the user's shares and no more", async () => {
  await openMarket();
  await enter(CAP);
  const p = await page();
  p.me = { address: me() };
  await p.load();
  await p.ACT.order();
  await settle();
  const approve = p.calls.find((c) => c[3] === "approve");
  assert.equal(approve[4][1], CAP);
});

const settle = () => new Promise((r) => setTimeout(r, 300));

function sixDecimals() {
  // decimals() returns the constant 18 (0x12). Exactly one PUSH1 0x12 in the runtime code feeds it.
  const code = w.built.token.bytecode;
  const at = [...code.matchAll(/6012/g)].map((m) => m.index).filter((i) => i % 2 === 0);
  assert.equal(at.length, 1);
  return `${code.slice(0, at[0])}6006${code.slice(at[0] + 4)}`;
}

test("the proof and the verifier see every case, also after a flood", async () => {
  await w.submit("safe");
  for (let i = 0; i < 53; i++) await w.open("safe", [`https://docs.lido.fi/${i}`, LIDO[1]]);
  const { allCases } = await import("../../scripts/proof.mjs");
  assert.equal((await allCases((name, args) => w.read(w.guardian, name, args))).length, 53);
});

test("finding 19: a vetoed cap submitted again with the same validAt can be vetoed again", async () => {
  const v = await createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { timelock: 3n * DAY, salt: toHex(190, { size: 32 }) });
  const vault = w.vaultAt(v.address);
  await w.run(w.owner, w.guardian, "publishMandate", [v.address, w.mandate()]);
  await w.run(w.owner, vault, "submitGuardian", [w.guardian.address]);
  await w.run(w.owner, vault, "submitTimelock", [DAY]);
  await w.pass(DAY + 60n);
  await w.run(w.owner, vault, "submitCap", [w.markets.highLltv, CAP]);
  const { validAt } = await w.pending("highLltv", vault);
  const keeper = keeperOf(w.localCourt());
  await keeper.tick();
  assert.equal((await w.pending("highLltv", vault)).validAt, 0n, "the first veto");
  await w.pass(2n * DAY - 60n);
  await w.run(w.owner, vault, "acceptTimelock");
  await w.chain.setNextBlockTimestamp({ timestamp: validAt - DAY });
  await w.run(w.owner, vault, "submitCap", [w.markets.highLltv, CAP]);
  assert.deepEqual(await w.pending("highLltv", vault), { value: CAP, validAt }, "the same cap to the second");
  await keeper.tick();
  assert.equal((await w.pending("highLltv", vault)).validAt, 0n, "the second veto");
  assert.equal((await w.balanced()).balanced, true);
});

test("finding 20: a maintenance page does not use up the only ruling on a known token", async () => {
  await w.submit("wrongClass");
  let clock = Number((await w.pub.getBlock()).timestamp);
  const down = "<title>Down for maintenance</title>";
  const court = w.localCourt({ pages: { [ETHENA[0]]: down, [ETHENA[1]]: down } });
  const keeper = keeperOf(court, { now: () => clock });
  await keeper.tick();
  assert.equal(court.rulings.size, 1);
  await keeper.tick();
  assert.equal(court.rulings.size, 1, "not again at once");
  court.pages = PAGES;
  clock += 3700;
  await keeper.tick();
  assert.equal((await w.pending("wrongClass")).validAt, 0n);
});

test("finding 20: retries end, and an imitation token gets none", async () => {
  await w.submit("wrongClass");
  await w.submit("imitation");
  let clock = Number((await w.pub.getBlock()).timestamp);
  const court = w.localCourt({ pages: Object.fromEntries(Object.keys(PAGES).map((u) => [u, "Down for maintenance"])) });
  const state = {};
  for (let i = 0; i < 6; i++) {
    await keeperOf(court, { state, now: () => clock }).tick();
    clock += 3700;
    await w.pass(3700n);
  }
  const rounds = [...court.rulings.values()].map((r) => `${r.ruling.symbol}:${r.ruling.round}`);
  const { value, validAt } = await w.pending("wrongClass");
  const id = await w.read(w.guardian, "caseIdOf", [w.vault.address, w.ids.wrongClass, value, validAt, ...ETHENA]);
  assert.equal((await w.caseOf(id)).round, 3);
  assert.equal(rounds.filter((r) => r.endsWith(":2")).length, 1, "only the known token was asked again");
});

test("finding 27: a host name that spells an IP address is refused", async () => {
  const other = await createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { salt: toHex(270, { size: 32 }) });
  for (const host of ["127.0.0.1.nip.io", "a.10.0.0.1.sslip.io", "10-0-0-1.nip.io", "ip-10-0-0-1.example.com", "10-0-0-1a.nip.io"]) {
    await w.refuses(w.run(w.owner, w.guardian, "publishMandate", [other.address, w.mandate({ hosts: [host] })]), "BadHost");
  }
  await w.run(w.owner, w.guardian, "publishMandate", [other.address, w.mandate({ hosts: ["docs.1.2.3.fi", "docs-2-0-1.a.fi", "1234-1-1-1.a.fi", "0x.org"] })]);
});

test("finding 28: one keeper run waits for its own second look", async () => {
  await w.submit("wrongClass");
  let clock = Number((await w.pub.getBlock()).timestamp);
  const down = "<title>Down for maintenance</title>";
  const court = w.localCourt({ pages: { [ETHENA[0]]: down, [ETHENA[1]]: down } });
  const keeper = keeperOf(court, { now: () => clock });
  await keeper.tick();
  const wait = keeperModule.pause(await keeper.tick());
  assert.equal(wait, 300, "GitHub may start the next run many hours later");
  court.pages = PAGES;
  for (let i = 0; i < 13; i++) { clock += wait; await keeper.tick(); }
  assert.equal((await w.pending("wrongClass")).validAt, 0n);
  assert.equal(keeperModule.pause(await keeper.tick()), 0, "nothing is left to wait for");
});

test("finding 28: one keeper run does not pay for a failing ruling without end", async () => {
  await w.submit("wrongClass");
  const court = w.localCourt();
  let tries = 0;
  court.decide = async () => { tries++; throw new Error("MODEL_UNAVAILABLE"); };
  const keeper = keeperOf(court);
  let report;
  for (let i = 0; i < 8; i++) report = await keeper.tick();
  assert.equal(tries, 3);
  assert.equal(keeperModule.pause(report), 0);
});

test("finding 21: a stranger cannot keep the keeper from its own second look", async () => {
  await w.submit("imitation");
  await w.pass(60n);
  await w.submit("wrongClass");
  for (let i = 0; i < 25; i++) await w.open("imitation", [`https://docs.lido.fi/${i}`, LIDO[1]], { who: w.curator });
  let clock = Number((await w.pub.getBlock()).timestamp);
  const down = "<title>Down for maintenance</title>";
  const court = w.localCourt({ pages: { ...PAGES, [ETHENA[0]]: down, [ETHENA[1]]: down } });
  const state = {};
  const hourly = async () => { await keeperOf(court, { state, now: () => clock }).tick(); clock += 3700; await w.pass(3700n); };
  await hourly();
  // The curator asks for the next round, so the case looks like a stranger's, and never sends it to the court.
  await w.open("wrongClass", ETHENA, { who: w.curator });
  court.pages = PAGES;
  for (let i = 0; i < 4; i++) await hourly();
  assert.equal((await w.pending("wrongClass")).validAt, 0n);
});

test("finding 19: the page says that a vetoed cap came back, and a soft veto works twice", async () => {
  const v = await createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { timelock: 3n * DAY, salt: toHex(191, { size: 32 }) });
  const vault = w.vaultAt(v.address);
  await w.run(w.owner, w.guardian, "publishMandate", [v.address, w.mandate()]);
  await w.run(w.owner, vault, "submitGuardian", [w.guardian.address]);
  await w.run(w.owner, vault, "submitTimelock", [DAY]);
  await w.pass(DAY + 60n);
  await w.run(w.owner, vault, "submitCap", [w.markets.wrongClass, CAP]);
  const { validAt } = await w.pending("wrongClass", vault);
  const court = w.localCourt();
  await keeperOf(court).tick();
  assert.equal((await w.pending("wrongClass", vault)).validAt, 0n, "the first veto");
  await w.pass(2n * DAY - 60n);
  await w.run(w.owner, vault, "acceptTimelock");
  await w.chain.setNextBlockTimestamp({ timestamp: validAt - DAY });
  await w.run(w.owner, vault, "submitCap", [w.markets.wrongClass, CAP]);
  const p = await page({ deployment: { guardian: w.guardian.address, vault: v.address, entry: w.entry.address, fromBlock: "0", markets: w.ids } });
  assert.match(p.VIEWS.vault(), /Vetoed, submitted again/);
  // No budget for strangers' cases: a cap that came back must not need any.
  await keeperOf(court, { maxForeign: 0 }).tick();
  assert.equal((await w.pending("wrongClass", vault)).validAt, 0n, "the second veto");
});
