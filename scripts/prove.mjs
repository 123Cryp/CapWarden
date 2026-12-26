import path from "node:path";
import { ROOT } from "./compile.mjs";
import { NETWORK, loadJson, log, saveJson, secondKey, send, sleep, walletOf } from "./net.mjs";
import { runProof } from "./proof.mjs";
import { connect, keeperFor } from "./setup.mjs";

export const FILE = path.join(ROOT, "results", "proof.json");
const ctx = await connect();
const proof = loadJson(FILE, { network: NETWORK, guardian: ctx.guardian.address, court: ctx.d.court.address, vault: ctx.vault.address });
if (proof.guardian !== ctx.guardian.address) throw new Error("results/proof.json belongs to another deployment. Delete it to start a new proof.");
const deadline = Date.now() + Number(process.env.PROVE_MINUTES || 300) * 60_000;

const open = await runProof({
  ...ctx,
  proof,
  log,
  sleep,
  owner: ctx.wallet,
  curator: walletOf(secondKey()),
  send: (who, request) => send(ctx.pub, who, request),
  court: {
    ruling: (id, round) => ctx.court.ruling(id, round),
    decide: (id) => ctx.court.write("decide", id, ctx.guardian.address),
  },
  makeKeeper: (state, extra) => keeperFor(ctx, state, extra),
  save: () => saveJson(FILE, proof),
  // With a moment given, says whether waiting for it would go past this run's limit.
  outOfTime: (moment) => (moment ? moment * 1000 > deadline : Date.now() > deadline),
});
if (open) log(open);
if (open.startsWith("Some")) process.exit(1);
