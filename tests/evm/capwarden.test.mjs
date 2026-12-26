import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { encodeDeployData, getAddress, parseEther, zeroAddress } from "viem";
import { ROOT } from "../../scripts/compile.mjs";
import { CapWardenKeeper } from "../../keeper/index.mjs";
import { create, loadJson } from "../../scripts/net.mjs";
import { LLTV_HIGH, MAX_CAP, OUTCOMES, createVault, marketId } from "../../scripts/stack.mjs";
import { CAP, DAY, ETHENA, LIDO, NONE, PAGES, start } from "./world.mjs";

const { VETO_HARD, VETO_SOFT, CLEARED, UNCLEAR } = OUTCOMES;
const [OPEN, VETOED, CLEAR, WARNED, STALE] = [1, 2, 3, 4, 5];
const LLTV = 1n;
let w, snapshot;
before(async () => { w = await start(8599); });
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

// What the brief asked to confirm from Morpho's source

test("Morpho: only owner and curator submit, anyone accepts, and only after the timelock", async () => {
  await w.refuses(w.run(w.stranger, w.vault, "submitCap", [w.markets.safe, CAP]), "NotCuratorRole");
  await w.submit("safe");
  await w.refuses(w.submit("safe", CAP * 2n), "AlreadyPending");
  await w.refuses(w.run(w.stranger, w.vault, "acceptCap", [w.markets.safe]), "TimelockNotElapsed");
  await w.pass(DAY);
  await w.run(w.stranger, w.vault, "acceptCap", [w.markets.safe]);
  assert.equal((await w.read(w.vault, "config", [w.ids.safe]))[0], CAP);
  assert.equal((await w.pending("safe")).validAt, 0n);
});

test("Morpho: guardian, curator and owner may revoke, a stranger may not", async () => {
  await w.submit("safe");
  await w.refuses(w.run(w.stranger, w.vault, "revokePendingCap", [w.ids.safe]), "NotCuratorNorGuardianRole");
  await w.run(w.curator, w.vault, "revokePendingCap", [w.ids.safe]);
});

test("Morpho: the timelock is zero or one day to two weeks at deployment, and at least one day afterwards", async () => {
  const make = (timelock, n) => createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { timelock, salt: `0x${String(n).padStart(64, "0")}` });
  await make(0n, 1);
  await w.refuses(make(DAY - 1n, 2), "BelowMinTimelock");
  await w.refuses(make(14n * DAY + 1n, 3), "AboveMaxTimelock");
  await make(14n * DAY, 4);
  await w.refuses(w.run(w.owner, w.vault, "submitTimelock", [0n]), "BelowMinTimelock");
});

test("Morpho: lowering a cap needs no timelock, so CapWarden never delays a safer setting", async () => {
  await w.submit("safe");
  await w.pass(DAY);
  await w.run(w.stranger, w.vault, "acceptCap", [w.markets.safe]);
  await w.submit("safe", CAP / 2n);
  assert.equal((await w.read(w.vault, "config", [w.ids.safe]))[0], CAP / 2n);
});

// Setup

test("the court is set once, by the deployer", async () => {
  await w.refuses(w.run(w.stranger, w.guardian, "setCourt", [w.stranger.account.address]), "NotDeployer");
  await w.refuses(w.run(w.owner, w.guardian, "setCourt", [w.stranger.account.address]), "CourtAlreadySet");
  await w.refuses(create(w.pub, w.owner, w.built.guardian, [w.stranger.account.address]), "revert");
});

test("only the vault owner publishes a mandate, only for a real Morpho vault", async () => {
  await w.refuses(w.run(w.curator, w.guardian, "publishMandate", [w.vault.address, w.mandate()]), "NotVaultOwner");
  await w.refuses(w.run(w.owner, w.guardian, "publishMandate", [w.at.weth, w.mandate()]), "UnknownVault");
});

test("bad mandates are refused", async () => {
  const other = await createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { salt: `0x${"7".repeat(64)}` });
  const publish = (change) => w.run(w.owner, w.guardian, "publishMandate", [other.address, w.mandate(change)]);
  const many = Array(17).fill(w.at.weth);
  for (const change of [
    { maxLltv: 0n }, { maxLltv: parseEther("1") }, { maxCap: 0n }, { oracles: many }, { irms: many }, { allowedCollateral: many },
    { bannedCollateral: many }, { collateralClass: "" }, { hosts: [] }, { collateralClass: "x".repeat(601) }, { hosts: Array(9).fill("a.fi") },
    { standIns: [{ token: zeroAddress, issuerAddress: w.at.weth }] }, { standIns: Array(2).fill({ token: w.at.weth, issuerAddress: w.at.weth }) },
  ]) await w.refuses(publish(change), "BadMandate");
  await publish({ collateralClass: "", hosts: [] });
});

test("mistake 6: evidence hosts are checked when the mandate is published", async () => {
  const other = await createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { salt: `0x${"8".repeat(64)}` });
  for (const host of ["", "localhost", "https://a.fi", "a.fi/", "user@a.fi", "a.fi:443", "A.fi", "a..fi", ".a.fi", "a.fi.", "-a.fi", "a-.fi", "a.fi-", "127.0.0.1", "a.f\u0456", "a b.fi", "a,b.fi", "x".repeat(98) + ".fi"]) {
    await w.refuses(w.run(w.owner, w.guardian, "publishMandate", [other.address, w.mandate({ hosts: [host] })]), "BadHost");
  }
  await w.run(w.owner, w.guardian, "publishMandate", [other.address, w.mandate({ hosts: ["a-1.b2.fi", "docs.lido.fi"] })]);
});

test("mistake 6: evidence links must sit on one listed host", async () => {
  await w.submit("safe");
  const bad = [
    ["http://docs.lido.fi/a", "http://docs.lido.fi/b"], ["https://docs.lido.fi.evil.com/a", "https://docs.lido.fi.evil.com/b"],
    ["https://docs.lido.fi@evil.com/a", LIDO[1]], ["https://evil.com/docs.lido.fi/", LIDO[1]], ["https://docs.lido.fi", LIDO[1]],
    ["https://docs.lido.fi:8080/a", LIDO[1]], ["https://docs.lido.fi/a?x=1", LIDO[1]], ["https://docs.lido.fi/../a", LIDO[1]],
    ["https://docs.lido.fi/%61", LIDO[1]], ["https://docs.lido.fi/a b", LIDO[1]], [LIDO[0], ETHENA[1]], [`https://docs.lido.fi/${"a".repeat(300)}`, LIDO[1]],
  ];
  for (const urls of bad) await w.refuses(w.open("safe", urls), "EvidenceNotAllowed");
  await w.refuses(w.open("safe", ["", LIDO[1]]), "EvidenceRequired");
  await w.open("safe", LIDO);
});

// Hard rules

test("every hard rule is reported, and the preview costs nothing", async () => {
  const preview = async (id, cap = CAP) => { const [version, breach, idle, needsEvidence, validAt] = await w.read(w.guardian, "previewCap", [w.vault.address, id, cap]); return { version, breach, idle, needsEvidence, validAt }; };
  const ok = await preview(w.ids.safe);
  assert.deepEqual([ok.breach, ok.idle, ok.needsEvidence], [0n, false, true]);
  assert.equal((await preview(w.ids.highLltv)).breach, LLTV);
  assert.equal((await preview(w.ids.safe, MAX_CAP + 1n)).breach, 8n);
  assert.equal((await preview(w.ids.highLltv, MAX_CAP + 1n)).breach, 9n);
  await w.refuses(preview(`0x${"9".repeat(64)}`), "UnknownMarket");
  await w.refuses(w.read(w.guardian, "previewCap", [w.at.weth, w.ids.safe, CAP]), "UnknownVault");

  const v = await createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { salt: `0x${"6".repeat(64)}` });
  await w.run(w.owner, w.guardian, "publishMandate", [v.address, w.mandate({
    oracles: [w.at.weth], irms: [w.at.weth], bannedCollateral: [w.at.usde], allowedCollateral: [w.at.wsteth],
  })]);
  const mask = async (name) => (await w.read(w.guardian, "previewCap", [v.address, w.ids[name], CAP]))[1];
  assert.equal(await mask("safe"), 2n + 4n);
  assert.equal(await mask("wrongClass"), 2n + 4n + 16n + 32n);
  assert.equal(await mask("imitation"), 2n + 4n + 32n);
});

test("an idle market without collateral is never a breach", async () => {
  const idle = { loanToken: w.at.weth, collateralToken: zeroAddress, oracle: zeroAddress, irm: zeroAddress, lltv: 0n };
  const morpho = { address: w.at.morpho, abi: w.built.morpho.abi };
  await w.run(w.owner, morpho, "enableIrm", [zeroAddress]);
  await w.run(w.owner, morpho, "enableLltv", [0n]);
  await w.run(w.owner, morpho, "createMarket", [idle]);
  const p = await w.read(w.guardian, "previewCap", [w.vault.address, marketId(idle), 2n ** 184n - 1n]);
  assert.deepEqual([p[1], p[2], p[3]], [0n, true, false]);
  await w.run(w.curator, w.vault, "submitCap", [idle, 2n ** 184n - 1n]);
  await w.run(w.keeper, w.guardian, "openCase", [w.vault.address, marketId(idle), "", ""]);
});

// Cases and rulings

test("an LLTV breach is revoked before it takes effect", async () => {
  await w.submit("highLltv");
  const id = await w.open("highLltv");
  await w.rule(id, VETO_HARD, { breach: LLTV });
  assert.equal((await w.caseOf(id)).state, VETOED);
  assert.equal((await w.pending("highLltv")).validAt, 0n);
  await w.pass(DAY);
  await w.refuses(w.run(w.curator, w.vault, "acceptCap", [w.markets.highLltv]), "NoPendingValue");
});

test("a soft veto revokes, a clearance and a warning leave the cap alone", async () => {
  for (const [market, urls, outcome, state, left] of [
    ["wrongClass", ETHENA, VETO_SOFT, VETOED, false], ["safe", LIDO, CLEARED, CLEAR, true], ["imitation", LIDO, UNCLEAR, WARNED, true],
  ]) {
    await w.submit(market);
    const id = await w.open(market, urls);
    await w.rule(id, outcome);
    assert.equal((await w.caseOf(id)).state, state, market);
    assert.equal((await w.pending(market)).validAt !== 0n, left, market);
  }
  assert.deepEqual(await w.balanced(), { total: 3n, open: 0n, vetoed: 1n, cleared: 1n, unclear: 1n, stale: 0n, balanced: true });
});

test("mistake 5: only the court rules", async () => {
  await w.submit("highLltv");
  const id = await w.open("highLltv");
  for (const who of [w.owner, w.curator, w.keeper, w.stranger]) await w.refuses(w.rule(id, VETO_HARD, { breach: LLTV, who }), "NotCourt");
});

test("mistake 5: every open case can be closed by anyone once it is over", async () => {
  await w.submit("safe");
  const id = await w.open("safe", LIDO);
  await w.refuses(w.run(w.stranger, w.guardian, "closeCase", [id]), "StillOpen");
  await w.pass(3n * DAY + 1n);
  await w.run(w.stranger, w.guardian, "closeCase", [id]);
  assert.equal((await w.caseOf(id)).state, STALE);
  await w.refuses(w.run(w.stranger, w.guardian, "closeCase", [id]), "AlreadyRuled");
});

test("mistake 1: closing or reopening a case cannot cancel a ruling that is on its way", async () => {
  await w.submit("wrongClass");
  const id = await w.open("wrongClass", ETHENA);
  await w.pass(3n * DAY + 1n);
  await w.run(w.curator, w.guardian, "closeCase", [id]);
  await w.rule(id, VETO_SOFT);
  assert.equal((await w.pending("wrongClass")).validAt, 0n);

  await w.submit("wrongClass");
  const next = await w.open("wrongClass", ETHENA);
  await w.pass(3n * DAY + 1n);
  await w.run(w.curator, w.guardian, "closeCase", [next]);
  await w.open("wrongClass", ETHENA, { who: w.curator });
  assert.equal((await w.caseOf(next)).round, 1);
  await w.rule(next, VETO_SOFT);
  assert.equal((await w.caseOf(next)).state, VETOED);
});

test("mistake 1: a curator's useless case does not use up anyone's chance", async () => {
  await w.submit("wrongClass");
  const burnt = await w.open("wrongClass", LIDO, { who: w.curator });
  await w.rule(burnt, UNCLEAR);
  const other = await w.open("wrongClass", ["https://docs.ethena.fi/a", "https://docs.ethena.fi/b"], { who: w.curator });
  await w.rule(other, CLEARED);
  const good = await w.open("wrongClass", ETHENA);
  await w.rule(good, VETO_SOFT);
  assert.equal((await w.pending("wrongClass")).validAt, 0n);
});

test("mistake 2: an unclear ruling is not final while the cap is pending", async () => {
  await w.submit("wrongClass");
  const id = await w.open("wrongClass", ETHENA);
  await w.rule(id, UNCLEAR);
  await w.open("wrongClass", ETHENA);
  const c = await w.caseOf(id);
  assert.deepEqual([c.state, c.round, c.outcome], [OPEN, 2, UNCLEAR]);
  await w.rule(id, VETO_SOFT, { round: 1n });
  assert.equal((await w.caseOf(id)).state, OPEN, "a ruling for round 1 must not count in round 2");
  await w.rule(id, VETO_SOFT, { round: 2n });
  assert.equal((await w.caseOf(id)).state, VETOED);
});

test("mistake 7: opening somebody's case first only helps them, and a proof is used once", async () => {
  await w.submit("wrongClass");
  const id = await w.open("wrongClass", ETHENA, { who: w.curator });
  await w.open("wrongClass", ETHENA, { who: w.keeper });
  assert.equal((await w.caseOf(id)).opener, getAddress(w.curator.account.address));
  assert.equal((await w.balanced()).total, 1n);
  await w.rule(id, VETO_SOFT);
  const { receipt } = await w.rule(id, VETO_SOFT);
  assert.equal(receipt.logs.length, 1, "the second delivery only logs that it was ignored");
  assert.equal(await w.pub.getBalance({ address: w.guardian.address }), 0n);
});

test("mistake 10: lists are paginated and the page size is bounded", async () => {
  await w.submit("safe");
  for (let i = 0; i < 53; i++) await w.open("safe", [`https://docs.lido.fi/${i}`, LIDO[1]]);
  const [total, ids] = await w.read(w.guardian, "listCases", [0n, 1000n]);
  assert.deepEqual([total, ids.length], [53n, 50]);
  const rest = (await w.read(w.guardian, "listCases", [50n, 50n]))[1];
  assert.equal(new Set([...ids, ...rest]).size, 53);
  assert.equal((await w.read(w.guardian, "listCases", [53n, 50n]))[1].length, 0);
  assert.deepEqual((await w.read(w.guardian, "listVaults", [0n, 50n]))[1], [getAddress(w.vault.address)]);
});

// Attacks from the brief

test("attack: a ruling for an old submission never hits a new one", async () => {
  await w.submit("wrongClass");
  const id = await w.open("wrongClass", ETHENA);
  await w.run(w.curator, w.vault, "revokePendingCap", [w.ids.wrongClass]);
  await w.pass(5);
  await w.submit("wrongClass", CAP * 2n);
  await w.rule(id, VETO_SOFT);
  assert.equal((await w.caseOf(id)).state, STALE);
  assert.equal((await w.pending("wrongClass")).value, CAP * 2n);
});

test("attack: the same cap submitted again is a new submission", async () => {
  await w.submit("wrongClass");
  const id = await w.open("wrongClass", ETHENA);
  await w.run(w.curator, w.vault, "revokePendingCap", [w.ids.wrongClass]);
  await w.pass(5);
  await w.submit("wrongClass");
  await w.rule(id, VETO_SOFT);
  assert.notEqual((await w.pending("wrongClass")).validAt, 0n);
  assert.notEqual(await w.open("wrongClass", ETHENA), id);
});

test("attack: a shorter timelock lets a curator repeat validAt to the second with another cap", async () => {
  const v = await createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { timelock: 3n * DAY, salt: `0x${"4".repeat(64)}` });
  const vault = w.vaultAt(v.address);
  await w.run(w.owner, w.guardian, "publishMandate", [v.address, w.mandate()]);
  await w.run(w.owner, vault, "submitGuardian", [w.guardian.address]);
  await w.run(w.owner, vault, "submitTimelock", [DAY]);
  await w.pass(DAY + 60n);
  await w.run(w.owner, vault, "submitCap", [w.markets.wrongClass, CAP]);
  const { validAt } = await w.pending("wrongClass", vault);
  const id = await w.open("wrongClass", ETHENA, { v: vault });
  await w.pass(2n * DAY - 60n);
  await w.run(w.owner, vault, "acceptTimelock");
  await w.run(w.owner, vault, "revokePendingCap", [w.ids.wrongClass]);
  await w.chain.setNextBlockTimestamp({ timestamp: validAt - DAY });
  await w.run(w.owner, vault, "submitCap", [w.markets.wrongClass, CAP * 2n]);
  assert.deepEqual(await w.pending("wrongClass", vault), { value: CAP * 2n, validAt });
  await w.rule(id, VETO_SOFT);
  assert.equal((await w.caseOf(id)).state, STALE);
  assert.equal((await w.pending("wrongClass", vault)).value, CAP * 2n);
});

test("attack: a cap accepted while the ruling is in flight", async () => {
  await w.submit("wrongClass");
  const id = await w.open("wrongClass", ETHENA);
  await w.pass(DAY);
  await w.run(w.curator, w.vault, "acceptCap", [w.markets.wrongClass]);
  await w.rule(id, VETO_SOFT);
  assert.equal((await w.caseOf(id)).state, STALE);
  assert.equal((await w.read(w.vault, "config", [w.ids.wrongClass]))[0], CAP, "CapWarden cannot undo an accepted cap");
});

test("attack: a ruling after the timelock still counts while nobody has accepted the cap", async () => {
  await w.submit("wrongClass");
  const id = await w.open("wrongClass", ETHENA);
  await w.pass(DAY + 60n);
  await w.rule(id, VETO_SOFT);
  assert.equal((await w.pending("wrongClass")).validAt, 0n);
});

test("attack: a mandate edited after the cap was submitted does not change its case", async () => {
  await w.submit("highLltv");
  await w.run(w.owner, w.guardian, "publishMandate", [w.vault.address, w.mandate({ maxLltv: LLTV_HIGH })]);
  const id = await w.open("highLltv");
  assert.deepEqual([(await w.caseOf(id)).version, (await w.caseOf(id)).breach], [0, 1]);
  await w.refuses(w.run(w.owner, w.guardian, "publishMandate", [w.vault.address, w.mandate({ maxLltv: LLTV_HIGH })]), "TooSoon");
});

test("attack: a looser mandate cannot be timed around the notice period", async () => {
  await w.run(w.owner, w.guardian, "publishMandate", [w.vault.address, w.mandate({ maxLltv: LLTV_HIGH })]);
  await w.refuses(w.run(w.owner, w.guardian, "publishMandate", [w.vault.address, w.mandate()]), "TooSoon");
  const preview = async () => (await w.read(w.guardian, "previewCap", [w.vault.address, w.ids.highLltv, CAP]));
  assert.deepEqual((await preview()).slice(0, 2), [0n, 1n]);
  await w.pass(13n * DAY - 30n);
  assert.equal((await preview())[0], 0n, "a cap that takes effect within the notice keeps the old version");
  await w.pass(60);
  assert.deepEqual((await preview()).slice(0, 2), [1n, 0n]);
  // Raising the timelock at once must not pull a cap under a version that is younger than its submission.
  await w.run(w.owner, w.vault, "submitTimelock", [14n * DAY]);
  await w.pass(2n * DAY);
  await w.run(w.owner, w.guardian, "publishMandate", [w.vault.address, w.mandate()]);
  // Asked by timestamp, not by preview: a second later the version is public already and binds new caps rightly.
  const { publishedAt } = await w.read(w.guardian, "getMandate", [w.vault.address, 2n]);
  assert.equal(await w.read(w.guardian, "versionFor", [w.vault.address, publishedAt + 14n * DAY]), 1n);
  assert.equal(await w.read(w.guardian, "versionFor", [w.vault.address, publishedAt + 14n * DAY + 1n]), 2n);
});

test("attack: a token that breaks or floods its symbol cannot stop the court", async () => {
  // Runtime codes that return 100,000 zero bytes, loop until the gas is gone, revert with data, or return nothing.
  const codes = { flood: "620186a05ff3", burn: "5b5f56", refuse: "60205ffd", empty: "00" };
  for (const [name, code] of Object.entries(codes)) {
    const size = (code.length / 2).toString(16).padStart(2, "0");
    const hash = await w.stranger.sendTransaction({ data: `0x60${size}8060095f395ff3${code}` });
    const { contractAddress } = await w.pub.waitForTransactionReceipt({ hash });
    assert.ok((await w.pub.getCode({ address: contractAddress }))?.length > 2, name);
    const s = await w.read(w.guardian, "symbolOf", [contractAddress]);
    assert.ok(s.length <= 256, name);
  }
  assert.equal(await w.read(w.guardian, "symbolOf", [w.at.fake]), "wstETH");
  assert.equal(await w.read(w.guardian, "symbolOf", [w.stranger.account.address]), "");
  const long = await create(w.pub, w.owner, w.built.token, ["x", "y".repeat(400)]);
  assert.equal(await w.read(w.guardian, "symbolOf", [long.address]), "");
});

test("attack: the court cannot call a compliant cap a hard breach, or the other way round", async () => {
  await w.submit("safe");
  const id = await w.open("safe", LIDO);
  for (const [outcome, breach] of [[VETO_HARD, 1n], [VETO_HARD, 0n], [CLEARED, 1n], [0, 0n], [5, 0n]]) {
    await w.rule(id, outcome, { breach });
    assert.equal((await w.caseOf(id)).state, OPEN);
  }
  await w.submit("highLltv");
  const hard = await w.open("highLltv");
  await w.rule(hard, CLEARED);
  await w.rule(12345n, VETO_SOFT);
  assert.equal((await w.caseOf(hard)).state, OPEN);
});

// Trust limits

test("CapWarden cannot entrench itself: the owner can replace it after the timelock", async () => {
  await w.run(w.owner, w.vault, "submitGuardian", [w.stranger.account.address]);
  const seat = await w.read(w.guardian, "seat", [w.vault.address]);
  assert.equal(seat[0], true);
  assert.equal(seat[2], w.stranger.account.address);
  assert.ok(seat[3] > 0n);
  const names = w.guardian.abi.filter((f) => f.type === "function").map((f) => f.name);
  assert.ok(!names.some((n) => /revokePending(Guardian|Timelock)/.test(n)));
  assert.ok(!w.built.guardian.bytecode.includes("1ecca77c") && !w.built.guardian.bytecode.includes("c9649aa9"));
  await w.submit("highLltv");
  const id = await w.open("highLltv");
  await w.pass(DAY);
  await w.run(w.stranger, w.vault, "acceptGuardian");
  await w.rule(id, VETO_HARD, { breach: LLTV });
  assert.equal((await w.caseOf(id)).state, STALE);
  await w.refuses(w.open("highLltv"), "NotGuardian");
});

test("a zero timelock leaves no time for a veto", async () => {
  const v = await createVault(w.pub, w.owner, w.built, w.at.factory, w.at.weth, { timelock: 0n, salt: `0x${"5".repeat(64)}` });
  const vault = w.vaultAt(v.address);
  await w.run(w.owner, w.guardian, "publishMandate", [v.address, w.mandate()]);
  await w.run(w.owner, vault, "submitGuardian", [w.guardian.address]);
  await w.run(w.owner, vault, "submitCap", [w.markets.highLltv, CAP]);
  await w.run(w.owner, vault, "acceptCap", [w.markets.highLltv]);
  assert.equal(await w.read(w.entry, "isWarded", [v.address, DAY, 1n]), false);
});

// The example consumer, with real vault shares

const fund = async (amount) => {
  const weth = w.token(w.at.weth);
  await w.run(w.depositor, weth, "mint", [w.depositor.account.address, amount]);
  await w.run(w.depositor, weth, "approve", [w.entry.address, amount]);
};
const enableSafeMarket = async () => {
  await w.submit("safe", MAX_CAP);
  await w.pass(DAY);
  await w.run(w.stranger, w.vault, "acceptCap", [w.markets.safe]);
  await w.run(w.curator, w.vault, "setSupplyQueue", [[w.ids.safe]]);
};

test("consumer: enters only a warded vault and leaves when the seat is about to change", async () => {
  const me = w.depositor.account.address;
  const amount = parseEther("10");
  await enableSafeMarket();
  await fund(amount);
  await w.refuses(w.run(w.depositor, w.entry, "deposit", [w.vault.address, amount, 0n, 0n, 1n]), "TimelockTooShort");
  await w.refuses(w.run(w.depositor, w.entry, "deposit", [w.vault.address, amount, 0n, 2n * DAY, 1n]), "NotWarded");
  await w.refuses(w.run(w.depositor, w.entry, "deposit", [w.vault.address, amount, amount * 2n, DAY, 1n]), "PriceTooLow");
  await w.run(w.depositor, w.entry, "deposit", [w.vault.address, amount, amount, DAY, 1n]);
  const shares = await w.read(w.vault, "balanceOf", [me]);
  assert.equal(shares, amount);
  await w.refuses(w.run(w.stranger, w.entry, "exitFor", [me, w.vault.address]), "NoOrder");
  await w.run(w.depositor, w.entry, "setExitOrder", [w.vault.address, DAY, 1n, parseEther("0.99")]);
  await w.run(w.depositor, w.vault, "approve", [w.entry.address, shares]);
  await w.refuses(w.run(w.stranger, w.entry, "exitFor", [me, w.vault.address]), "StillWarded");
  await w.run(w.owner, w.vault, "submitGuardian", [w.stranger.account.address]);
  await w.run(w.stranger, w.entry, "exitFor", [me, w.vault.address]);
  assert.equal(await w.read(w.vault, "balanceOf", [me]), 0n);
  const back = await w.read(w.token(w.at.weth), "balanceOf", [me]);
  assert.ok(back >= amount - 1n, `${back}`);
  assert.equal(await w.read(w.token(w.at.weth), "balanceOf", [w.entry.address]), 0n);
  await w.refuses(w.run(w.stranger, w.entry, "exitFor", [me, w.vault.address]), "NoOrder");
});

test("consumer: a looser mandate opens the exit long before it can bind", async () => {
  const me = w.depositor.account.address;
  await enableSafeMarket();
  await fund(CAP);
  await w.run(w.depositor, w.entry, "deposit", [w.vault.address, CAP, 0n, DAY, 1n]);
  await w.refuses(w.run(w.depositor, w.entry, "setExitOrder", [w.vault.address, DAY, 2n, 0n]), "NotWarded");
  await w.run(w.depositor, w.entry, "setExitOrder", [w.vault.address, DAY, 1n, 0n]);
  await w.run(w.depositor, w.vault, "approve", [w.entry.address, CAP]);
  await w.run(w.owner, w.guardian, "publishMandate", [w.vault.address, w.mandate({ maxLltv: LLTV_HIGH })]);
  await w.refuses(w.run(w.depositor, w.entry, "deposit", [w.vault.address, 1n, 0n, DAY, 1n]), "NotWarded");
  await w.run(w.stranger, w.entry, "exitFor", [me, w.vault.address]);
  assert.equal(await w.read(w.vault, "balanceOf", [me]), 0n);
});

test("attack: a flood of junk cases does not keep the keeper from the real one", async () => {
  await w.submit("wrongClass");
  for (let i = 0; i < 60; i++) await w.open("wrongClass", [`https://docs.lido.fi/${i}`, LIDO[1]], { who: w.curator });
  const court = w.localCourt();
  const keeper = keeperOf(court, { maxCases: 50 });
  await keeper.tick();
  assert.equal((await w.pending("wrongClass")).validAt, 0n);
  assert.ok(court.rulings.size <= 4, `${court.rulings.size} rulings were paid for`);
});

test("consumer: a warning on a case does not let a stranger push depositors out", async () => {
  const me = w.depositor.account.address;
  await enableSafeMarket();
  await fund(CAP);
  await w.run(w.depositor, w.entry, "deposit", [w.vault.address, CAP, 0n, DAY, 1n]);
  await w.run(w.depositor, w.entry, "setExitOrder", [w.vault.address, DAY, 1n, 0n]);
  await w.run(w.depositor, w.vault, "approve", [w.entry.address, CAP]);
  await w.submit("imitation");
  await w.rule(await w.open("imitation", LIDO, { who: w.stranger }), UNCLEAR);
  await w.refuses(w.run(w.stranger, w.entry, "exitFor", [me, w.vault.address]), "StillWarded");
  await w.run(w.depositor, w.entry, "cancelExitOrder", [w.vault.address]);
  await w.run(w.owner, w.vault, "submitGuardian", [w.stranger.account.address]);
  await w.refuses(w.run(w.stranger, w.entry, "exitFor", [me, w.vault.address]), "NoOrder");
});

// Keeper with the real court code

test("end to end: the keeper finds every pending cap and the real court code settles each one", async () => {
  for (const name of ["safe", "highLltv", "wrongClass", "imitation"]) await w.submit(name);
  const court = w.localCourt();
  const keeper = keeperOf(court);
  for (let i = 0; i < 3; i++) {
    const errors = (await keeper.tick()).filter((r) => r.step === "error");
    assert.deepEqual(errors, []);
  }
  const live = async (name) => (await w.pending(name)).validAt !== 0n;
  assert.deepEqual(await Promise.all(["safe", "highLltv", "wrongClass", "imitation"].map(live)), [true, false, false, true]);
  assert.deepEqual(await w.balanced(), { total: 5n, open: 0n, vetoed: 2n, cleared: 1n, unclear: 2n, stale: 0n, balanced: true });
  const reasons = [...court.rulings.values()].map((r) => r.ruling.reason).sort();
  assert.deepEqual(reasons, ["ADDRESS_NOT_ON_ISSUER_PAGE", "ADDRESS_NOT_ON_ISSUER_PAGE", "HARD_RULE_BROKEN", "ISSUER_PAGE_SAYS_SO", "ISSUER_PAGE_SAYS_SO"]);
  assert.deepEqual(await keeper.tick(), [], "nothing is left to do");
});

test("mistake 9: a page that is down costs nobody anything, and the keeper tries again", async () => {
  await w.submit("wrongClass");
  const court = w.localCourt({ pages: {} });
  const keeper = keeperOf(court);
  const first = await keeper.tick();
  assert.ok(first.some((r) => r.error?.includes("IDENTITY_PAGE_UNREACHABLE")));
  assert.equal((await w.balanced()).open, 1n);
  court.pages = PAGES;
  await keeper.tick();
  assert.equal((await w.pending("wrongClass")).validAt, 0n);
});

test("keeper: resends a ruling whose message never arrived, and closes stale cases", async () => {
  await w.submit("wrongClass");
  let clock = 1000;
  const court = w.localCourt({ deliver: false });
  const keeper = keeperOf(court, { now: () => clock });
  const steps = async () => (await keeper.tick()).map((r) => r.step);
  assert.deepEqual(await steps(), ["opened", "decided"]);
  assert.deepEqual(await steps(), ["awaiting-finality"]);
  clock += 5400;
  assert.deepEqual(await steps(), ["resent"]);
  assert.equal((await w.pending("wrongClass")).validAt, 0n);

  await w.submit("safe");
  assert.deepEqual(await steps(), ["opened", "decided"]);
  await w.run(w.curator, w.vault, "revokePendingCap", [w.ids.safe]);
  assert.deepEqual(await steps(), ["closed"]);
});

test("keeper: judges the most urgent cap first and spends within its limit", async () => {
  await w.submit("highLltv");
  await w.pass(60);
  await w.submit("wrongClass");
  const court = w.localCourt();
  await keeperOf(court, { maxDecisions: 1 }).tick();
  assert.equal((await w.pending("highLltv")).validAt, 0n);
  assert.notEqual((await w.pending("wrongClass")).validAt, 0n);
});

test("preflight probe: the simulated deployment returns the real vault code", async () => {
  const b = w.built;
  const token = encodeDeployData({ abi: b.token.abi, bytecode: b.token.bytecode, args: ["a", "b"] });
  const data = encodeDeployData({ abi: b.probe.abi, bytecode: b.probe.bytecode, args: [token, b.vault.bytecode, w.at.morpho] });
  assert.ok(data.length / 2 < 49_152, "init code limit");
  const out = await w.pub.call({ account: w.owner.account, data });
  assert.equal((out.data.length - 2) / 2, b.vault.runtimeBytes);
});
