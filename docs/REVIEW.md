# Internal review, 26 December 2026

Reviewed commit: `6944fb9fc3107dd6cb7519f8ed05bbe940f8dbb3`. This was a self-review with an AI assistant, not an independent audit.

Method: assume each safety claim in the README is false and try to break it. A finding counts only with a test that fails on the reviewed commit, or a line of a real protocol's source that proves it. Every finding below has a regression test in `tests/test_review.py` or `tests/evm/review.test.mjs`. All of them were run on the reviewed commit first, where they failed, and on the fixed code, where they pass.

## Findings

High means that a bad cap escapes a veto it should get, or that a user or owner can lose control of money or of a limit.

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | Medium | An imitation token could be cleared, which removed the only warning about it. The case opener picks the link, and a site that repeats the requested link in its HTML, as many "not found" pages do, then "shows" any address that is put in the link | A link that contains the address is no evidence |
| 2 | Medium | The same trick made a quote. A sentence written as a page path could come back in the page text and decide the case either way | Text that repeats the page's own link is removed before the page is judged |
| 3 | Low | `<<>>><PAGE` survived the filter as an opening data marker, in the page and in the class text | Every run of angle brackets is removed |
| 4 | Medium | The leader could store any sentence of the page as the reason, such as a cookie notice, or the right sentence with hidden characters or other letter case | Validators require the exact text and, if it is not their own quote, ask whether it supports the verdict |
| 5 | Medium | The model saw 14,000 characters around the first mention. A correction further down was cut off in silence | Up to 60,000 characters are read whole. A longer page ends as unclear, with that reason |
| 6 | Low | `127.0.0.0x1` passed as a host name in the guardian and in the court | The last label must start with a letter |
| 7 | Medium | A page could be judged again as a new case under another spelling, `//`, `/./` or a trailing slash, until a model erred | One spelling per page |
| 8 | Medium | A token whose symbol is not valid UTF-8 made every ruling on its cap fail, so the bad cap got neither a veto nor a warning. GenVM decodes strings strictly (`genvm` at `abb71bf`, `evm/_internal/codecs.py`, `str(as_bytes, 'utf-8')`). The mandate text had the same weakness | Symbols and mandate text must be printable ASCII. Any other symbol reads as empty, which ends as a warning |
| 9 | Medium | The public warning could be hidden. Asking for another round turned the case from unclear to open, and 50 junk cases pushed it off the list the page reads | The guardian counts rulings per submission. The count only grows, and the page reads it directly |
| 10 | Medium | The page showed at most 60 markets, so a curator could push a pending cap off it | Pending caps are never cut |
| 11 | Medium | Anyone could make the keeper pay without end, by asking for new rounds or by leaving stale cases for it to close | Later rounds and closings have a small budget per run |
| 12 | High | With a timelock over three days, a curator could close a case that had not been ruled while a page was down. The keeper never came back to it | The keeper opens it again |
| 13 | Medium | An exit order was meant to end after a full exit. Morpho rounds `maxRedeem` down (`MetaMorphoV1_1.sol`, lines 556 to 562), so once interest accrued, dust kept the order alive | A remainder worth at most one unit counts as a full exit |
| 14 | Medium | After a direct withdrawal, an old exit order pushed the user out again as soon as they came back under a newer mandate | A deposit ends an order that would already be due |
| 15 | High | A link to the page with `?entry=ADDRESS` replaced the contract that receives the token approval. A deposit would have approved a stranger's contract | No link or setting can choose it. A chosen guardian is announced in a warning |
| 16 | Medium | The page asked for 0.99 shares per token. Once a share was worth more than about 1.01, every deposit failed, and with a 6 decimal token the limit protected nothing | The limit follows the vault's own rate |
| 17 | High | The page assumed 18 decimals. An owner of a 6 decimal vault who typed a cap of 1,000,000 would have published a limit a trillion times too high | Amounts follow the token's decimals |
| 18 | Low | The exit order asked for an unlimited approval of vault shares, which stayed after the order ended | It covers the shares held now, and a full withdrawal on the page also removes it |

### Second pass, 27 December 2026

Reviewed commit: `4c473172771cbc9ed497ceddf4bc2b534e0dba6f`. Findings 19 and 20 were written where no Solidity compiler was available. Afterwards their three tests were run on the reviewed commit, where they failed, and on the changed code, where they passed. Checking the change to the keeper led to finding 21.

| # | Severity | Finding | Fix | Proof |
|---|---|---|---|---|
| 19 | High | A vetoed cap could come back without any possible veto. If the owner had a shorter timelock waiting, the curator could submit the same cap again so that `validAt` was the same to the second. That gave the same case id, and `openCase` refused it as already ruled. For a hard breach there is only one case id | A vetoed case can be opened again when its cap is pending again | `MetaMorphoV1_1.sol` lines 301 to 317 and `PendingLib.sol` line 38 allow the repeat; EVM test |
| 20 | Medium | A maintenance or bot-check page that is not empty reads as "address not on the page". The ruling is then unclear, and the keeper never asked again, so a cap that the issuer's own page rules out went through with a warning | For a token whose issuer pages it knows, the keeper asks up to two more rounds, an hour apart | Run of the court code; EVM test |
| 21 | Medium | The first version of fix 20 could be blocked. After an unclear ruling, a stranger could open the next round without sending it to the court. The keeper then counted the case as a stranger's and put it behind junk cases on an earlier cap, run after run, so its own second look never came. The same version put a repeated soft veto from finding 19 into that small budget | A second look belongs to the keeper no matter who opened the round, and its waiting time runs from the keeper's own last ruling. A case whose last outcome was a veto is judged like a new one | EVM tests; the first fails on the first version of fix 20 |

### Third pass, 27 December 2026

Reviewed commit: `a5b85aa5a17defe8e61e1934a2b12c377d48d123`. Another self-review with an AI assistant.

| # | Severity | Finding | Fix | Proof |
|---|---|---|---|---|
| 22 | High | Fix 2 removed every run of words that repeats the link, and the case opener picks the link. On a site that shows the same page under any slug, an opener could delete the sentence that rules a token out, or join the two halves around a deleted piece into a quote that the page never said. That could clear a bad cap or veto a good one | The model reads the whole page. Words that repeat the link only cannot be quoted, and a quote cannot run across them | Two tests in `tests/test_review.py`, which fail on the reviewed commit |
| 23 | Medium | The first version of fix 22 let the model read words that the opener had planted through the link. They could not be quoted, but they could still turn the verdict, and the model then only needed some real sentence as its quote | If the page repeats its link, the model reads the page twice, with and without those words. Both readings must give the same verdict, or the case is unclear. Planted words are missing from one reading, and deleted words are present in the other | Court test, which fails on the reviewed commit and on the first version of fix 22 |
| 24 | Low | A link could cut the token's symbol out of a longer word, so a page about another token passed the symbol check | The symbol must stand alone on the page as it was fetched, and also after words that repeat the link are left out | Court test, as above |
| 25 | Medium | Fix 7 missed capital letters. `docs.lido.fi` shows the same page for a link with other letter case, and `docs.ethena.fi` redirects to it. A stranger could have one page judged again under thousands of spellings, until the model erred | The guardian and the court refuse capital letters in evidence links | One court test and one EVM test, which fail on the reviewed commit |

Findings 23 to 25 came from checking fix 22. Finding 2 is still closed: its test asks for a page that repeats a sentence from the link, and the case ends as unclear.

**Do the listed hosts show the same page under a made-up slug?** No. The AI assistant opened a few links per host in a browser on 27 December 2026. GenVM's own page reader was not used for this.

| Link | docs.lido.fi | docs.ethena.fi |
|---|---|---|
| A made-up page | "Page Not Found", the slug is not on the page | "Page not found", the slug is not on the page |
| A made-up page below a real one | "Page Not Found" | "Page not found" |
| A real page's name in a made-up folder | Not checked | "Page not found" |
| A real page with capital letters | The same page | The same page, after a redirect |
| A real page with `.html` added | The same page | Not checked |

So findings 22 to 24 could not be used on these two hosts with the links tried here. An owner can list any other host, and a site can change.

### Left open after the third pass

- A site may open one page under a few other names, such as with `.html`. Each is a separate case. Nobody can make many of them, but one page can be judged a few times.
- Pages whose address needs capital letters cannot be used as evidence.
- An opener can still pick a link whose words cover the deciding sentence. That case ends as unclear, and anyone can open another one with an ordinary link.
- The two readings lower the risk of planted words. They do not prove that a model cannot be misled by the rest of the page.

### Fourth pass, 29 December 2026

Reviewed commit: `da18358ed27e601f57d3827eb4ff170b18ccc347`. Every bug class in the changelog and the steward reviews of InstallPact, an earlier project of the same author, was looked for here. Another self-review with an AI assistant.

| # | Severity | Finding | Fix | Proof |
|---|---|---|---|---|
| 26 | Medium | A broken model answer, such as empty text or cut-off JSON, became an unclear ruling. A technical fault then used up a ruling, put a warning on the cap and counted against the keeper's second looks | A broken answer is no ruling. The case stays open and can be decided again | Court test, which fails on the reviewed commit |
| 27 | Low | Host names that spell an IP address, such as `10-0-0-1.nip.io`, were accepted in a mandate. GenVM's browser checks a link's port and top-level domain, not where the name leads (`genvm` at `abb71bf`, `modules/install/config/genvm-web-default.lua`) | The guardian refuses four short numbers in a row in a host name | EVM test, which fails on the reviewed commit |
| 28 | Medium | The keeper relied on a run every hour. GitHub started the scheduled runs 4 to 11 hours apart between 27 and 29 December 2026. With a timelock of one day, the second looks of finding 20 could come too late, and the page promised a ruling within an hour of waiting | One run stays for up to four hours while it waits for a ruling or a second look. It tries a failing ruling three times. The page allows for twelve hours of waiting | Two EVM tests, which fail on the reviewed commit |

| InstallPact bug | Here |
|---|---|
| A ruling that could still change had an effect on something else | Not present. The court's message leaves only after finalization, and a case changes no other case |
| A late step shortened a deadline that was still running | Not present. A cap keeps the `validAt` that Morpho stored, and a new mandate cannot bind a cap that is already pending. The first mandate of a vault binds at once, on purpose |
| An error page ended as "not proven" | Not present for error codes. GenVM's `render` fails on any status outside 200 to 299 and 304, and the court then makes no ruling. A maintenance page with status 200 is finding 20. A broken model answer was present, finding 26 |
| One proof was used twice | Does not apply, nothing is paid out against a proof |
| Host names that lead to a private network | Partly present, finding 27. Names under private endings such as `.internal` are refused by GenVM. A public name can still point to a private address, which only GenVM can prevent |
| The local clock replaced the chain's time | Not present in the contracts. The keeper uses its own clock only for its waiting times |
| The page pointed at an older deployment | Does not apply yet, nothing is deployed |

Also changed, without a failing test and so not counted: `scripts/verify.mjs` read only the newest 50 cases and now reads all; the page's headline said that bad caps are revoked "in time", which nobody can promise.

Finding 13 corrects this project's own first review, which had called the exit order fixed.

## The ten questions

| Question | Answer | Where in the reviewed commit |
|---|---|---|
| 1. Host checks | U+017F and U+212A: not present, the patterns list ASCII letters and do not ignore case. Hexadecimal address: present, finding 6. Free hosts as separate sources: does not apply, sources are never counted | `capwarden_court.py` `host_of`; `CapWardenGuardian.sol` `_validHost` |
| 2. Prompt text | Marker: present, finding 3. Extra list line: not present, there is no numbered list and all text is put on one line. Symbol: not present, it must match a short ASCII pattern | `fenced`, `plain`, `check_spec` |
| 3. Leader record | Quote: present, finding 4. Extra fields and unchecked reasons: not present, the shape and the reason are compared exactly | `well_formed`, `validator_fn` |
| 4. Missing facts | For the model: not present. Every number is judged in code and the model gets no number to weigh. For people: present, finding 17 | `hardBreach`; `index.html` `amount`, `units` |
| 5. Cut-off data | Present, findings 5, 9 and 10 | `excerpt`; `index.html` `load` |
| 6. Parameters set by a stranger | Length and time limits: not present, links have at most 300 bytes and a stranger sets no time or bond. Content: present, finding 8 | `openCase`, `symbolOf`, `_checkMandate` |
| 7. Free repeats | Refunded fee: does not apply, there is no fee. Free repeats at others' cost: present, findings 7, 9, 11 and 12 | `openCase`, `closeCase`; `keeper/index.mjs` |
| 8. Last-second actions | Not present in the contracts, see below | `versionFor`, `rule`, `acceptCap` in Morpho |
| 9. Permissions that never expire | Present, findings 13, 14 and 18. Morpho's pending guardian never expires either, and `isWarded` stays false for as long as it is pending | `WardedEntry.sol`; `index.html` `ACT.order` |
| 10. Money | The guardian holds none. Unauthorised withdrawal: present in the page, finding 15. Locked funds, double payment, wrong receiver: not present | `index.html` `loadConfig`; `WardedEntry.sol` `exitFor` |

## Checked and rejected

| Idea | Why it fails |
|---|---|
| A stranger, the owner or the deployer rules | `rule` accepts only the court, and the court is set once |
| Closing and reopening a case cancels a ruling in flight | The round stays the same, and a ruling for a stale case still counts |
| Owner publishes a looser mandate just before a bad cap | It binds only caps that take effect more than 14 days later, so there are always 14 days between publication and effect |
| Curator acts in the last second of the timelock | `acceptCap` cannot come early, and the ruling window is the whole timelock. A late veto still counts until somebody accepts the cap |
| Curator clears a cap quickly with a weak page | Other evidence is a separate case and can still veto |
| A stranger opens a junk case to raise a false warning | One cleared ruling for the same submission removes the warning, and no money depends on it |
| A stranger forces a depositor out with a junk case | Exit depends on the seat, the timelock and the mandate count, never on cases |
| `exitFor` pays the caller or a third account | Receiver and share owner are both the user |
| A user sets an impossible minimum price in an exit order | Only their own order stops working |
| A fee-on-transfer token takes assets of other users | The consumer holds nothing, so the vault's transfer fails and all is undone |
| A forged vault with hostile functions | Only vaults of the fixed factory are accepted |
| A large `minTimelock` is cut to 64 bits | The full value is checked first and no vault can meet it |

## Left open

- The keeper looks at most three times at one cap, with at least an hour between two looks. A longer outage of the issuer's pages still ends in a warning only. Anyone can ask for another round from the page.
- GitHub decides when a scheduled run starts. A gap longer than the timelock would mean no veto. Anyone can run a second keeper or open a case from the page.
- A page that is gone or that keeps answering with an error gets no ruling, so its case stays open without the unclear warning.
- The count of second looks is kept in the keeper's own state. Losing that state allows two more.

- Only pending caps are judged. A market that the vault had accepted before CapWarden took the seat is not checked, and neither is a market removal, which a Morpho guardian could also revoke.
- A cleared ruling never blocks a veto on other evidence. A stranger can try one page of the issuer after another until a model errs against a good cap. Each try costs them a ruling, and the curator has to submit again and wait.
- An unclear ruling never vetoes. This is the design, and an imitation token still gets through with a warning.
- A curator can revoke and resubmit. Each time costs the keeper one ruling and restarts the curator's own timelock.
- The class text can contain persuasive prose, and an issuer can publish a false page. Filtering removes markers, not meaning.
- A site can repeat a link in a changed form that the filter does not recognise.
- Whether validators follow a redirect to another host is unknown.
- Pages over 60,000 characters cannot be used as class pages. Whether a prompt of that size works on the testnet is unknown.
- Real web reads, real model calls and the external message have not been tested on the testnet.
