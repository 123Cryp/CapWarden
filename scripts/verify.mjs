// Needs no key. Rebuilds every claim from public chain data instead of trusting results/proof.json.
import fs from "node:fs";
import path from "node:path";
import { encodeDeployData } from "viem";
import { ROOT } from "./compile.mjs";
import { loadJson, same } from "./net.mjs";
import { EXPECTED, RULED, endedAsExpected, keeperLogs } from "./proof.mjs";
import { connect } from "./setup.mjs";
import { ISSUER, STATES } from "./stack.mjs";
import { checkVendor } from "./vendor.mjs";

const lines = [];
let failed = 0;
const say = (text) => { console.log(text); lines.push(text); };
const check = async (name, run) => {
  let ok = false;
  let why = "";
  try { ok = await run(); } catch (e) { why = `: ${String(e.shortMessage ?? e.message).slice(0, 200)}`; }
  say(`${ok ? "PASS" : "FAIL"} ${name}${why}`);
  if (!ok) failed++;
};

await check("third-party sources equal their upstream git objects", () => checkVendor().problems.length === 0);
const { pub, d, built, guardian, vault, court } = await connect({ readOnly: true });
const read = (c, functionName, args = []) => pub.readContract({ ...c, functionName, args });
const factory = { address: d.factory.address, abi: built.factory.abi };

const createdFrom = async (name, artifact, args) => {
  const [tx, receipt] = await Promise.all([pub.getTransaction({ hash: d[name].tx }), pub.getTransactionReceipt({ hash: d[name].tx })]);
  return receipt.status === "success" && same(receipt.contractAddress, d[name].address)
    && same(tx.input, encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, ...(args ? { args } : {}) }));
};
const deployer = (await pub.getTransaction({ hash: d.morpho.tx })).from;
await check("Morpho Blue was created from the unmodified source", () => createdFrom("morpho", built.morpho, [deployer]));
await check("AdaptiveCurveIrm was created from the unmodified source", () => createdFrom("irm", built.irm, [d.morpho.address]));
await check("the Vault V1.1 factory was created from the unmodified source", () => createdFrom("factory", built.factory, [d.morpho.address]));
await check("the guardian was created from the source in this repository", () => createdFrom("guardian", built.guardian, [d.factory.address]));
await check("the vault was made by that factory", () => read(factory, "isMetaMorpho", [vault.address]));
await check("the guardian accepts only the court", async () => same(await read(guardian, "court"), d.court.address));
await check("the court sends only to the guardian", async () => same(JSON.parse(await court.read("get_config")).guardian, guardian.address));
await check("CapWarden sits in the vault's guardian seat", async () => (await read(guardian, "seat", [vault.address]))[0]);
await check("accounting is balanced and the guardian holds no money", async () => (await read(guardian, "accounting"))[6] && (await pub.getBalance({ address: guardian.address })) === 0n);

const [, ids] = await read(guardian, "listCases", [0n, 50n]);
const cases = await Promise.all(ids.map(async (id) => ({ id, ...(await read(guardian, "getCase", [id]))[0] })));
const hex = (id) => `0x${id.toString(16).padStart(64, "0")}`;
const revokes = await keeperLogs(pub, guardian, d.guardian.block, "CapRevoked");
const vaultRevokes = await keeperLogs(pub, vault, d.guardian.block, "RevokePendingCap");
const slowest = [];
for (const name of RULED) {
  const mine = cases.filter((c) => c.marketId === d.markets[name].id);
  await check(`${name}: ${EXPECTED[name].state}, and the court's own record says the same`, async () => {
    const ended = [];
    for (const c of mine) {
      const r = await court.ruling(hex(c.id), c.round);
      if (!r || r.outcome !== c.outcome) return false;
      ended.push({ state: STATES[c.state], reason: r.reason });
      if (r.quote && r.quote.length < 16) return false;
      slowest.push(Number(c.ruledAt - c.openedAt));
    }
    return endedAsExpected(name, ended);
  });
  if (EXPECTED[name].state === "Vetoed") {
    await check(`${name}: the vault logged the revocation in the ruling's own transaction, called by CapWarden`, () => mine.filter((c) => STATES[c.state] === "Vetoed").every((c) => {
      const mark = revokes.find((e) => e.args.caseId === c.id);
      return mark && vaultRevokes.some((e) => e.transactionHash === mark.transactionHash && same(e.args.caller, guardian.address) && e.args.id === c.marketId);
    }));
  }
}
await check("a ruling for a replaced cap was ignored", async () => (await keeperLogs(pub, guardian, d.guardian.block, "RulingIgnored")).length > 0 && cases.some((c) => c.marketId === d.markets.stale.id && STATES[c.state] === "Stale"));
await check("the safe cap took effect", async () => (await read(vault, "config", [d.markets.safe.id]))[0] > 0n);
await check("every transaction in results/proof.json succeeded", async () => {
  const proof = loadJson(path.join(ROOT, "results", "proof.json"), null);
  // decide:stale and other court transactions live on the GenLayer layer and have their own receipts.
  const hashes = Object.entries(proof.tx).filter(([name]) => !name.startsWith("decide:")).map(([, hash]) => hash);
  return (await Promise.all(hashes.map((hash) => pub.getTransactionReceipt({ hash })))).every((r) => r.status === "success");
});
if (slowest.length) say(`INFO slowest ruling took ${Math.round(Math.max(...slowest) / 60)} minutes, the vault's timelock is ${Number(await read(vault, "timelock")) / 3600} hours`);
for (const [symbol, address] of Object.entries(ISSUER)) {
  const pair = loadJson(path.join(ROOT, "keeper", "evidence.json")).tokens[address.toLowerCase()][0];
  try {
    const body = (await (await fetch(pair[0])).text()).toLowerCase();
    say(`INFO ${symbol}: the issuer's page ${body.includes(address.toLowerCase()) ? "shows" : "does not show in plain HTML"} ${address}`);
  } catch (e) {
    say(`INFO ${symbol}: could not fetch ${pair[0]}`);
  }
}
say(failed ? `${failed} checks failed` : "all checks passed");
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${lines.join("\n")}\n\`\`\`\n`);
process.exit(failed ? 1 : 0);
