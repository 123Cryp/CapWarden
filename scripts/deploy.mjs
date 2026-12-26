import fs from "node:fs";
import path from "node:path";
import { formatEther, parseEther } from "viem";
import { ROOT, compile } from "./compile.mjs";
import { Court } from "./court.mjs";
import { EXPLORER, assertChain, create, loadDeployment, log, mainKey, publicClient, same, saveDeployment, secondKey, send, walletOf } from "./net.mjs";
import { DAY, createVault, demoMandate, deployProtocol, marketId } from "./stack.mjs";
import { checkVendor } from "./vendor.mjs";

const pub = publicClient();
await assertChain(pub);
const { problems } = checkVendor();
if (problems.length) throw new Error(problems.join("\n"));
const wallet = walletOf(mainKey());
const balance = await pub.getBalance({ address: wallet.account.address });
log("deployer", wallet.account.address, formatEther(balance), "GEN");
const least = process.env.MIN_BALANCE_GEN || "5";
const d = loadDeployment();
if (balance < parseEther(least) && !d.complete) throw new Error(`Fund ${wallet.account.address} at https://testnet-faucet.genlayer.foundation first`);

const built = compile();
// Every finished step is saved, so running again continues where the last run stopped.
const step = async (name, run) => {
  if (d[name]) {
    log(name, "already done");
    return d[name];
  }
  d[name] = await run();
  saveDeployment(d);
  log(name, d[name].address ?? d[name].tx);
  return d[name];
};
const call = (name, contract, functionName, args) => step(name, async () => ({ tx: (await send(pub, wallet, { ...contract, functionName, args })).hash }));

const { at, markets } = await deployProtocol(pub, wallet, built, step);
d.markets = Object.fromEntries(Object.entries(markets).map(([name, p]) => [name, { id: marketId(p), ...p }]));
await step("guardian", () => create(pub, wallet, built.guardian, [at.factory]));
await step("entry", () => create(pub, wallet, built.entry, [d.guardian.address]));
await step("vault", () => createVault(pub, wallet, built, at.factory, at.weth, { timelock: DAY }));

if (!d.court) {
  const court = new Court({ key: mainKey(), pub });
  if (!d.courtTx) {
    d.courtTx = await court.deploy(fs.readFileSync(path.join(ROOT, "contracts", "capwarden_court.py"), "utf8"), [d.guardian.address]);
    saveDeployment(d);
  }
  // The guardian accepts a court only once, so its address is fixed only after finalization.
  try {
    d.court = { address: await court.addressFromDeploy(d.courtTx), tx: d.courtTx };
  } catch (e) {
    if (String(e.message).startsWith("Failed:")) {
      delete d.courtTx;
      saveDeployment(d);
    }
    throw e;
  }
  delete d.courtTx;
  saveDeployment(d);
}
log("court", d.court.address);
const config = await new Court({ address: d.court.address, pub }).waitReadable();
if (!same(config.guardian, d.guardian.address)) throw new Error("The court points at another guardian");

const guardian = { address: d.guardian.address, abi: built.guardian.abi };
const vault = { address: d.vault.address, abi: built.vault.abi };
await call("setCourt", guardian, "setCourt", [d.court.address]);
// The curator is a second wallet, so the proof shows two parties and not one account talking to itself.
d.curator = walletOf(secondKey()).account.address;
await call("setCurator", vault, "setCurator", [d.curator]);
await call("mandate", guardian, "publishMandate", [vault.address, demoMandate(at)]);
// The first guardian of a vault takes the seat at once. Every later change waits for the timelock.
await call("seat", vault, "submitGuardian", [guardian.address]);

const [court, seated] = await Promise.all([
  pub.readContract({ ...guardian, functionName: "court" }),
  pub.readContract({ ...vault, functionName: "guardian" }),
]);
if (!same(court, d.court.address) || !same(seated, guardian.address)) throw new Error("The seat or the court is not what this run set");
d.complete = true;
saveDeployment(d);

// The page reads its default addresses from this file.
fs.writeFileSync(path.join(ROOT, "deployment.json"), `${JSON.stringify({ guardian: guardian.address, court: d.court.address, vault: vault.address, entry: d.entry.address, fromBlock: d.guardian.block, network: d.network, markets: Object.fromEntries(Object.entries(d.markets).map(([n, m]) => [n, m.id])) }, null, 2)}\n`);
log("done", `${EXPLORER}/address/${guardian.address}`);
