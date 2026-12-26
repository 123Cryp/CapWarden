// Needs no key and spends nothing. Checks every network assumption that can be checked before a deployment.
import fs from "node:fs";
import path from "node:path";
import { abi as gl } from "genlayer-js";
import { encodeDeployData, encodeFunctionData, formatEther, formatGwei, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ROOT, compile } from "./compile.mjs";
import { Court } from "./court.mjs";
import { CHAIN_RPC, NETWORK, NODE_RPC, assertChain, json, loadJson, publicClient } from "./net.mjs";
import { checkVendor } from "./vendor.mjs";

const pub = publicClient();
const key = generatePrivateKey();
const account = privateKeyToAccount(key).address;
const lines = [];
let failed = 0;
const say = (text) => { console.log(text); lines.push(text); };
const check = async (name, run) => {
  try {
    say(`PASS ${name}: ${(await run()) ?? "ok"}`);
  } catch (e) {
    failed++;
    say(`FAIL ${name}: ${String(e.shortMessage ?? e.message).slice(0, 600)}`);
  }
};

say(`${NETWORK} ${CHAIN_RPC} ${NODE_RPC[NETWORK]}`);
await check("chain identity", () => assertChain(pub));
await check("gas price", async () => `${formatGwei(await pub.getGasPrice())} gwei`);
await check("event logs", async () => {
  const latest = await pub.getBlockNumber();
  await pub.getLogs({ fromBlock: latest > 9_999n ? latest - 9_999n : 0n, toBlock: latest, address: account });
  return `latest block ${latest}`;
});

await check("third-party sources are unmodified", () => {
  const { count, problems } = checkVendor();
  if (problems.length) throw new Error(problems.join("; "));
  return `${count} files`;
});
let built;
await check("contracts compile", () => {
  built = compile();
  return Object.entries(built).map(([n, a]) => `${n} ${a.runtimeBytes}`).join(", ");
});
if (!built) process.exit(1);

// Each of these runs the real creation code on the chain in a simulated call. Nothing is sent.
const runs = (name, artifact, args) =>
  check(`${name} can be created on this chain`, async () => {
    const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, ...(args ? { args } : {}) });
    const [out, gas] = await Promise.all([pub.call({ account, data }), pub.estimateGas({ account, data }).catch(() => null)]);
    const size = ((out.data?.length ?? 2) - 2) / 2;
    if (size !== artifact.runtimeBytes) throw new Error(`${size} bytes instead of ${artifact.runtimeBytes}`);
    return `${size} bytes, ${gas ?? "no estimate for the"} gas`;
  });
await runs("Morpho Blue", built.morpho, [account]);
await runs("AdaptiveCurveIrm", built.irm, [account]);
await runs("the Morpho Vault V1.1 factory", built.factory, [account]);
await check("a Morpho Vault V1.1 can be created on this chain", async () => {
  const token = encodeDeployData({ abi: built.token.abi, bytecode: built.token.bytecode, args: ["Probe", "PRB"] });
  const data = encodeDeployData({ abi: built.probe.abi, bytecode: built.probe.bytecode, args: [token, built.vault.bytecode, account] });
  const out = await pub.call({ account, data });
  const size = ((out.data?.length ?? 2) - 2) / 2;
  if (size !== built.vault.runtimeBytes) throw new Error(`${size} bytes instead of ${built.vault.runtimeBytes}`);
  return `${size} bytes`;
});

const node = async (method, params) => {
  const res = await fetch(NODE_RPC[NETWORK], {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return res.json();
};
await check("GenLayer node answers", async () => json(await node("eth_chainId", [])).replace(/\s+/g, " "));
const court = new Court({ key, pub });
await check("fee estimate for the court deployment", async () => `${formatEther((await court.fees()).feeValue)} GEN`);
await check("fee estimate for a ruling with its external message", async () => {
  const f = await court.fees("0x000000000000000000000000000000000000dEaD");
  return `${formatEther(f.feeValue)} GEN, allocations ${f.messageAllocations?.length ?? "none returned"}`;
});
const code = fs.readFileSync(path.join(ROOT, "contracts", "capwarden_court.py"), "utf8");
await check("court loads in the live GenVM", async () => {
  const { result, error } = await node("gen_getContractSchema", [{ code: Buffer.from(code).toString("base64") }]);
  if (!result) throw new Error(error?.message);
  return Object.keys(result.methods).join(", ");
});

// Simulated deployments run the court's own interface code in the live GenVM. Nothing is sent.
const MAILBOX = "0x6Ee210B4c78D03cE422da56ccfA7f89e7bCfDc38";
const simulate = (body) => {
  const source = `${code.slice(0, code.indexOf("class CapWardenCourt"))}${body}`;
  const args = gl.calldata.encode(gl.calldata.makeCalldataObject(undefined, [], undefined));
  const data = gl.transactions.serialize([source, args, false]);
  return node("gen_call", [{ type: "deploy", from: account, to: zeroAddress, data, value: "0x0", transaction_hash_variant: "latest-nonfinal" }]);
};
await check("GenVM can read a number from an EVM contract", async () => {
  const { error } = await simulate(`
@gl.evm.contract_interface
class Probe:
    class View:
        def localDomain(self, /) -> u256: ...

    class Write:
        pass


class C(gl.contract.Contract):
    a: str

    def __init__(self):
        raise gl.vm.UserError("domain=" + str(Probe(Address("${MAILBOX}")).view().localDomain()))
`);
  if (!Buffer.from(error?.data ?? "", "hex").toString("latin1").includes("domain=4221")) throw new Error(error?.message ?? "no answer");
});
await check("the ruling message is encoded as the guardian expects", async () => {
  const { result, error } = await simulate(`
class C(gl.contract.Contract):
    a: str

    def __init__(self):
        Guardian(Address("${MAILBOX}")).emit().rule(2**255, 3, 1, 9)
`);
  if (!result) throw new Error(error?.message);
  const expected = encodeFunctionData({ abi: built.guardian.abi, functionName: "rule", args: [2n ** 255n, 3n, 1n, 9n] });
  if (result.messages?.[0]?.data?.toLowerCase() !== expected.toLowerCase()) throw new Error(json(result.messages));
});

// The evidence pages, fetched the plain way. GenLayer validators use a browser, so this is a hint and not a proof.
const evidence = loadJson(path.join(ROOT, "keeper", "evidence.json"));
for (const [address, pairs] of Object.entries(evidence.tokens)) {
  for (const [identityUrl] of pairs) {
    try {
      const body = (await (await fetch(identityUrl)).text()).toLowerCase();
      say(`${body.includes(address) ? "INFO found" : "INFO did not find"} ${address} on ${identityUrl}`);
    } catch (e) {
      say(`INFO could not fetch ${identityUrl}: ${e.message}`);
    }
  }
}
say(failed ? `${failed} checks failed` : "all checks passed");
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${lines.join("\n")}\n\`\`\`\n`);
process.exit(failed ? 1 : 0);
