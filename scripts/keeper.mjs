import path from "node:path";
import { ROOT } from "./compile.mjs";
import { NETWORK, loadJson, log, saveJson, sleep } from "./net.mjs";
import { pause } from "../keeper/index.mjs";
import { connect, keeperFor } from "./setup.mjs";

const file = path.join(ROOT, "build", `keeper-${NETWORK}.json`);
const state = loadJson(file, {});
const keeper = keeperFor(await connect(), state);
const until = Date.now() + Number(process.env.KEEPER_MINUTES || 0) * 60_000;

for (;;) {
  const report = await keeper.tick();
  saveJson(file, state);
  if (!report.length) log("nothing to do");
  // The run ends when nothing is left to wait for. All progress is on chain, so the next run continues from there.
  const seconds = pause(report);
  if (!seconds || Date.now() + seconds * 1000 >= until) break;
  await sleep(seconds * 1000);
}
