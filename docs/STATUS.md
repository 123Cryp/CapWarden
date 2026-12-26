# What has been run

## Offline

| Part | State |
|---|---|
| Court logic: 219 tests on an offline stand-in for the GenLayer SDK | Passing |
| Guardian, consumer and keeper: 40 tests against the unmodified Morpho Blue, AdaptiveCurveIrm and Vault V1.1 bytecode on a local EVM | Passing |
| Regression tests of the review in `REVIEW.md`: 17 on the local EVM, and 9 of the court tests above. The tests of all 18 findings were also run on the reviewed commit and failed there | Passing |
| Random sequences: 3 seeds of 250 steps with real vault deposits, checked after every step | Passing |
| The steps of the live proof, including restarts and a late ruling, on a local EVM with the real court code | Passing |
| Page: encoder against the SDK's source, ABIs against the compiled contracts | Passing |
| 52 deliberate breaks | All caught |
| 61 third-party files against their original git commits | Identical |
| Page at 320, 390, 480, 720, 1024 and 1440 px, light and dark, against a local chain | No overflow, no control under 36 px |

These runs used a local EVM built from the ethereumjs sources and native solc 0.8.19 and 0.8.26. The Tests workflow repeats them with Foundry's anvil and the npm compilers. Its result is on the Actions tab.

## Live

| Part | State |
|---|---|
| 0 Preflight against the testnet | Not run yet |
| Deployment to GenLayer testnet | Not run yet |
| Live proof and `results/proof.json` | Not run yet |
| Page against the live network, including reads from the GenLayer node in a browser | Not run yet |

## Unverified assumptions

- The path itself: an Intelligent Contract that reads an EVM contract and answers with an external message. The Lastword repository uses the same path, and its live deployment had not run on 26 December 2026. Its preflight passed on both testnets: the court loads, GenVM reads a number from an EVM contract, and the ruling message has the right encoding.
- That the chain accepts contracts of 24,400 bytes built for the `cancun` EVM. Preflight checks this without spending anything.
- That a contract-interface view can return a string. Preflight checks numbers only; the first ruling on a soft case is the first real check.
- That `render` with mode `html` returns link targets, and that validators can open the evidence pages. The pages were read with another tool on 26 December 2026: the Lido page shows the wstETH address, and the Ethena page the USDe address.
- That a model on the testnet accepts a prompt of up to 60,000 characters, and answers the second question about the quote reliably. If it does not, validators disagree more often and rulings take longer.
- That finalization takes about half an hour. The page shows the measured time as soon as there is one.
