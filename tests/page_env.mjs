// Runs the page's own script against a local chain, without a browser. Only what draws on the screen is replaced.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "index.html");

export function openPage({ rpc = "http://127.0.0.1:1", query = "", deployment = {} } = {}) {
  const html = fs.readFileSync(FILE, "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const element = () => new Proxy(() => {}, {
    get: (t, k) => (k in t ? t[k] : k === "dataset" || k === "style" ? {} : k === Symbol.toPrimitive ? () => "" : ["open", "value"].includes(k) ? "" : () => element()),
    set: () => true,
  });
  const fields = {};
  const root = { dataset: {} };
  const document = { documentElement: root, hidden: true, activeElement: null, querySelector: (q) => (q.slice(1) in fields ? { value: fields[q.slice(1)] } : element()), querySelectorAll: () => [], createElement: element, addEventListener() {} };
  const memory = new Map();
  const localStorage = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: (k) => memory.delete(k) };
  const fetchHere = async (url, init) => (url === "deployment.json" ? { ok: true, json: async () => structuredClone(deployment) } : fetch(url, init));
  const tail = `;const calls=[];transact=async(...a)=>{calls.push(a);return true};confirmBox=(n,t,then)=>then();toast=(t)=>calls.push(["toast",t]);
    return {calls,C,ACT,VIEWS,banner,capCard,publish,loadConfig,load,get S(){return S},set S(v){S=v},get me(){return me},set me(v){me=v}};`;
  const run = new Function("document", "window", "location", "localStorage", "matchMedia", "innerWidth", "setInterval", "fetch", scripts.join("\n").replace('"use strict";', "").replace("const confirmBox=", "let confirmBox=") + tail);
  const page = run(document, {}, { search: `?rpc=${rpc}${query}`, hostname: "127.0.0.1" }, localStorage, () => ({ matches: false }), 390, () => 0, fetchHere);
  page.fields = fields;
  return page;
}
