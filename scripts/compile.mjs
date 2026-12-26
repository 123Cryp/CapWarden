// Compiles the unmodified Morpho sources with Morpho's own optimizer settings, and CapWarden's contracts.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, "build", "contracts.json");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

// Optimizer runs, viaIR and EVM version come from the foundry.toml of each upstream repository. The vault factory
// needs "cancun": built for an older EVM it passes the 24,576 byte code size limit.
const UNITS = [
  { solc: "0.8.19", evm: "paris", runs: 999999, viaIR: true, base: "vendor/metamorpho-v1.1", entries: { morpho: ["lib/morpho-blue/src/Morpho.sol", "Morpho"] } },
  { solc: "0.8.19", evm: "paris", runs: 999999, viaIR: true, base: "vendor/morpho-blue-irm", entries: { irm: ["src/AdaptiveCurveIrm.sol", "AdaptiveCurveIrm"] } },
  {
    solc: "0.8.26", evm: "cancun", runs: 200, viaIR: true, base: "vendor/metamorpho-v1.1",
    entries: { factory: ["src/MetaMorphoV1_1Factory.sol", "MetaMorphoV1_1Factory"], vault: ["src/MetaMorphoV1_1.sol", "MetaMorphoV1_1"] },
  },
  {
    solc: "0.8.26", evm: "cancun", runs: 200, viaIR: true, base: "contracts",
    entries: {
      guardian: ["CapWardenGuardian.sol", "CapWardenGuardian"],
      entry: ["WardedEntry.sol", "WardedEntry"],
      token: ["test/TestToken.sol", "TestToken"],
      oracle: ["test/TestOracle.sol", "TestOracle"],
      probe: ["test/VaultProbe.sol", "VaultProbe"],
    },
  },
];

function sourcesOf(base, starts, overrides) {
  const sources = {};
  const walk = (file) => {
    if (sources[file]) return;
    const content = overrides[`${base}/${file}`] ?? read(`${base}/${file}`);
    sources[file] = { content };
    for (const m of content.matchAll(/(?:import|from)\s+"([^"]+)"/g)) walk(path.posix.join(path.posix.dirname(file), m[1]));
  };
  starts.forEach(walk);
  return sources;
}

function solc(version, input) {
  // SOLC_DIR may point at native compilers of the same version and commit. They return the same bytecode.
  if (process.env.SOLC_DIR) {
    const file = fs.readdirSync(process.env.SOLC_DIR).find((f) => f.includes(`v${version}+`));
    return execFileSync(path.join(process.env.SOLC_DIR, file), ["--standard-json"], { input, maxBuffer: 1 << 28 }).toString();
  }
  return require(`solc-${version}`).compile(input);
}

/** `overrides` maps a contract path to changed source. Only the mutation test uses it. */
export function compileUnit(unit, overrides = {}) {
  const input = {
    language: "Solidity",
    sources: sourcesOf(unit.base, Object.values(unit.entries).map(([f]) => f), overrides),
    settings: {
      optimizer: { enabled: true, runs: unit.runs },
      viaIR: unit.viaIR,
      evmVersion: unit.evm,
      metadata: { bytecodeHash: "none" },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
    },
  };
  const out = JSON.parse(solc(unit.solc, JSON.stringify(input)));
  const errors = (out.errors ?? []).filter((e) => e.severity === "error");
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join("\n"));
  return Object.fromEntries(Object.entries(unit.entries).map(([name, [file, contract]]) => {
    const c = out.contracts[file][contract];
    return [name, {
      abi: c.abi,
      bytecode: `0x${c.evm.bytecode.object}`,
      runtimeBytes: c.evm.deployedBytecode.object.length / 2,
    }];
  }));
}

/** Every vendored file that goes into the build, relative to vendor/. */
export const sourcePaths = () => UNITS.filter((u) => u.base.startsWith("vendor/")).flatMap((u) =>
  Object.keys(sourcesOf(u.base, Object.values(u.entries).map(([f]) => f), {})).map((f) => path.posix.join(u.base.slice(7), f)));

export const OWN_UNIT = UNITS.at(-1);

function newest(dir) {
  return Math.max(...fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map((f) => fs.statSync(path.join(ROOT, dir, f)).mtimeMs));
}

export function compile() {
  const changed = Math.max(newest("contracts"), newest("vendor"), fs.statSync(fileURLToPath(import.meta.url)).mtimeMs);
  if (fs.existsSync(CACHE) && fs.statSync(CACHE).mtimeMs > changed) return JSON.parse(fs.readFileSync(CACHE, "utf8"));
  const built = Object.assign({}, ...UNITS.map((u) => compileUnit(u)));
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(built));
  return built;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, a] of Object.entries(compile())) {
    console.log(name.padEnd(10), String(a.runtimeBytes).padStart(6), "bytes of runtime code");
    if (a.runtimeBytes > 24576) throw new Error(`${name} is over the 24,576 byte limit`);
  }
}
