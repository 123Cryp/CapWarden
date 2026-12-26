# Architecture

```
curator --submitCap--> Morpho Vault V1.1 (unmodified) <--revokePendingCap-- CapWardenGuardian
                              |                                                   ^      |
                         SubmitCap event                              external message   views
                              v                                                   |      v
                           keeper ------------- decide(case) ------------> CapWarden court (GenVM)
                              |                                                          |
                              +--openCase--> CapWardenGuardian          issuer's pages <-+
```

The Morpho contracts, the guardian and the consumer live on GenLayer Chain testnet (EVM, chain id 4221). The court is an Intelligent Contract on a GenLayer testnet of the same chain. It reads the guardian through a contract interface and answers with an external message after finalization. There is no bridge and no relayer key.

## What Morpho's source says

Confirmed in `vendor/` and by tests against the compiled contracts.

| Function | Who may call it | Note |
|---|---|---|
| `submitCap` | curator, owner | Lowering a cap works at once. Raising waits for the timelock |
| `acceptCap` | anyone | Only after the timelock |
| `revokePendingCap` | guardian, curator, owner | |
| `submitGuardian` | owner | At once if the seat is empty, otherwise after the timelock |
| Timelock | | Zero or 1 to 14 days at deployment, 1 to 14 days afterwards. Raising is immediate, lowering waits |

## Mandate versions

A version is never edited. The first binds at once. A later one binds only caps whose `validAt` is more than 14 days after its publication. Because 14 days is Morpho's longest timelock, such a cap cannot have been submitted before the version was public. The rule needs no knowledge of when the cap was submitted or what the timelock was then, so changing the timelock cannot be used against it. Only one version can be waiting at a time.

## Cases

The case id is the hash of vault, market, cap, `validAt` and the two evidence links. So:

- a new submission is always a new case, even with the same cap;
- two people with different evidence have two cases, and neither can block or use up the other;
- opening the same case twice does nothing;
- one trailing slash is ignored, and `//`, `/.` and capital letters are refused, so that a stranger cannot invent new spellings for one page.

The guardian also counts rulings per submission, in `pendingRulings`. The count only grows, so neither a new round nor a flood of cases can hide a warning.

| State | Exit |
|---|---|
| Open | A ruling; or anyone closes it when its cap is gone, or after 3 days |
| Unclear | Anyone can ask for another round |
| Stale | Can be opened again if the cap is still pending. A ruling for the same round still counts |
| Cleared | Final for that evidence. Other evidence stays possible while the cap is pending |
| Vetoed | The cap is gone. If the very same cap is submitted again with the same `validAt`, the case can be opened again |

Closing and reopening a case that was never ruled keeps its round, so nobody can cancel a ruling in flight.

## Evidence

A mandate lists exact host names. The guardian accepts only plain `https` links on one listed host, both pages on the same one. The court checks this again. Then every validator, on its own:

1. fetches the identity page and looks for the token's address in it, by code. A link that itself contains the address is refused, because many sites repeat the link in the page;
2. fetches the class page and looks for the token's on-chain symbol, by code. Words that repeat the page's own link cannot be quoted and do not count as the symbol, but they stay in the text that the model reads, because the case opener picks the link. The symbol can be trusted at this point because step 1 tied the contract to the issuer;
3. asks the model one question about the whole page. If the page repeats its link, the model gets the same question again without those words, and both answers must agree. A page over 60,000 characters is not ruled on;
4. accepts a verdict only with a quote that code finds on the page, in one piece and outside words that repeat the link.

Validators must agree on verdict and reason exactly, and must find the leader's exact quote on their own copy. If their own model chose another quote, it is asked whether the leader's quote supports the verdict. A page or model that fails leaves the case as it was.

## Idle markets

Morpho vaults hold spare funds in a market without collateral. Nobody can borrow from it, so CapWarden treats it as fitting every mandate instead of vetoing it for its empty oracle.

## Build settings

Optimizer runs, `viaIR` and EVM version are those of each upstream `foundry.toml`. The vault factory is 24,400 bytes with its own `cancun` setting and is over the 24,576 byte limit when built for an older EVM. Morpho Blue and the vault also leave out the metadata hash upstream. For AdaptiveCurveIrm that is the one setting chosen here, and it changes no instruction.
