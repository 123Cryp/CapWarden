# CapWarden

**A court that sits in the guardian seat of a Morpho vault.** The curator proposes. The mandate decides. The veto needs no committee.

Depositors in a Morpho vault trust a curator to pick safe markets. Morpho Vault V1.1 gives them one protection: a new or raised supply cap waits behind a timelock, and the guardian can revoke it. CapWarden takes that seat. The vault's owner publishes a written risk mandate. When a pending cap breaks it, GenLayer validators say so, and CapWarden revokes the cap before it takes effect.

"LLTV at most 86%" is code. "Only liquid staking tokens redeemable for ether" needs someone to read what the collateral really is. That second kind of rule is why this runs on GenLayer.

> What has run live and what has only run offline is in [docs/STATUS.md](docs/STATUS.md). Read it before relying on any claim here.

## How a cap is judged

1. The curator calls Morpho's own `submitCap`. The cap waits for the vault's timelock.
2. Anyone opens a case, normally the keeper. It is bound to the vault, market, cap value and the exact second the cap would take effect.
3. The court reads the case from the chain.
   - **Hard rules** (LLTV, cap size, oracle, interest model, collateral lists) are computed by the guardian contract from Morpho's state. If one is broken, no model is asked.
   - **The collateral class** is judged by validators. Each fetches the issuer's pages itself. Code must find the token's address on one page and the exact quote on the other, and validators must agree that the quote supports the verdict.
4. After finalization the ruling arrives as an external message. The guardian reads the vault again and revokes the cap only if that very submission is still pending.

| Outcome | Effect |
|---|---|
| `VETO_HARD` | A hard rule is broken. The cap is revoked. |
| `VETO_SOFT` | The issuer's own page puts the token outside the class. The cap is revoked. |
| `CLEARED` | The cap fits the mandate and is left alone. |
| `UNCLEAR` | Not proven either way. A public warning, never a veto. |

## What is in here

| Path | What it is |
|---|---|
| `contracts/CapWardenGuardian.sol` | Holds the guardian role. Its only power over a vault is `revokePendingCap`. It holds no money and has no owner |
| `contracts/capwarden_court.py` | The Intelligent Contract that judges |
| `contracts/WardedEntry.sol` | Example consumer: deposit only while the vault is guarded, plus a standing exit order |
| `keeper/` | Finds `SubmitCap` events and carries each case to its end |
| `vendor/` | Morpho Blue, Vault V1.1 and AdaptiveCurveIrm, byte for byte, with the git object id of every file |
| `index.html` | The page. One file, reads everything from the chain |
| `scripts/verify.mjs` | Rebuilds every claim of the live proof without a key |

## Run it

GitHub Actions, in this order: **0 Preflight**, **1 Deploy**, **2 Prove**, then **2 Prove** again a day later, because the safe cap has to wait for Morpho's one day timelock. Each workflow saves its progress and continues when started again. Deploy and Prove need the secret `CAPWARDEN_PRIVATE_KEY`, the key of a new wallet that holds nothing but test GEN. The keeper starts after the variable `KEEPER_ENABLED` is set to `true`.

Locally, with Node 22, Python 3.12 and Foundry's `anvil`:

```
npm install --ignore-scripts
npm run test:court     # court logic on an offline SDK stand-in
npm run test:evm       # guardian, consumer, keeper and proof steps against the real Morpho contracts
npm run test:page      # the page's encoder against the official SDK
npm run test:mutation  # 61 deliberate breaks that the tests must catch
npm run vendor         # the Morpho sources against their original commits
npm run verify         # the live deployment, no key needed
```

## Limits you should know

- **The timelock decides everything.** Vault V1.1 allows zero, or 1 to 14 days. With zero no veto is possible. One day leaves room for a ruling; three days leaves room for an appeal, an outage or a late keeper. GitHub has started scheduled runs up to 11 hours apart.
- **Only new caps are judged.** Markets that the vault accepted before CapWarden took the seat are not checked. Look at them before you deposit.
- **The owner stays in charge.** The owner can replace CapWarden after the timelock. CapWarden shows this and cannot block it.
- **An unclear ruling lets the cap through.** An imitation token ends as a public warning. An owner who wants it stopped must list the allowed collateral, which is a hard rule.
- **Not audited.** The review in `docs/REVIEW.md` is a self-review.
- **Evidence links are lowercase.** An issuer page whose address needs capital letters cannot be used.
- **Test tokens stand in for real ones.** On the testnet the mandate says in public which test token stands for which Ethereum address.

More: [architecture](docs/ARCHITECTURE.md), [security](docs/SECURITY.md), [internal review](docs/REVIEW.md), [status](docs/STATUS.md).

## License

MIT for this project. Third-party code keeps its own license, see `vendor/licenses`: Morpho Blue and Vault V1.1 are GPL-2.0-or-later, AdaptiveCurveIrm and OpenZeppelin are MIT. CapWarden is not affiliated with Morpho, Lido or Ethena.
