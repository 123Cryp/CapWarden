// The live proof, written so that the tests can run the same steps on a local chain.
// Everything it did is saved in `proof`, and every step is skipped if a former run already did it.
import { parseEther } from "viem";
import { caseHex, json, same } from "./net.mjs";
import { CAP, DAY, LLTV_HIGH, STATES, demoMandate } from "./stack.mjs";

const RULED = ["safe", "highLltv", "wrongClass", "imitation"];
const EXPECTED = {
  safe: { state: "Cleared", reason: "ISSUER_PAGE_SAYS_SO" },
  highLltv: { state: "Vetoed", reason: "HARD_RULE_BROKEN" },
  wrongClass: { state: "Vetoed", reason: "ISSUER_PAGE_SAYS_SO" },
  imitation: { state: "Unclear", reason: "ADDRESS_NOT_ON_ISSUER_PAGE" },
};
// If the first ruling on a soft case is unclear, the proof tries once more: another page, or another round.
const SECOND_TRY = {
  safe: ["https://docs.lido.fi/deployed-contracts/", "https://docs.lido.fi/contracts/wsteth"],
  wrongClass: ["https://docs.ethena.fi/technical-design/key-addresses", "https://docs.ethena.fi/"],
};
const OPPOSITE = { safe: "Vetoed", wrongClass: "Cleared" };

/** One case with the expected end is enough, but none may end the opposite way. Without an opposite, all must agree. */
export function endedAsExpected(name, items) {
  const good = (i) => i.state === EXPECTED[name].state && i.reason === EXPECTED[name].reason;
  if (!items.length) return false;
  return OPPOSITE[name] ? items.some(good) && !items.some((i) => i.state === OPPOSITE[name]) : items.every(good);
}
const DEPOSIT = parseEther("25");

export async function runProof(ctx) {
  const { pub, d, guardian, vault, entry, weth, court, owner, curator, send, makeKeeper, proof, save, log, sleep, outOfTime } = ctx;
  proof.tx ??= {};
  proof.checks ??= {};
  proof.cases ??= {};
  proof.keeper ??= {};
  const read = (c, functionName, args = []) => pub.readContract({ ...c, functionName, args });
  const once = async (name, run) => {
    if (proof.tx[name]) return;
    proof.tx[name] = (await run()).hash;
    save();
    log("tx", name, proof.tx[name]);
  };
  const act = (name, who, c, functionName, args = []) => once(name, () => send(who, { ...c, functionName, args }));
  const check = (name, ok, detail = "") => {
    proof.checks[name] = { ok: Boolean(ok), detail: String(detail) };
    save();
    log(ok ? "PASS" : "FAIL", name, detail);
  };
  // An attack passes only when the contract refuses it for the expected reason.
  const refused = async (name, expected, who, c, functionName, args) => {
    if (proof.checks[name]?.ok) return;
    try {
      await pub.simulateContract({ ...c, functionName, args, account: who.account });
      check(name, false, "was accepted");
    } catch (e) {
      check(name, json({ m: e.message, c: e.cause?.data?.errorName }).includes(expected), expected);
    }
  };
  const params = (name) => { const { id, ...p } = d.markets[name]; return { ...p, lltv: BigInt(p.lltv) }; };
  const idOf = (name) => d.markets[name].id;
  const pending = async (name) => { const [value, validAt] = await read(vault, "pendingCap", [idOf(name)]); return { value, validAt }; };
  const caseOf = async (id) => { const [c, , , live] = await read(guardian, "getCase", [BigInt(id)]); return { ...c, live, stateName: STATES[c.state] }; };

  await once("fundCurator", async () => {
    const hash = await owner.sendTransaction({ to: curator.account.address, value: parseEther("0.5") });
    await pub.waitForTransactionReceipt({ hash });
    return { hash };
  });

  // 1. The curator proposes four caps.
  for (const name of RULED) {
    await act(`submit:${name}`, curator, vault, "submitCap", [params(name), CAP]);
    proof.cases[name] ??= { cap: CAP.toString(), validAt: (await pending(name)).validAt.toString() };
  }
  save();
  // 2. The owner publishes a looser mandate afterwards. The cases below must still use the first version.
  await act("looserMandate", owner, guardian, "publishMandate", [vault.address, demoMandate({
    oracle: d.oracle.address, irm: d.irm.address, wsteth: d.wsteth.address, usde: d.usde.address,
  }, { maxLltv: LLTV_HIGH })]);

  // 3. A ruling is under way when the curator replaces the cap it was about.
  const stale = (proof.cases.stale ??= {});
  if (stale.id && !stale.replaced && (await caseOf(stale.id)).state !== 1) {
    // An earlier run stopped at the wrong moment and the first cap was judged. Start this scenario again.
    delete proof.cases.stale.id;
    for (const name of ["submit:stale", "open:stale", "decide:stale"]) delete proof.tx[name];
    if ((await pending("stale")).validAt !== 0n) await send(curator, { ...vault, functionName: "revokePendingCap", args: [idOf("stale")] });
  }
  await act("submit:stale", curator, vault, "submitCap", [params("stale"), CAP]);
  if (!stale.id) {
    const { value, validAt } = await pending("stale");
    stale.id = caseHex(await read(guardian, "caseIdOf", [vault.address, idOf("stale"), value, validAt, "", ""]));
    save();
  }
  await act("open:stale", owner, guardian, "openCase", [vault.address, idOf("stale"), "", ""]);
  if (!(await court.ruling(stale.id, 1))) await once("decide:stale", async () => ({ hash: await court.decide(stale.id) }));
  await act("revoke:stale", curator, vault, "revokePendingCap", [idOf("stale")]);
  await act("resubmit:stale", curator, vault, "submitCap", [params("stale"), CAP * 2n]);
  stale.replaced = true;
  save();

  // 4. The keeper carries the other cases to their end without being told what they are.
  const keeper = makeKeeper(proof.keeper, { skip: [idOf("stale")], maxFailures: 10 });
  const casesOf = async () => {
    const out = {};
    for (const id of await keeper.pages("listCases")) {
      const c = await caseOf(id);
      const name = [...RULED, "stale"].find((n) => idOf(n) === c.marketId);
      if (name) (out[name] ??= []).push({ id: caseHex(id), ...c });
    }
    return out;
  };
  const ignored = async () => (await keeperLogs(pub, guardian, d.guardian.block, "RulingIgnored", { caseId: BigInt(stale.id) })).at(-1);
  for (;;) {
    const cases = await casesOf();
    const settled = RULED.every((n) => cases[n]?.length && cases[n].every((c) => c.state !== 1));
    let again = false;
    for (const [name, urls] of Object.entries(settled ? SECOND_TRY : {})) {
      if (cases[name].some((c) => c.stateName !== "Unclear") || proof.tx[`again:${name}`]) continue;
      await act(`again:${name}`, owner, guardian, "openCase", [vault.address, idOf(name), ...urls]);
      again = true;
    }
    if (settled && !again && (await ignored())) break;
    if (outOfTime()) return "Not finished yet. Run 2 Prove again to continue.";
    const report = await keeper.tick();
    save();
    const idle = report.every((r) => ["awaiting-finality", "second-look-later", "error", "queued", "left-alone"].includes(r.step));
    await sleep(idle ? 60_000 : 3_000);
  }

  // 5. What the chain says now.
  const cases = await casesOf();
  for (const name of RULED) {
    const want = EXPECTED[name];
    const rulings = await Promise.all(cases[name].map((c) => court.ruling(c.id, c.round)));
    proof.cases[name].rulings = cases[name].map((c, i) => ({
      id: c.id, round: c.round, state: c.stateName, version: c.version, breach: c.breach,
      openedAt: Number(c.openedAt), ruledAt: Number(c.ruledAt), seconds: Number(c.ruledAt - c.openedAt), validAt: Number(c.validAt), ruling: rulings[i],
    }));
    check(`${name}: ${want.state}`, endedAsExpected(name, cases[name].map((c, i) => ({ state: c.stateName, reason: rulings[i]?.reason }))), rulings.map((r) => r?.reason).join(", "));
    check(`${name}: ruled before the cap could take effect`, cases[name].every((c) => c.ruledAt < c.validAt));
  }
  check("mandate edit: every case kept the version its cap was submitted under", Object.values(cases).flat().every((c) => c.version === 0));
  if (!proof.checks["safe: the cap took effect after the timelock"]) {
    check("safe and imitation: the caps are still pending", (await pending("safe")).validAt > 0n && (await pending("imitation")).validAt > 0n);
  }
  check("vetoed caps are gone", (await pending("highLltv")).validAt === 0n && (await pending("wrongClass")).validAt === 0n);
  if (!proof.tx["cleanup:stale"]) {
    const event = await ignored();
    proof.tx["ignored:stale"] = event.transactionHash;
    const now = await pending("stale");
    check("stale: the late ruling was ignored and the newer cap is untouched", (await caseOf(stale.id)).stateName === "Stale" && now.value === CAP * 2n);
    await act("cleanup:stale", curator, vault, "revokePendingCap", [idOf("stale")]);
  }
  const books = await read(guardian, "accounting");
  check("accounting: every case is in exactly one state", books[6], `${books[0]} cases`);
  check("the guardian holds no money", (await pub.getBalance({ address: guardian.address })) === 0n);

  // 6. Attacks that must be refused.
  const vetoed = BigInt(cases.highLltv[0].id);
  await refused("attack: a stranger rules", "NotCourt", curator, guardian, "rule", [vetoed, 1n, 2n, 0n]);
  await refused("attack: the deployer rules", "NotCourt", owner, guardian, "rule", [vetoed, 1n, 2n, 0n]);
  await refused("attack: the deployer swaps the court", "CourtAlreadySet", owner, guardian, "setCourt", [owner.account.address]);
  await refused("attack: the curator writes the mandate", "NotVaultOwner", curator, guardian, "publishMandate", [vault.address, demoMandate({ oracle: d.oracle.address, irm: d.irm.address, wsteth: d.wsteth.address, usde: d.usde.address })]);
  await refused("attack: a second mandate change inside the notice", "TooSoon", owner, guardian, "publishMandate", [vault.address, demoMandate({ oracle: d.oracle.address, irm: d.irm.address, wsteth: d.wsteth.address, usde: d.usde.address })]);
  await refused("attack: the curator accepts a vetoed cap", "NoPendingValue", curator, vault, "acceptCap", [params("highLltv")]);
  if (!proof.tx.acceptSafe && (await pub.getBlock()).timestamp < (await pending("safe")).validAt) {
    await refused("attack: accepting before the timelock ends", "TimelockNotElapsed", curator, vault, "acceptCap", [params("safe")]);
  }

  // 7. One day later the safe cap takes effect and real test deposits flow into it.
  if (!proof.tx.acceptSafe) {
    const { validAt } = await pending("safe");
    while ((await pub.getBlock()).timestamp <= validAt) {
      if (outOfTime(Number(validAt))) {
        proof.continueAfter = new Date(Number(validAt) * 1000 + 120_000).toISOString();
        save();
        return `The rulings are done. The safe cap's timelock ends at ${proof.continueAfter}. Run 2 Prove again after that.`;
      }
      await sleep(30_000);
    }
  }
  const me = curator.account.address;
  await act("acceptSafe", owner, vault, "acceptCap", [params("safe")]);
  check("safe: the cap took effect after the timelock", (await read(vault, "config", [idOf("safe")]))[0] === CAP);
  await act("supplyQueue", curator, vault, "setSupplyQueue", [[idOf("safe")]]);
  await act("mint", curator, weth, "mint", [me, DEPOSIT]);
  await act("approve", curator, weth, "approve", [entry.address, DEPOSIT]);
  await act("deposit", curator, entry, "deposit", [vault.address, DEPOSIT, DEPOSIT, DAY, 2n]);
  check("consumer: the deposit went through a warded vault", (await read(vault, "balanceOf", [me])) >= DEPOSIT);
  await act("exitOrder", curator, entry, "setExitOrder", [vault.address, DAY, 2n, 0n]);
  await refused("attack: forcing a depositor out while the vault is warded", "StillWarded", owner, entry, "exitFor", [me, vault.address]);

  delete proof.continueAfter;
  const all = Object.values(proof.checks);
  proof.summary = `${all.filter((c) => c.ok).length}/${all.length}`;
  proof.finishedAt ??= new Date().toISOString();
  save();
  log("result", proof.summary);
  return all.every((c) => c.ok) ? "" : "Some checks failed.";
}

export async function keeperLogs(pub, contract, fromBlock, eventName, args) {
  const latest = await pub.getBlockNumber();
  const out = [];
  for (let from = BigInt(fromBlock); from <= latest; from += 5_000n) {
    const to = from + 4_999n > latest ? latest : from + 4_999n;
    out.push(...(await pub.getContractEvents({ ...contract, eventName, args, fromBlock: from, toBlock: to, strict: true })));
  }
  return out;
}

/** Every case, not only the newest page: anyone can open cases, so a cut list could hide the ones that matter. */
export async function allCases(read) {
  const out = [];
  for (let offset = 0n; ; offset += 50n) {
    const [total, ids] = await read("listCases", [offset, 50n]);
    out.push(...(await Promise.all(ids.map(async (id) => ({ id, ...(await read("getCase", [id]))[0] })))));
    if (offset + 50n >= total) return out;
  }
}

export { RULED, EXPECTED, same };
