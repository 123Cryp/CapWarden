import path from "node:path";
import { ROOT } from "./compile.mjs";
import { NETWORK, loadJson, log, saveJson, sleep } from "./net.mjs";
import { connect, keeperFor } from "./setup.mjs";

const file = path.join(ROOT, "build", `keeper-${NETWORK}.json`);
const state = loadJson(file, {});
const keeper = keeperFor(await connect(), state);
const until = Date.now() + Number(process.env.KEEPER_MINUTES || 0) * 60_000;

for (;;) {
  const report = await keeper.tick();
  saveJson(file, state);
  if (!report.length) log("nothing to do");
  // Stop when only waiting is left. The next scheduled run checks again, and all progress is on chain.
  const waiting = report.every((r) => ["awaiting-finality", "error", "left-alone"].includes(r.step));
  if (waiting || Date.now() >= until) break;
  await sleep(3_000);
}
