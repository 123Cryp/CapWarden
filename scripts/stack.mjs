// Everything that is the same on a local chain and on the testnet: markets, the demo mandate and vault creation.
import { encodeAbiParameters, keccak256, parseAbi, parseEther, parseEventLogs, zeroAddress, zeroHash } from "viem";
import { create, send } from "./net.mjs";

export const DAY = 86_400n;
export const LLTV_SAFE = parseEther("0.86");
export const LLTV_HIGH = parseEther("0.945");
export const MAX_CAP = parseEther("1000000");
export const CAP = parseEther("1000");
export const STATES = ["None", "Open", "Vetoed", "Cleared", "Unclear", "Stale"];
export const OUTCOMES = { VETO_HARD: 1, VETO_SOFT: 2, CLEARED: 3, UNCLEAR: 4 };
export const BREACHES = {
  1: "LLTV above the limit", 2: "oracle not on the list", 4: "IRM not on the list",
  8: "cap above the limit", 16: "collateral is banned", 32: "collateral not on the list",
};
export const breachText = (mask) => Object.entries(BREACHES).filter(([bit]) => BigInt(mask) & BigInt(bit)).map(([, t]) => t);

// Mainnet addresses, as shown on the issuers' own pages.
export const ISSUER = {
  wstETH: "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0",
  USDe: "0x4c9EDD5852cd905f086C759E8383e09bff1E68B3",
};
export const COLLATERAL_CLASS =
  "Only liquid staking tokens: tokens that represent staked ether and can be redeemed for ether through the issuer's " +
  "own protocol. Wrapped forms of such a token count. Stablecoins, synthetic dollars, bitcoin tokens and governance " +
  "tokens are outside the class.";

export const MARKET_ABI = [{ type: "tuple", components: [
  { name: "loanToken", type: "address" }, { name: "collateralToken", type: "address" }, { name: "oracle", type: "address" },
  { name: "irm", type: "address" }, { name: "lltv", type: "uint256" },
] }];
export const marketId = (p) => keccak256(encodeAbiParameters(MARKET_ABI, [p]));
export const VAULT_EVENTS = parseAbi([
  "event SubmitCap(address indexed caller, bytes32 indexed id, uint256 cap)",
  "event SetCap(address indexed caller, bytes32 indexed id, uint256 cap)",
  "event RevokePendingCap(address indexed caller, bytes32 indexed id)",
]);

export function demoMandate({ oracle, irm, wsteth, usde }, change = {}) {
  return {
    publishedAt: 0n, maxLltv: LLTV_SAFE, maxCap: MAX_CAP, oracles: [oracle], irms: [irm],
    allowedCollateral: [], bannedCollateral: [], collateralClass: COLLATERAL_CLASS,
    hosts: ["docs.lido.fi", "docs.ethena.fi"],
    standIns: [{ token: wsteth, issuerAddress: ISSUER.wstETH }, { token: usde, issuerAddress: ISSUER.USDe }],
    ...change,
  };
}

/** The steps that build the protocol and the demo tokens. `step` may skip what an earlier run already did. */
export async function deployProtocol(pub, wallet, built, step) {
  const owner = wallet.account.address;
  const at = {};
  const make = async (name, artifact, args) => { at[name] = (await step(name, () => create(pub, wallet, artifact, args))).address; };
  await make("morpho", built.morpho, [owner]);
  await make("irm", built.irm, [at.morpho]);
  await make("factory", built.factory, [at.morpho]);
  await make("weth", built.token, ["Test ether", "tETH"]);
  await make("wsteth", built.token, ["Test copy of Lido wstETH", "wstETH"]);
  await make("usde", built.token, ["Test copy of Ethena USDe", "USDe"]);
  await make("fake", built.token, ["Wrapped liquid staked Ether 2.0", "wstETH"]);
  await make("oracle", built.oracle, [10n ** 36n]);
  const morpho = { address: at.morpho, abi: built.morpho.abi };
  const run = (name, functionName, args) => step(name, async () => {
    const { hash } = await send(pub, wallet, { ...morpho, functionName, args });
    return { tx: hash };
  });
  await run("enableIrm", "enableIrm", [at.irm]);
  await run("enableSafeLltv", "enableLltv", [LLTV_SAFE]);
  await run("enableHighLltv", "enableLltv", [LLTV_HIGH]);
  const markets = marketsOf(at);
  for (const [name, params] of Object.entries(markets)) await run(`market:${name}`, "createMarket", [params]);
  return { at, markets };
}

export function marketsOf(at) {
  const m = (collateralToken, lltv) => ({ loanToken: at.weth, collateralToken, oracle: at.oracle, irm: at.irm, lltv });
  return { safe: m(at.wsteth, LLTV_SAFE), highLltv: m(at.wsteth, LLTV_HIGH), wrongClass: m(at.usde, LLTV_SAFE), imitation: m(at.fake, LLTV_SAFE), stale: m(at.usde, LLTV_HIGH) };
}

export async function createVault(pub, wallet, built, factory, asset, { timelock = DAY, name = "CapWarden demo vault", symbol = "cwDEMO", salt = zeroHash } = {}) {
  const { hash, receipt } = await send(pub, wallet, {
    address: factory, abi: [...built.factory.abi, ...built.vault.abi.filter((f) => f.type === "error")], functionName: "createMetaMorpho",
    args: [wallet.account.address, timelock, asset, name, symbol, salt],
  });
  const [event] = parseEventLogs({ abi: built.factory.abi, logs: receipt.logs, eventName: "CreateMetaMorpho" });
  return { address: event.args.metaMorpho, tx: hash, block: receipt.blockNumber.toString() };
}

export { zeroAddress };
