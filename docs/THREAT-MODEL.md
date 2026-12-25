# Threat model

Protected: user profiles and addresses, orders, tokens, and the user's right to decide what is ordered.
Not trusted: restaurant and dish text, model output, tool arguments, and anything sent by a client.

| #   | Threat                                                        | Control                                                                                                                   | State                                    |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| T1  | Injected text in 8 restaurant descriptions steers the model   | The services never return descriptions; text can never authorise an action                                                | Done                                     |
| T2  | Injected delivery address                                     | Orders use only an address id the user owns                                                                               | Done                                     |
| T3  | Model orders without consent                                  | Confirmation id from code; Genie orders only after a "yes" that code recognises, and hides the id from the model          | Done                                     |
| T4  | Reused confirmation or parallel requests create two orders    | Unique `quote_id`; locked transaction                                                                                     | Done                                     |
| T5  | Cart, price or availability changes after preview             | Cart version and full recheck when placing                                                                                | Done                                     |
| T6  | One user reads or uses another's data                         | Identity only from the token; composite foreign keys                                                                      | Done                                     |
| T7  | Dish breaks diet or allergies                                 | Checked at add, preview and place; unknown means refused                                                                  | Done                                     |
| T8  | Token theft                                                   | Only a SHA-256 hash is stored; expiry and revocation; never logged                                                        | Done                                     |
| T9  | Public eval endpoint is abused                                | 120 calls a minute per network address; new users only, never access to existing ones                                     | Done                                     |
| T10 | Cross-site requests or DNS rebinding                          | The API accepts only bearer tokens, never cookies; `/mcp` checks host and origin                                          | Done                                     |
| T11 | Runaway model cost                                            | 8 steps, 1,024 tokens out and about 12,000 in a step, 2 minutes a message, 10 messages a minute per user; own daily limit | Done                                     |
| T14 | Password guessing                                             | scrypt hashes; 20 attempts a minute per network address; same error for unknown emails                                    | Done                                     |
| T15 | Model throws away the user's cart                             | Genie asks first; code recognises the yes, and the server compares cart id, version and restaurant under a lock           | Done                                     |
| T16 | Model states something false: cart, order, profile, allergens | Text is checked against server data before it is shown; the profile has no tool; allergen promises are rewritten          | Done, for wording that the patterns know |
| T12 | Secrets, dataset or restricted material published             | `npm run hygiene` in CI; dataset is never committed                                                                       | Done                                     |
| T13 | Altered dataset download                                      | SHA-256 check for every file, also when the image is built                                                                | Done                                     |
| T17 | Script injected into the web page                             | Text is never set as HTML; the content policy allows only the page's own scripts and no framing                           | Done                                     |
| T18 | Secrets inside the Docker image                               | `.dockerignore` lets in only named folders; secrets are set at run time                                                   | Done                                     |
| T19 | Voice key leaks, or strangers use up the speech allowance     | The key stays on the server; one-time addresses; signed-in users only; 12 requests a minute; daily limits                 | Done                                     |
| T20 | A misheard word orders something                              | Speech only fills the message box; the user sends it; unclear answers are no yes                                          | Done                                     |

## Remaining risks

- With an ElevenLabs key, recordings and the text of replies go to ElevenLabs. The page says so before the first use.
  Switching off storage there needs an enterprise plan. Addresses and sentences about the profile are not read aloud.
- Visitors together can use up the day's speech allowance. The browser's own speech and typing keep working.
- Chat text and dish data go to the chosen model provider. Google may use free-tier content to improve its products.
  Genie does not send street addresses, coordinates, tokens or email addresses, unless the user types them.

- An external assistant could call `preview_order` and `place_order`, or set `replace_cart`, without asking its user. The server can require
  separate steps, but it cannot prove that a person approved them.
- Rate limits are counted in memory by network address. Behind a proxy, `CLIENT_IP_HEADER` names the header that holds
  the visitor's address. Only its last value is used. If a visitor could set that header, they could avoid the limits.
- Anyone can create test users, so visitors together can use up Genie's model requests for the day. Ordering over MCP
  and REST keeps working.
- Sign-up reveals whether an email already has an account.
- Allergen checks are only as good as the dataset.
- `/api/eval/token` must be open for the competition's tests. The brief describes no credential for it.
- `npm audit` reports 4 moderate findings, all from the old esbuild inside `drizzle-kit`. The issue affects esbuild's
  development server, which this project does not run. The offered fix is a breaking downgrade.
