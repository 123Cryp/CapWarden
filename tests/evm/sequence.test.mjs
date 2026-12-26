// Random sequences of calls by everybody, checked after each step against a plain model of what must be true.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { parseEther } from "viem";
import { DAY, ETHENA, LIDO, NONE, start } from "./world.mjs";

let w;
let exits = 0;
before(async () => { w = await start(8598); });
after(() => w?.node.kill());

const STEPS = Number(process.env.SEQUENCE_STEPS || 250);
const SEEDS = (process.env.SEQUENCE_SEEDS || "1,2,3").split(",").map(Number);
const random = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

for (const seed of SEEDS) {
  test(`accounting holds over ${STEPS} random steps, seed ${seed}`, async () => {
    const snapshot = await w.chain.snapshot();
    const next = random(seed);
    const pick = (list) => list[Math.floor(next() * list.length)];
    const names = ["safe", "highLltv", "wrongClass", "imitation"];
    const cases = [];
    const done = {};
    let minted = 0n;
    const me = w.depositor.account.address;
    const weth = w.token(w.at.weth);
    const attempt = async (label, fn) => {
      try { await fn(); done[label] = (done[label] ?? 0) + 1; return true; } catch (e) {
        if (!/revert/i.test(e.message)) throw e;
        return false;
      }
    };
    await w.run(w.depositor, w.vault, "approve", [w.entry.address, 2n ** 256n - 1n]);
    await w.run(w.depositor, weth, "approve", [w.entry.address, 2n ** 256n - 1n]);
    await w.run(w.depositor, w.entry, "setExitOrder", [w.vault.address, DAY, 1n, 0n]);

    const versions = () => w.read(w.guardian, "mandateCount", [w.vault.address]);
    const steps = {
      order: async () => w.run(w.depositor, w.entry, "setExitOrder", [w.vault.address, DAY, await versions(), 0n]),
      submit: () => w.submit(pick(names), parseEther(String(1 + Math.floor(next() * 1_200_000)))),
      curatorRevokes: () => w.run(w.curator, w.vault, "revokePendingCap", [w.ids[pick(names)]]),
      accept: async () => {
        const name = pick(names);
        await w.run(w.stranger, w.vault, "acceptCap", [w.markets[name]]);
        await w.run(w.curator, w.vault, "setSupplyQueue", [[w.ids[name]]]);
      },
      open: async () => {
        const name = pick(names);
        const { value, validAt } = await w.pending(name);
        if (validAt === 0n) throw new Error("revert: nothing pending");
        const breach = name === "highLltv" || value > parseEther("1000000");
        const urls = next() < 0.8 ? (breach ? NONE : pick([LIDO, ETHENA])) : pick([NONE, LIDO, ETHENA]);
        const id = await w.open(name, urls, { who: pick([w.keeper, w.curator, w.stranger]) });
        if (!cases.includes(id)) cases.push(id);
      },
      rule: async () => {
        if (!cases.length) throw new Error("revert: no case yet");
        const id = pick(cases.slice(-6));
        const was = await w.caseOf(id);
        const before = await w.read(w.vault, "pendingCap", [was.marketId]);
        const outcome = pick([1, 2, 3, 4, 0, 9]);
        const breach = pick([BigInt(was.breach), 1n]);
        const round = pick([BigInt(was.round), BigInt(was.round), 1n]);
        await w.rule(id, outcome, { round, breach });
        const now = await w.read(w.vault, "pendingCap", [was.marketId]);
        const counts = [1, 5].includes(was.state) && was.live && round === BigInt(was.round) && outcome >= 1 && outcome <= 4
          && (outcome === 1) === (was.breach !== 0) && breach === BigInt(was.breach);
        const revoked = counts && outcome <= 2;
        assert.deepEqual(now, revoked ? [0n, 0n] : before, "only a valid veto of this very submission may revoke");
        if (counts) assert.equal((await w.caseOf(id)).state, [0, 2, 2, 3, 4][outcome]);
      },
      close: () => w.run(w.stranger, w.guardian, "closeCase", [cases.length ? pick(cases) : 0n]),
      wait: () => w.pass(Math.floor(next() * 90_000)),
      longWait: () => w.pass(4n * DAY),
      publish: () => w.run(w.owner, w.guardian, "publishMandate", [w.vault.address, w.mandate({ maxLltv: pick([parseEther("0.86"), parseEther("0.95")]) })]),
      deposit: async () => {
        const amount = parseEther(String(1 + Math.floor(next() * 50)));
        await w.run(w.depositor, weth, "mint", [me, amount]);
        minted += amount;
        await w.run(w.depositor, w.entry, "deposit", [w.vault.address, amount, 0n, DAY, await versions()]);
      },
      replaceSeat: () => w.run(w.owner, w.vault, "submitGuardian", [w.stranger.account.address]),
      keepSeat: () => w.run(w.owner, w.vault, "revokePendingGuardian"),
      exit: () => w.run(w.stranger, w.entry, "exitFor", [me, w.vault.address]),
    };
    const weighted = ["submit", "submit", "submit", "open", "open", "open", "open", "rule", "rule", "rule", "rule", "accept", "accept", "wait", "wait",
      "curatorRevokes", "close", "longWait", "publish", "deposit", "deposit", "order", "replaceSeat", "keepSeat", "exit", "exit", "exit"];

    for (let i = 0; i < STEPS; i++) {
      const step = pick(weighted);
      await attempt(step, steps[step]);
      const a = await w.balanced();
      assert.equal(a.balanced, true);
      assert.equal(a.total, BigInt(cases.length));
      if (i % 10 === 0) {
        const states = await Promise.all(cases.map(async (id) => (await w.caseOf(id)).state));
        const count = (s) => BigInt(states.filter((x) => x === s).length);
        assert.deepEqual([a.open, a.vetoed, a.cleared, a.unclear, a.stale], [1, 2, 3, 4, 5].map(count), step);
      }
      assert.equal(await w.read(weth, "balanceOf", [w.entry.address]), 0n, "the consumer never keeps assets");
      assert.equal(await w.read(w.vault, "balanceOf", [w.entry.address]), 0n, "the consumer never keeps shares");
      const inVault = await w.read(w.vault, "convertToAssets", [await w.read(w.vault, "balanceOf", [me])]);
      const total = inVault + (await w.read(weth, "balanceOf", [me]));
      assert.ok(total <= minted && total + 100n >= minted, `depositor owns ${total} of ${minted}`);
    }
    for (const must of ["submit", "open", "rule", "accept", "deposit"]) assert.ok(done[must] > 0, `${must} never succeeded`);
    assert.ok(done.open >= 5, "too few cases to mean anything");
    exits += done.exit ?? 0;
    console.log(`seed ${seed}:`, JSON.stringify(done));
    await w.chain.revert({ id: snapshot });
  });
}

test("the sequences also reached the exit path", () => assert.ok(exits > 0));
