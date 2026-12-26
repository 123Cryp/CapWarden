// The page talks to the GenLayer node with its own small encoder. It must agree with the official SDK.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { abi } from "genlayer-js";
import { bytesToHex, hexToBytes, toRlp } from "viem";
import { compile } from "../scripts/compile.mjs";

const html = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "index.html"), "utf8");
const cut = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));

test("court reads are encoded and decoded like the SDK does it", () => {
  const { glEncode, glText, glCall } = new Function("CW", `${cut("function glEncode", "async function courtRead")} return { glEncode, glText, glCall }`)({ hexToBytes });
  for (const [method, args] of [["list_rulings", [0, 50]], ["get_ruling", [`0x${"ab".repeat(32)}`, 300]], ["get_config", ["\u00e9"]], ["get_config", []]]) {
    const mine = new Uint8Array(glEncode(glCall(method, args)));
    const theirs = abi.calldata.encode(abi.calldata.makeCalldataObject(method, args, undefined));
    assert.deepEqual([...mine], [...theirs]);
    assert.equal(toRlp([bytesToHex(mine), "0x00"]), abi.transactions.serialize([theirs, false]));
  }
  const text = JSON.stringify({ quote: "\u201cx\u201d".repeat(400) });
  assert.equal(glText(bytesToHex(abi.calldata.encode(text))), text);
});

test("the ABIs in the page are the ones of the compiled contracts", () => {
  const page = JSON.parse(cut("const ABI=", ";</script>\n<!-- /abi -->").slice("const ABI=".length));
  const built = compile();
  for (const [name, items] of Object.entries(page)) {
    const all = new Set(built[name].abi.map((x) => JSON.stringify(x)));
    for (const item of items) assert.ok(all.has(JSON.stringify(item)), `${name}.${item.name} is out of date, run npm run page`);
  }
});

test("no em dashes and no placeholder data in the page", () => {
  const own = html.replace(/<!-- lib -->[\s\S]*<!-- \/abi -->/, "");
  assert.ok(!/\u2014|lorem|TODO/i.test(own));
});
