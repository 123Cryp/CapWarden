import path from "node:path";
import { CapWardenKeeper } from "../keeper/index.mjs";
import { ROOT, compile } from "./compile.mjs";
import { Court } from "./court.mjs";
import { assertChain, loadDeployment, loadJson, log, mainKey, publicClient, send, walletOf } from "./net.mjs";

export async function connect({ readOnly = false } = {}) {
  const pub = publicClient();
  await assertChain(pub);
  const d = loadDeployment();
  if (!d.complete) throw new Error("Run 1 Deploy first; the deployment file is not complete");
  const built = compile();
  const at = (name, abi) => ({ address: d[name].address, abi: built[abi ?? name].abi });
  const wallet = readOnly ? null : walletOf(mainKey());
  return {
    pub, d, built, wallet,
    guardian: at("guardian"), entry: at("entry"), vault: at("vault"), weth: at("weth", "token"),
    court: new Court({ key: readOnly ? null : mainKey(), address: d.court.address, pub }),
  };
}

export function keeperFor({ pub, d, built, guardian, court, wallet }, state, extra = {}) {
  return new CapWardenKeeper({
    pub, guardian, vaultAbi: built.vault.abi, state, log,
    fromBlock: d.guardian.block,
    evidence: loadJson(path.join(ROOT, "keeper", "evidence.json")),
    maxDecisions: Number(process.env.MAX_DECISIONS || 10),
    send: (request) => send(pub, wallet, request),
    court: {
      ruling: (id, round) => court.ruling(id, round),
      decide: (id) => court.write("decide", id, guardian.address),
      resend: (id) => court.write("resend", id, guardian.address),
    },
    ...extra,
  });
}
