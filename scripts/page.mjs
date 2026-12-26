// Puts the small viem bundle and the contracts' own ABIs into index.html. Only needed after one of them changed.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ROOT, compile } from "./compile.mjs";

const require = createRequire(import.meta.url);
const esbuild = require(process.env.ESBUILD || "esbuild");
const built = compile();
const file = path.join(ROOT, "index.html");
const { outputFiles: [lib] } = await esbuild.build({
  entryPoints: [path.join(ROOT, "web", "lib.mjs")], bundle: true, minify: true, format: "iife", globalName: "CW", platform: "browser",
  target: "es2020", write: false, legalComments: "none",
});
const pick = (abi, names) => abi.filter((f) => f.type === "error" || names.includes(f.name));
const abis = {
  guardian: pick(built.guardian.abi, ["court", "publishMandate", "previewCap", "openCase", "closeCase", "getCase", "listCases", "listVaults", "mandateCount", "getMandate", "seat", "accounting", "versionFor", "hardBreach", "pendingRulings"]),
  vault: pick(built.vault.abi, ["MORPHO", "owner", "curator", "guardian", "timelock", "pendingCap", "config", "name", "symbol", "asset", "totalAssets", "balanceOf", "allowance", "approve", "convertToAssets", "convertToShares", "redeem", "maxRedeem", "SubmitCap"]),
  morpho: pick(built.morpho.abi, ["idToMarketParams"]),
  token: pick(built.token.abi, ["symbol", "decimals", "balanceOf", "allowance", "approve", "mint"]),
  entry: pick(built.entry.abi, ["isWarded", "deposit", "setExitOrder", "cancelExitOrder", "exitFor", "exitOrders"]),
};
const put = (html, mark, body) => html.replace(new RegExp(`(<!-- ${mark} -->)[\\s\\S]*?(<!-- /${mark} -->)`), (_, a, b) => `${a}\n${body}\n${b}`);
let html = fs.readFileSync(file, "utf8");
html = put(html, "lib", `<script>${lib.text.trim().replaceAll("</script", "<\\/script")}</script>`);
html = put(html, "abi", `<script>const ABI=${JSON.stringify(abis)};</script>`);
fs.writeFileSync(file, html);
console.log("index.html", (html.length / 1024).toFixed(0), "KB");
