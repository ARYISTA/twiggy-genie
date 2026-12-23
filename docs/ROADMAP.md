# Roadmap

A phase starts only when the one before it meets its criteria.

| Phase | Work                                                         | Accepted when                                                                                                                                                       |
| ----- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | Contract, assumptions, threat model                          | Every tool and requirement is traced to the brief; gaps are listed                                                                                                  |
| 1     | Repository, schema, migrations, seed, CI                     | A clean copy passes every check; seed counts are exact; old and new MCP clients connect                                                                             |
| 2     | Accounts, search, policy, cart, quotes, orders, simulator    | Every diet and allergen rule is tested; parallel confirmations create one order; expired, reused, changed and cross-user confirmations fail; above ₹2,000 needs two |
| 3     | Eight MCP tools, `/api/eval/token`                           | Contract tests pass; `R001` and `D0001` work; REST and MCP make the same decisions; checked in MCP Inspector and one assistant                                      |
| 4     | Genie: multi-turn chat, streaming, tool trace, clarification | "Make it two" and swaps work; history survives a reload; no order without a user "yes"                                                                              |
| 5     | Web app, live cart, order tracking; then voice               | A full order works on mobile, desktop and keyboard, and without voice support                                                                                       |
| 6     | 40 intents and adversarial cases                             | All run end to end; no safety violations; every failure is reported                                                                                                 |
| 7     | Deployment, security review, final documents                 | Public URL passes smoke tests; setup works from the README                                                                                                          |

Phases 0 to 3 are complete.

## Phase 4 status

| Item                        | State                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------ |
| Implementation              | Complete                                                                                         |
| Automated tests             | 403 passing (170 unit, 161 integration, 67 security, 5 compatibility); 394 in the Phase 4 commit |
| Scripted fake provider      | Tested                                                                                           |
| Full ordering flow          | One order placed with each real model, in the smoke test                                         |
| NVIDIA smoke test, real API | **Passed** 6 of 6 on 2026-12-23                                                                  |
| Gemini smoke test, real API | **Passed** 6 of 6 on 2026-12-23                                                                  |
| Default provider            | NVIDIA Nemotron: it passed every step, and the project prefers it in that case                   |
| Full evaluation (55 cases)  | **Not run**, so there is no quality comparison yet                                               |

Results are in [EVALUATION.md](EVALUATION.md#smoke-test-results). Phase 4 is **not accepted yet**: swapping a dish has not
been tested with a real model. The multi-turn cases of the full evaluation cover it.
