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

## Hostile review

The question was: which sequence of calls makes an honest party lose money? Four were found and fixed.

1. **Loosened mandate, silent depositor.** The owner publishes a loose mandate, waits 14 days and the curator adds a bad market. The consumer's exit order did not react. Now a deposit and an exit order name the number of mandate versions the depositor has read, and any new version opens the exit.
2. **Junk cases starve the keeper.** The curator opens hundreds of cases with useless pages, and the keeper worked through them, newest first, until the timelock ended. Now it judges its own evidence first and limits what it pays for others.
3. **Close and reopen.** After three days the curator could close and reopen a case, which raised the round and cancelled a ruling in flight. The round now stays.
4. **Forced exit after coming back.** A finished exit order stayed active, so a stranger could push the user out again later. It now ends after a full exit.

CapWarden itself holds no money, and `openCase`, `rule` and `closeCase` cannot receive any.
