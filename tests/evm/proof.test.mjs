// Runs the very steps of the live proof on a local chain, with the real court code and rulings that arrive late.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ROOT } from "../../scripts/compile.mjs";
import { CapWardenKeeper } from "../../keeper/index.mjs";
import { loadJson, send } from "../../scripts/net.mjs";
import { runProof } from "../../scripts/proof.mjs";
import { IN_FACT, LIDO, PAGES, start } from "./world.mjs";

let w;
before(async () => { w = await start(8597); });
after(() => w?.node.kill());

test("the live proof passes, survives restarts, and waits for the timelock", async () => {
  // At first the class page of the safe token says too little, so the proof has to use its second page.
  const second = "https://docs.lido.fi/contracts/wsteth";
  const court = w.localCourt({ deliver: false, pages: { ...PAGES, [LIDO[1]]: "wstETH is mentioned here.", [second]: `Contract. ${IN_FACT}.` } });
  const late = [];
  const decide = court.decide;
  court.decide = async (id) => { const r = await decide(id); late.push([id, r.round]); return "0x00"; };
  const deliver = async () => { for (const [id, round] of late.splice(0)) await court.deliverRuling(court.rulings.get(`${id}:${round}`).sent); };
  const at = (address) => ({ address });
  const d = {
    guardian: { address: w.guardian.address, block: "0" }, oracle: at(w.at.oracle), irm: at(w.at.irm), wsteth: at(w.at.wsteth), usde: at(w.at.usde),
    markets: Object.fromEntries(Object.entries(w.markets).map(([n, p]) => [n, { id: w.ids[n], ...p, lltv: p.lltv.toString() }])),
  };
  const proof = {};
  let budget = 3;
  let ticks = 0;
  const ctx = {
    pub: w.pub, d, guardian: w.guardian, vault: w.vault, entry: w.entry, weth: w.token(w.at.weth), court, owner: w.owner, curator: w.curator,
    send: (who, r) => send(w.pub, who, r), proof, save: () => JSON.stringify(proof), log: () => {},
    sleep: async () => { ticks++; await w.pass(60); if (ticks % 4 === 0) await deliver(); },
    outOfTime: (moment) => (moment ? true : budget-- <= 0),
    makeKeeper: (state, extra) => new CapWardenKeeper({
      pub: w.pub, guardian: w.guardian, vaultAbi: w.built.vault.abi, court, state, fromBlock: 0n,
      evidence: loadJson(`${ROOT}/keeper/evidence.json`), send: (r) => send(w.pub, w.keeper, r), ...extra,
    }),
  };
  let answer = await runProof(ctx);
  assert.match(answer, /Not finished yet/);
  for (let i = 0; i < 10 && /Not finished/.test(answer); i++) { budget = 3; answer = await runProof(ctx); }
  assert.match(answer, /Run 2 Prove again after that/);
  await w.pass(86_400);
  answer = await runProof(ctx);
  assert.deepEqual(Object.entries(proof.checks).filter(([, c]) => !c.ok), []);
  assert.equal(answer, "");
  assert.ok(proof.tx["again:safe"] && !proof.tx["again:wrongClass"]);
  assert.equal(proof.summary, `${Object.keys(proof.checks).length}/${Object.keys(proof.checks).length}`);
});
