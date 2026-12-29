import { VAULT_EVENTS, breachText } from "../scripts/stack.mjs";
import { caseHex, same } from "../scripts/net.mjs";

const OPEN = 1;
const VETOED = 2;
const UNCLEAR = 4;
const STALE = 5;
const VETO_SOFT = 2;
const PAGE = 50n;

/** Seconds until the next look within one run, or 0 to end the run. GitHub can start the next one many hours late. */
export function pause(report) {
  if (report.some((r) => ["awaiting-finality", "second-look-later", "error"].includes(r.step))) return 300;
  return report.some((r) => r.step !== "left-alone") ? 3 : 0;
}

/**
 * Finds pending caps and carries each case to its end: open, decide, wait for finality, resend if the message got lost.
 * Progress is read from chain, so a restart resumes and any number of keepers can run at once. Only the count and the
 * time of its own second looks are kept in `state`. Losing it costs a few more rulings and nothing else.
 */
export class CapWardenKeeper {
  constructor({ pub, guardian, vaultAbi, court, send, evidence, fromBlock, state = {}, resendAfter = 5400, maxDecisions = 10, maxForeign = 3, maxCloses = 5, maxCases = 200, maxRetries = 2, retryAfter = 3600, maxFailures = 3, skip = [], now, log = () => {} }) {
    Object.assign(this, { pub, guardian, vaultAbi, court, send, evidence, fromBlock, state, resendAfter, maxDecisions, maxForeign, maxCloses, maxCases, maxRetries, retryAfter, maxFailures, skip, log });
    this.now = now ?? (() => Math.floor(Date.now() / 1000));
    this.state.rulings ??= {};
    this.state.markets ??= {};
    this.state.scanned ??= {};
    this.state.retries ??= {};
    this.state.decided ??= {};
    this.own = new Map();
    this.failures = new Map();
  }

  read(functionName, args = [], contract = this.guardian) {
    return this.pub.readContract({ ...contract, functionName, args });
  }

  async pages(functionName, max = Infinity) {
    const out = [];
    for (let offset = 0n; out.length < max; offset += PAGE) {
      const [total, items] = await this.read(functionName, [offset, PAGE]);
      out.push(...items);
      if (offset + PAGE >= total) break;
    }
    return out;
  }

  /** Market ids that ever had a cap submitted in this vault. The scan continues where the last one stopped. */
  async marketsOf(vault) {
    const known = new Set(this.state.markets[vault] ?? []);
    const latest = await this.pub.getBlockNumber();
    let from = BigInt(this.state.scanned[vault] ?? this.fromBlock);
    let span = 9_999n;
    while (from <= latest) {
      const to = from + span > latest ? latest : from + span;
      try {
        const logs = await this.pub.getContractEvents({ address: vault, abi: VAULT_EVENTS, eventName: "SubmitCap", fromBlock: from, toBlock: to, strict: true });
        logs.forEach((l) => known.add(l.args.id));
        from = to + 1n;
      } catch (e) {
        if (span < 100n) throw e;
        span /= 4n;
      }
    }
    this.state.markets[vault] = [...known];
    // A few blocks are read twice, in case the node had not indexed the newest ones yet.
    this.state.scanned[vault] = (latest > 20n ? latest - 20n : 0n).toString();
    return known;
  }

  /** Evidence for a collateral. An unknown token is checked against every listed issuer, which ends in a warning. */
  async evidenceFor(vault, version, marketId) {
    const mandate = await this.read("getMandate", [vault, version]);
    const morpho = await this.read("MORPHO", [], { address: vault, abi: this.vaultAbi });
    const market = await this.pub.readContract({
      address: morpho, functionName: "idToMarketParams", args: [marketId],
      abi: [{ type: "function", name: "idToMarketParams", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: ["loanToken", "collateralToken", "oracle", "irm"].map((name) => ({ name, type: "address" })).concat({ name: "lltv", type: "uint256" }) }],
    });
    const standIn = mandate.standIns.find((s) => same(s.token, market[1]));
    const token = (standIn?.issuerAddress ?? market[1]).toLowerCase();
    const listed = (pair) => mandate.hosts.includes(new URL(pair[0]).host) && new URL(pair[0]).host === new URL(pair[1]).host;
    const known = (this.evidence.tokens[token] ?? []).filter(listed);
    return { confirmed: known.length > 0, pairs: known.length ? known : mandate.hosts.map((h) => this.evidence.hosts[h]).filter(Boolean).filter(listed) };
  }

  async tick() {
    const report = [];
    const attempt = async (what, fn) => {
      try {
        const step = await fn();
        if (step) report.push({ what, step });
      } catch (e) {
        report.push({ what, step: "error", error: String(e.shortMessage ?? e.message).slice(0, 300) });
      }
      const last = report.at(-1);
      if (last?.what === what) this.log(last.step, what, last.error ?? "");
    };
    this.own = new Map();
    for (const vault of await this.pages("listVaults")) await attempt(`vault ${vault}`, () => this.openFor(vault, attempt));

    const cases = [];
    const ids = new Set([...this.own.keys(), ...(await this.pages("listCases", this.maxCases))]);
    for (const id of ids) {
      const [c, , , live] = await this.read("getCase", [id]);
      if (c.state !== OPEN || this.skip.includes(c.marketId)) continue;
      // The last outcome stays on a case until the next ruling, so a soft veto here means a cap that came back.
      const first = this.own.has(id) && (c.round === 1 || c.breach !== 0 || c.outcome === VETO_SOFT);
      const retry = !first && this.own.get(id) === true && this.retriesLeft(id);
      cases.push({ id, live, own: first || retry, retry, ...c });
    }
    // Anyone can open cases with useless pages. Those wait behind the evidence this keeper knows, and only a few of
    // them are paid for in one run, so a flood cannot starve a real case. Further rounds of its
    // own cases count as others' cases too, because anyone can ask for them. The exception is a second look that the
    // keeper wants itself: it does not matter who opened that round. The most urgent cap is first in each group.
    cases.sort((a, b) => Number(b.own) - Number(a.own) || Number(a.validAt - b.validAt));
    let budget = this.maxDecisions;
    for (const c of cases) {
      await attempt(`case ${caseHex(c.id)}`, () => this.advance(c, () => (c.own || this.maxForeign-- > 0) && budget-- > 0));
    }
    return report;
  }

  async openFor(vault, attempt) {
    const v = { address: vault, abi: this.vaultAbi };
    if (!same(await this.read("guardian", [], v), this.guardian.address)) return null;
    for (const marketId of await this.marketsOf(vault)) {
      if (this.skip.includes(marketId)) continue;
      const [cap, validAt] = await this.read("pendingCap", [marketId], v);
      if (validAt === 0n) continue;
      await attempt(`cap ${marketId}`, async () => {
        const version = await this.read("versionFor", [vault, validAt]);
        const [breach, idle] = await this.read("hardBreach", [vault, version, marketId, cap]);
        const mandate = await this.read("getMandate", [vault, version]);
        const { confirmed, pairs } = breach || idle || !mandate.collateralClass ? { confirmed: false, pairs: [["", ""]] } : await this.evidenceFor(vault, version, marketId);
        if (!pairs.length) throw new Error("No evidence pages are known for the hosts of this mandate");
        let opened = 0;
        let later = false;
        for (const [identityUrl, classUrl] of pairs) {
          const id = await this.read("caseIdOf", [vault, marketId, cap, validAt, identityUrl, classUrl]);
          this.own.set(id, confirmed);
          const state = Number(await this.read("caseState", [id]));
          // A maintenance or bot-check page reads as "not proven". For a token whose issuer pages are known, that is
          // worth a few more rounds before a cap goes through with a warning only.
          const wanted = state === UNCLEAR && confirmed && this.retriesLeft(id);
          const again = state === VETOED || (wanted && await this.mayRetry(id));
          later ||= wanted && !again;
          // A case that anyone closed while its cap is still pending was never ruled, so it is opened again.
          // A vetoed case whose cap is pending means that the very same cap was submitted again.
          if (![0, STALE].includes(state) && !again) continue;
          await this.send({ ...this.guardian, functionName: "openCase", args: [vault, marketId, identityUrl, classUrl] });
          opened++;
        }
        return opened ? `opened${breach ? ` (${breachText(breach).join(", ")})` : ""}` : later ? "second-look-later" : null;
      });
    }
    return null;
  }

  retriesLeft(id) {
    return (this.state.retries[id] ?? 0) < this.maxRetries;
  }

  /** Counted from this keeper's own last look, so nobody can shorten the wait or start it again from outside. */
  due(id, since) {
    return this.now() - (this.state.decided[id] ?? Number(since)) >= this.retryAfter;
  }

  async mayRetry(id) {
    if (!this.retriesLeft(id)) return false;
    const [c] = await this.read("getCase", [id]);
    return this.due(id, c.ruledAt);
  }

  async advance(c, mayDecide) {
    if (!c.live) {
      // Tidying up helps nobody but the statistics, so it must not become a bill that a stranger can run up.
      if (this.maxCloses-- <= 0) return "left-alone";
      await this.send({ ...this.guardian, functionName: "closeCase", args: [c.id] });
      return "closed";
    }
    const id = caseHex(c.id);
    const key = `${id}:${c.round}`;
    if (await this.court.ruling(id, c.round)) {
      this.state.rulings[key] ??= this.now();
      if (this.now() - this.state.rulings[key] < this.resendAfter) return "awaiting-finality";
      await this.court.resend(id);
      this.state.rulings[key] = this.now();
      return "resent";
    }
    if (c.retry && !this.due(c.id, c.openedAt)) return "second-look-later";
    // A ruling that keeps failing costs a fee each time, so after a few tries it is left to the next run.
    const failed = this.failures.get(key) ?? 0;
    if (failed >= this.maxFailures) return "left-alone";
    if (!mayDecide()) return c.own ? "queued" : "left-alone";
    this.failures.set(key, failed + 1);
    await this.court.decide(id);
    this.failures.delete(key);
    this.state.decided[c.id] = this.state.rulings[key] = this.now();
    if (c.retry) this.state.retries[c.id] = (this.state.retries[c.id] ?? 0) + 1;
    return "decided";
  }
}
