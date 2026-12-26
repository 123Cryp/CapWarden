// A local chain with the unmodified Morpho Blue, IRM and Vault V1.1 factory, plus CapWarden.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createTestClient, createWalletClient, http } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { ROOT, compile } from "../../scripts/compile.mjs";
import { caseHex, create, send } from "../../scripts/net.mjs";
import { CAP, DAY, createVault, demoMandate, deployProtocol, marketId } from "../../scripts/stack.mjs";

export const LIDO = ["https://docs.lido.fi/deployed-contracts/", "https://docs.lido.fi/guides/lido-tokens-integration-guide"];
export const ETHENA = ["https://docs.ethena.fi/technical-design/key-addresses", "https://docs.ethena.fi/"];
export const NONE = ["", ""];
export const IN_FACT = "wstETH is the wrapped form of stETH, a liquid staking token redeemable for ether";
export const OUT_FACT = "USDe is a synthetic dollar, backed with crypto assets and corresponding short futures positions";
export const PAGES = {
  [LIDO[0]]: "<p>wstETH token: 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0</p>",
  [LIDO[1]]: `Guide. ${IN_FACT}. End.`,
  [ETHENA[0]]: "<a href='https://etherscan.io/address/0x4c9edd5852cd905f086c759e8383e09bff1e68b3'>USDe</a>",
  [ETHENA[1]]: `Overview. ${OUT_FACT}. End.`,
};

export async function start(port) {
  // The mutation test points this at a deliberately broken guardian or consumer.
  const mutant = process.env.MUTANT ? JSON.parse(fs.readFileSync(process.env.MUTANT, "utf8")) : {};
  const node = spawn("anvil", ["--port", String(port), "--silent"], { stdio: "inherit" });
  const transport = http(`http://127.0.0.1:${port}`);
  const pub = createPublicClient({ chain: foundry, transport, pollingInterval: 20, cacheTime: 0 });
  const chain = createTestClient({ chain: foundry, mode: "anvil", transport });
  const wallet = (i) => createWalletClient({
    account: mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: i }), chain: foundry, transport,
  });
  for (let i = 0; ; i++) {
    try { await pub.getBlockNumber(); break; } catch (e) {
      if (i > 100) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const [owner, curator, court, depositor, keeper, stranger] = [0, 1, 2, 3, 4, 5].map(wallet);
  const built = { ...compile(), ...mutant };
  const { at, markets } = await deployProtocol(pub, owner, built, (_, run) => run());
  const g = await create(pub, owner, built.guardian, [at.factory]);
  const guardian = { address: g.address, abi: built.guardian.abi };
  const e = await create(pub, owner, built.entry, [g.address]);
  const entry = { address: e.address, abi: built.entry.abi };
  const token = (address) => ({ address, abi: built.token.abi });
  const vaultAt = (address) => ({ address, abi: built.vault.abi });
  const made = await createVault(pub, owner, built, at.factory, at.weth);
  const vault = vaultAt(made.address);
  const ids = Object.fromEntries(Object.entries(markets).map(([k, p]) => [k, marketId(p)]));

  const w = { node, pub, chain, wallet, owner, curator, court, depositor, keeper, stranger, built, at, markets, ids, guardian, entry, vault, token, vaultAt, fromBlock: g.block };
  w.read = (c, functionName, args = []) => pub.readContract({ ...c, functionName, args });
  w.run = (who, c, functionName, args = []) => send(pub, who, { ...c, functionName, args });
  w.refuses = (promise, name) => assert.rejects(promise, (err) => {
    const text = `${err.message} ${err.cause?.data?.errorName ?? ""}`;
    assert.ok(text.includes(name), `expected ${name}, got ${text.slice(0, 500)}`);
    return true;
  });
  w.pass = async (seconds) => { await chain.increaseTime({ seconds: Number(seconds) }); await chain.mine({ blocks: 1 }); };
  w.mandate = (change) => demoMandate(at, change);
  w.submit = (name, cap = CAP, v = vault) => w.run(curator, v, "submitCap", [markets[name], cap]);
  w.pending = async (name, v = vault) => { const [value, validAt] = await w.read(v, "pendingCap", [ids[name]]); return { value, validAt }; };
  w.open = async (name, urls = NONE, { v = vault, who = keeper } = {}) => {
    const { value, validAt } = await w.pending(name, v);
    const id = await w.read(guardian, "caseIdOf", [v.address, ids[name], value, validAt, ...urls]);
    await w.run(who, guardian, "openCase", [v.address, ids[name], ...urls]);
    return id;
  };
  w.rule = (id, outcome, { round = 1n, breach = 0n, who = court } = {}) => w.run(who, guardian, "rule", [id, round, BigInt(outcome), breach]);
  w.caseOf = async (id) => { const [c, identityUrl, classUrl, live] = await w.read(guardian, "getCase", [id]); return { ...c, identityUrl, classUrl, live }; };
  w.balanced = async () => { const a = await w.read(guardian, "accounting"); return { total: a[0], open: a[1], vetoed: a[2], cleared: a[3], unclear: a[4], stale: a[5], balanced: a[6] }; };

  /** The real court code, fed with what the guardian answers on this chain. */
  w.localCourt = (opts = {}) => {
    const rulings = new Map();
    const out = { rulings, pages: PAGES, model: { [IN_FACT]: ["IN_CLASS", IN_FACT], [OUT_FACT]: ["OUT_OF_CLASS", OUT_FACT] }, deliver: true, ...opts };
    const names = ["caseState", "caseRound", "caseLive", "caseBreach", "caseNeedsEvidence", "caseIssuerAddress", "caseClass", "caseHosts", "caseIdentityUrl", "caseClassUrl", "caseSymbol"];
    out.deliverRuling = (args) => w.run(court, guardian, "rule", args.map(BigInt));
    out.ruling = async (id, round) => rulings.get(`${id}:${round}`)?.ruling ?? null;
    out.decide = async (id) => {
      const views = Object.fromEntries(await Promise.all(names.map(async (n) => {
        const v = await w.read(guardian, n, [BigInt(id)]);
        return [n, typeof v === "bigint" ? { n: v.toString() } : v];
      })));
      const input = JSON.stringify({ case_id: id, views, pages: out.pages, model: out.model });
      const res = JSON.parse(execFileSync("python3", [path.join(ROOT, "tests", "run_court.py")], { input }).toString());
      if (res.error) throw new Error(res.error);
      rulings.set(`${id}:${res.ruling.round}`, res);
      if (out.deliver) await out.deliverRuling(res.sent);
      return res.ruling;
    };
    out.resend = async (id) => {
      const c = await w.caseOf(BigInt(id));
      return out.deliverRuling(rulings.get(`${caseHex(id)}:${c.round}`).sent);
    };
    return out;
  };

  await w.refuses(w.run(owner, guardian, "openCase", [vault.address, ids.safe, "", ""]), "CourtNotSet");
  await w.run(owner, guardian, "setCourt", [court.account.address]);
  await w.run(owner, vault, "setCurator", [curator.account.address]);
  await w.run(owner, guardian, "publishMandate", [vault.address, w.mandate()]);
  await w.run(owner, vault, "submitGuardian", [guardian.address]);
  return w;
}

export { CAP, DAY };
