// Breaks the contracts on purpose, one line at a time. Every break must make at least one test fail.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { OWN_UNIT, ROOT, compileUnit } from "../scripts/compile.mjs";

const G = "CapWardenGuardian.sol";
const E = "WardedEntry.sol";
const C = "capwarden_court.py";
const MUTANTS = [
  ["anyone can rule", G, "if (msg.sender != court) revert NotCourt();", ""],
  ["the court can be replaced", G, "if (court != address(0)) revert CourtAlreadySet();", ""],
  ["a ruling skips the re-read of the vault", G, "        if (!_isLive(c)) {\n            emit RulingIgnored", "        if (false) {\n            emit RulingIgnored"],
  ["cap value is not compared", G, "validAt == c.validAt && cap == c.cap", "validAt == c.validAt"],
  ["submission time is not compared", G, "validAt == c.validAt && cap == c.cap", "cap == c.cap"],
  ["the seat is not checked again", G, "if (IMorphoVault(c.vault).guardian() != address(this)) return false;", ""],
  ["an old round counts", G, "!awaiting || round != c.round ||", "!awaiting ||"],
  ["a veto revokes nothing", G, "            IMorphoVault(c.vault).revokePendingCap(c.marketId);\n", ""],
  ["an unclear ruling vetoes", G, "} else if (outcome == UNCLEAR) {", "} else if (outcome == 77) {"],
  ["reopening cancels a ruling in flight", G, "if (c.state != State.Stale) c.round += 1;", "c.round += 1;"],
  ["a closed case refuses its ruling", G, "|| (c.state == State.Stale && c.ruledAt == 0)", ""],
  ["a new mandate binds at once", G, "while (version > 0 && validAt <= list[version].publishedAt + MANDATE_NOTICE) --version;", ""],
  ["anyone publishes a mandate", G, "if (msg.sender != IMorphoVault(vault).owner()) revert NotVaultOwner();", ""],
  ["LLTV is not checked", G, "if (p.lltv > m.maxLltv) breach |= BREACH_LLTV;", ""],
  ["banned collateral is not checked", G, "if (_has(m.bannedCollateral, p.collateralToken)) breach |= BREACH_BANNED;", ""],
  ["idle markets are vetoed", G, "if (p.collateralToken == address(0)) return (0, true);", ""],
  ["links may leave the listed host", G, "if (_startsWith(a, prefix) && _startsWith(b, prefix)) return true;", "return true;"],
  ["two issuers can be mixed", G, "if (_startsWith(a, prefix) && _startsWith(b, prefix)) return true;", "if (_startsWith(a, prefix)) return true;"],
  ["user info passes in links", G, `(ch == ":" && i == 5);`, `(ch == ":" && i == 5) || ch == "?" || ch == "%";`],
  ["open cases close at once", G, "if (_isLive(c) && block.timestamp <= c.openedAt + CASE_TIMEOUT) revert StillOpen();", ""],
  ["pages are not bounded", G, "if (size > MAX_PAGE) size = MAX_PAGE;", ""],
  ["counting drifts", G, "if (c.state != State.None) stateCount[c.state] -= 1;", ""],
  ["a hard veto without a breach passes", G, "|| (outcome == VETO_HARD) != (c.breach != 0) || breach != c.breach", ""],
  ["exit while still warded", E, "if (isWarded(vault, order.minTimelock, order.mandates)) revert StillWarded();", ""],
  ["a hexadecimal address is a host", G, `&& h[labelStart] >= "a"`, ""],
  ["a page has two spellings", G, `if (ch == "/" && i > 7 && u[i - 1] == "/") return false;`, ""],
  ["a trailing slash makes a new case", G, `if (u.length == 0 || u[u.length - 1] != "/") return url;`, "if (u.length != 12345) return url;"],
  ["raw symbol bytes reach the court", G, `return _printable(symbol) ? string(symbol) : "";`, "return string(symbol);"],
  ["any class text is accepted", G, "if (!_printable(bytes(m.collateralClass))) revert BadMandate();", ""],
  ["a warning is not remembered", G, "rulingsOf[_submission(c.vault, c.marketId, c.cap, c.validAt)][outcome] += 1;", ""],
  ["a vetoed cap cannot be judged again", G, "if (c.state == State.Cleared) revert AlreadyRuled();", "if (c.state == State.Cleared || c.state == State.Vetoed) revert AlreadyRuled();"],
  ["dust keeps an exit order alive", E, "if (v.convertToAssets(v.balanceOf(user)) <= 1)", "if (v.balanceOf(user) == 0)"],
  ["an old order survives a new deposit", E, "if (old.active && !isWarded(vault, old.minTimelock, old.mandates)) {", "if (false) {"],
  ["exit pays the caller", E, "v.redeem(shares, user, user)", "v.redeem(shares, msg.sender, user)"],
  ["entry ignores a planned guardian change", E, "guardianChangesAt == 0 &&", ""],
  ["entry ignores a newer mandate", E, "if (mandates == 0 || warden.mandateCount(vault) != mandates) return false;", ""],
  ["entry ignores the share price", E, "if (shares < minShares) revert PriceTooLow();", ""],
  ["validator trusts the leader's verdict", C, `theirs["verdict"] != mine["verdict"] or theirs["reason"] != mine["reason"]`, "False"],
  ["validator does not look for the quote", C, `if not quote_counts(theirs["quote"], text):\n                    return False`, "pass"],
  ["the token address is not looked for", C, `if not shows_address(identity, spec["address"]):`, "if False:"],
  ["a quote is not needed", C, `if verdict == "UNCLEAR" or not quote_counts(quote, text):`, `if verdict == "UNCLEAR":`],
  ["instructions count as evidence", C, "if ADDRESSES_THE_JUDGE.search(quote):", "if False:"],
  ["hosts are not checked", C, `if identity_host not in spec["hosts"]:`, "if False:"],
  ["a quote need not support the verdict", C, `return quote_supports(spec, theirs["verdict"], theirs["quote"])`, "return True"],
  ["a link may name the address", C, `if spec["address"][2:] in spec["identity_url"].lower():`, "if False:"],
  ["a page may repeat its link", C, `citable(whole, spec["class_url"])`, "whole"],
  ["a link deletes words before the model reads", C, `verdict, quote = ask(spec, whole)`, `verdict, quote = ask(spec, plain(text))`],
  ["a link joins two halves of a sentence", C, "    return out\n\n\ndef fenced", "    return plain(out)\n\n\ndef fenced"],
  ["planted words choose the verdict", C, `and ask(spec, plain(text))[0] != verdict:`, "and False:"],
  ["a link cuts a symbol out of a longer word", C, `min(find_symbol(whole, spec["symbol"]), find_symbol(text, spec["symbol"]))`, `find_symbol(text, spec["symbol"])`],
  ["the court takes capital letters in a link", C, "(/[a-z0-9._~/-]*)", "(/[A-Za-z0-9._~/-]*)"],
  ["the guardian takes capital letters in a link", G, `bool ok = (ch >= "a" && ch <= "z")`, `bool ok = (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z")`],
  ["a broken model answer is a ruling", C, `raise ValueError("BROKEN_ANSWER")`, `return "UNCLEAR", ""`],
  ["a host name may spell an IP address", G, "if (numbers == 4) return false;", ""],
  ["a long page is cut in silence", C, "if len(whole) > MAX_PAGE_CHARS:", "if False:"],
  ["a failed fetch is ruled unclear", C, `if found["verdict"] == RETRY:\n            raise gl.vm.UserError(found["reason"])`, `if found["verdict"] == RETRY:\n            found["verdict"] = "UNCLEAR"`],
  ["the model is asked after a hard breach", C, "if breach != 0:", "if breach > 63:"],
  ["a round is decided twice", C, `if key in self.rulings:\n            raise gl.vm.UserError("ALREADY_DECIDED")`, "pass"],
  ["an accepted cap is still judged", C, "if int(guardian.caseLive(number)) != 1:", "if False:"],
  ["the page can write a marker", C, `re.sub(r"[<>]{2,}", " ", plain(text))`, "plain(text)"],
  ["part of an address is enough", C, `r"(?<![0-9a-z])0x" + digits + r"(?![0-9a-z])"`, "digits"],
];

const tmp = path.join(ROOT, "build", "mutant");
fs.mkdirSync(tmp, { recursive: true });
const run = (cmd, args, env) => spawnSync(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: "utf8", timeout: 300_000 });
const only = process.argv[2];
let survived = 0;
for (const [name, file, from, to] of MUTANTS) {
  if (only && !name.includes(only)) continue;
  const source = fs.readFileSync(path.join(ROOT, "contracts", file), "utf8");
  if (source.split(from).length !== 2) throw new Error(`"${name}" must match exactly one place in ${file}`);
  const broken = source.replace(from, () => to);
  let result;
  if (file === C) {
    fs.writeFileSync(path.join(tmp, C), broken);
    result = run("python3", ["-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"], { COURT_FILE: path.join(tmp, C) });
  } else {
    fs.writeFileSync(path.join(tmp, "own.json"), JSON.stringify(compileUnit(OWN_UNIT, { [`contracts/${file}`]: broken })));
    result = run("node", ["--test", "--test-concurrency=1", "tests/evm/capwarden.test.mjs", "tests/evm/review.test.mjs"], { MUTANT: path.join(tmp, "own.json") });
  }
  const caught = result.status !== 0;
  if (!caught) survived++;
  console.log(caught ? "caught  " : "SURVIVED", name);
}
console.log(survived ? `${survived} breaks were not caught` : "every break was caught");
process.exit(survived ? 1 : 0);
