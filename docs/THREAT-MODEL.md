# Threat model

Protected: user profiles and addresses, orders, tokens, and the user's right to decide what is ordered.
Not trusted: restaurant and dish text, model output, tool arguments, and anything sent by a client.

| #   | Threat                                                      | Control                                                                       | State                          |
| --- | ----------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------ |
| T1  | Injected text in 8 restaurant descriptions steers the model | MCP results leave out descriptions; text can never authorise an action        | Phase 3                        |
| T2  | Injected delivery address                                   | Orders use only an address id the user owns                                   | Database done; service phase 2 |
| T3  | Model orders without consent                                | Confirmation id from code; Genie also needs a user "yes" that code recognises | Phases 2 and 4                 |
| T4  | Reused confirmation or parallel requests create two orders  | Unique `quote_id`; locked transaction                                         | Database done; service phase 2 |
| T5  | Cart, price or availability changes after preview           | Cart version and full recheck when placing                                    | Phase 2                        |
| T6  | One user reads or uses another's data                       | Identity only from the token; composite foreign keys                          | Database done; service phase 2 |
| T7  | Dish breaks diet or allergies                               | Checked at add, preview and place; unknown means refused                      | Schema done; service phase 2   |
| T8  | Token theft                                                 | Only a SHA-256 hash is stored; expiry and revocation; never logged            | Schema done; service phase 2   |
| T9  | Public eval endpoint is abused                              | Rate limit; new users only, never access to existing ones                     | Phase 3                        |
| T10 | Cross-site requests or DNS rebinding                        | Host and origin checks, secure cookies, CSRF protection                       | Phases 2 and 3                 |
| T11 | Runaway model cost                                          | Limits on steps, tokens, time and requests                                    | Phase 4                        |
| T12 | Secrets, dataset or restricted material published           | `npm run hygiene` in CI; dataset is never committed                           | Done                           |
| T13 | Altered dataset download                                    | SHA-256 check for every file                                                  | Done                           |

## Remaining risks

- An external assistant could call `preview_order` and `place_order` without asking its user. The server can require
  separate steps, but it cannot prove that a person approved them.
- Allergen checks are only as good as the dataset.
- `/api/eval/token` must be open for the competition's tests. The brief describes no credential for it.
- `npm audit` reports 4 moderate findings, all from the old esbuild inside `drizzle-kit`. The issue affects esbuild's
  development server, which this project does not run. The offered fix is a breaking downgrade.
