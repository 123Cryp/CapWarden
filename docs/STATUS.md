# What has been run

## Offline

Findings 19 to 21 in `REVIEW.md` were fixed after commit `4c47317`. On a local EVM all tests passed with these fixes, and the new deliberate break was caught. The Tests workflow then ran everything on Foundry's anvil, see below.

Findings 22 to 25 were fixed after commit `a5b85aa`. On a local EVM all tests passed with these fixes, and so did all 21 breaks of the court and the new break of the guardian. The Tests workflow then ran everything, with all 59 breaks, see below.

Findings 26 to 28 were fixed after commit `da18358`. On a local EVM all tests passed with these fixes, and both new breaks were caught. The Tests workflow then ran everything, see below. The longer keeper run has not been tried on GitHub yet.

| Part | State |
|---|---|
| Court logic: 228 tests on an offline stand-in for the GenLayer SDK | Passing |
| Guardian, consumer and keeper: 40 tests against the unmodified Morpho Blue, AdaptiveCurveIrm and Vault V1.1 bytecode on a local EVM | Passing |
| Regression tests of the review in `REVIEW.md`: 26 on the local EVM, and 17 of the court tests above. The tests of findings 1 to 20, 22 and 25 to 28 were also run on the commit they were found in and failed there; the test of finding 21 fails on the first version of fix 20, and those of 23 and 24 on the first version of fix 22 | Passing |
| Random sequences: 3 seeds of 250 steps with real vault deposits, checked after every step | Passing |
| The steps of the live proof, including restarts and a late ruling, on a local EVM with the real court code | Passing |
| Page: encoder against the SDK's source, ABIs against the compiled contracts | Passing |
| 61 deliberate breaks | All caught |
| 61 third-party files against their original git commits | Identical |
| Page at 320, 390, 480, 720, 1024 and 1440 px, light and dark, against a local chain | No overflow, no control under 36 px |

The Tests workflow passed at commit `80fb0b0`, with the npm compilers and Foundry's anvil: 228 court tests, 71 EVM tests, 3 page tests and all 61 breaks. The same tests had passed before on a local EVM built from the ethereumjs sources with native solc.

The first run of that workflow found a bug that the offline tests had missed. The page encoded reads from the court in the format of an older genlayer-js, so it would not have shown the court's reasons. Commit `ae23c27` fixes it.

## Live

| Part | State |
|---|---|
| 0 Preflight on Bradbury and Clarke: Morpho Blue, the IRM, the 24,400 byte vault factory and a vault can be created in a simulated call, the court loads in the live GenVM, GenVM reads a number from an EVM contract, and the ruling message has the encoding the guardian expects | Passed at commit `80fb0b0`. Nothing was sent |
| Deployment to GenLayer testnet | Not run yet |
| Live proof and `results/proof.json` | Not run yet |
| Page against the live network, including reads from the GenLayer node in a browser | Not run yet |

## Unverified assumptions

- The path itself: an Intelligent Contract that reads an EVM contract and answers with an external message. The Lastword repository uses the same path, and its live deployment had not run on 26 December 2026. Its preflight passed on both testnets: the court loads, GenVM reads a number from an EVM contract, and the ruling message has the right encoding.
- That a real deployment behaves like the simulated one in preflight.
- That a contract-interface view can return a string. Preflight checks numbers only; the first ruling on a soft case is the first real check.
- That `render` with mode `html` returns link targets, and that validators can open the evidence pages. The pages were read with another tool on 26 December 2026: the Lido page shows the wstETH address, and the Ethena page the USDe address.
- That a model on the testnet accepts a prompt of up to 60,000 characters, and answers the second question about the quote reliably. A page that repeats its own link, such as Lido's guide with its title, is read twice. If the answers vary, validators disagree more often and rulings take longer.
- That finalization takes about half an hour. The page shows the measured time as soon as there is one.
