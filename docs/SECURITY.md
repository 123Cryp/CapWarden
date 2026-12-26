# Security

## Who is trusted with what

| Party | Can | Cannot |
|---|---|---|
| Vault owner | Publish mandates, replace CapWarden after the timelock, write a weak mandate | Change a mandate for caps already submitted, or hide a change |
| Curator | Submit caps, open cases, revoke and resubmit | Rule, block other evidence, cancel a ruling in flight |
| Court | Revoke a pending cap through the guardian | Touch deposits, call a compliant cap a hard breach, revoke anything but the submission it judged |
| Deployer | Set the court once | Anything afterwards |
| Keeper | Spend its own GEN | Influence a ruling |

## Known limits

- **A timelock of zero cannot be guarded.** The page says so, and `WardedEntry` refuses such vaults.
- **Unclear is not a veto.** An imitation token, or one whose issuer says nothing, ends as a warning and its cap can take effect. List the allowed collateral in the mandate if that is not acceptable.
- **The owner names the evidence hosts.** A host where strangers can publish pages makes the soft rule worthless. Hosts must belong to issuers.
- **Any token address that an issuer prints counts as confirmed.** A page that lists scam addresses as a warning would confirm them too. The class page must still place the token in the class.
- **Redirects.** Links are checked before fetching. Whether the validators' browser follows a redirect to another host cannot be seen from the contract.
- **Keeper outage.** If no keeper runs and nobody opens a case, there is no veto. Anyone can open one from the page.
- **Many caps at once.** A curator can submit many bad caps together. Rulings are paid for one by one, and each takes minutes. A short timelock with hundreds of pending caps could outrun one keeper. More keepers can run side by side.
- **Approvals.** `WardedEntry` can redeem shares only under an active exit order of the same user, and only to that user.
- **Unaudited.** For test networks only.

## Attacks that have a test

| Attack | What happens | Test |
|---|---|---|
| Same market resubmitted with another cap | The old ruling is ignored | `a ruling for an old submission never hits a new one` |
| Timelock shortened so that `validAt` repeats to the second | The cap value differs, ruling ignored | `a shorter timelock lets a curator repeat validAt` |
| Cap accepted while the ruling is in flight | Case becomes stale, nothing else changes | `a cap accepted while the ruling is in flight` |
| Token with a famous symbol | Address is not on the issuer's page, warning | `Imitation`, `end to end` |
| Page or token symbol that talks to the model | Not evidence | `Injection`, `Symbols` |
| Mandate edited after submission | The old version still decides | `a mandate edited after the cap was submitted` |
| Ruling delivered twice | Second one only logs | `mistake 7` |
| Token that breaks or floods `symbol()` | Read with a gas and size limit | `a token that breaks or floods its symbol` |
| Link that contains the address or a sentence | Not evidence | `finding 01`, `finding 02` |
| New round or flood to hide a warning | The warning stays | `finding 09` |
| Flood of junk cases | The keeper judges the evidence it knows first and pays for at most three others per run | `a flood of junk cases` |

## Mistakes designed out

| Mistake | Where it is tested |
|---|---|
| 1. A provisional state blocks another party | `mistake 1`, two tests |
| 2. Early negative ruling | `mistake 2`, two tests |
| 3. Validators only check consistency | `test_mistake_3`, `Consensus` |
| 4. Ruling on what a party wrote | `test_mistake_4` |
| 5. Unchecked caller, state without exit | `mistake 5`, two tests |
| 6. Loose evidence hosts | `mistake 6`, two tests, and `Urls` |
| 7. Proof reuse and front-running | `mistake 7`. There is no reward, so there is nothing to steal |
| 8. Prompt injection | `test_mistake_8`, `Injection` |
| 9. Fetch failure counts against someone | `test_mistake_9`, `mistake 9` |
| 10. Unbounded lists | `test_mistake_10`, `mistake 10` |

## Reviews

Before the first release, four ways for an honest party to lose were found and fixed: a loosened mandate that a depositor did not notice, junk cases that starved the keeper, a close and reopen that cancelled a ruling, and an exit order that outlived its exit. The last fix was incomplete. The second review found 18 more problems and is in [REVIEW.md](REVIEW.md). Both are self-reviews.

CapWarden itself holds no money, and `openCase`, `rule` and `closeCase` cannot receive any.
