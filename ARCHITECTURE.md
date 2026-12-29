# Architecture

One server holds the web page, REST API, MCP server and Genie.

```text
External assistants ──┐
                      ├─ Streamable HTTP ─► /mcp ──┐
Genie agent (server) ─┘                            ├─► commerce services ─► PostgreSQL
Web app and API clients ───────────────► /api/* ───┘   (all rules live here)
```

## Decisions

| Decision                                               | Reason                                                                                                  |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| One Node.js process with modules                       | Simple to run and deploy; no queue, cache server or extra service                                       |
| Rules only in `packages/commerce`                      | REST, MCP and Genie cannot apply different rules                                                        |
| Genie uses the MCP endpoint with the user's token      | It gets the same contract and limits as Claude or Cursor. Requests go to the handler inside the process |
| Two model providers behind one interface               | Free quotas differ and models disappear; the agent does not know which one answers                      |
| PostgreSQL with Drizzle                                | Row locks and constraints protect orders during concurrent requests                                     |
| MCP TypeScript SDK v2, stateless                       | Serves the 2026-07-28 revision and 2025-era clients from one endpoint. Proven in `tests/compatibility`  |
| TypeScript run directly by Node.js 24                  | No server build step                                                                                    |
| Web page without a framework or build                  | One screen; the server sends the files as they are, with a policy that allows only its own scripts      |
| New database connections are retried, statements never | A free database sleeps. Repeating a statement could repeat an order                                     |

## Modules

| Path                 | Role                                                                               | State |
| -------------------- | ---------------------------------------------------------------------------------- | ----- |
| `packages/contracts` | Zod schemas and error codes shared by REST and MCP                                 | Done  |
| `packages/commerce`  | All rules: accounts, search, policy, pricing, ETA, cart, quotes, orders, simulator | Done  |
| `apps/server`        | Hono: `/api`, `/mcp` and `/api/genie`                                              | Done  |
| `packages/genie`     | Agent, model providers, consent and conversations                                  | Done  |
| `apps/web`           | The web app: plain HTML, CSS and JavaScript modules                                | Done  |
| `evals`              | Test set, grader and runner                                                        | Done  |

## MCP requests

1. The host and origin are checked, which stops DNS rebinding from a web page.
2. The bearer token is looked up on **every** request. The user id comes from that database row; no tool accepts one.
3. The request gets its own MCP server object holding that user id, so no session or user state is shared.
4. The SDK checks the arguments against the shared Zod schema. Unknown fields, such as `user_id`, are refused.
5. The tool calls one function in `packages/commerce`. Files in `apps/server/src/mcp/tools` contain no rules.

Refusals are tool results with `isError: true` and the same error body as REST, so a model can read the reason.

## Order safety

1. Every change to a user's profile, cart, quotes or orders first locks that user's row, so their requests run one at a
   time.
2. `preview_order` checks the live cart against every rule and stores a quote. The quote id is the confirmation id.
3. `place_order` checks owner, state, expiry and cart version, then applies every rule again to live data and compares
   items, prices and address with the quote.
4. It creates the order, marks the quote consumed and closes the cart in one transaction, or changes nothing.

Viewing, previewing and placing share one function, `evaluateCart`, so a rule cannot be missing from one step.

Above ₹2,000, the first `place_order` creates no order. It uses up the first confirmation id and returns a second one,
which a separate `place_order` call must use.

Order status is worked out from the clock when an order is read, and each step is stored once. There is no background
job.

_Also enforced by the database, whatever the service code does:_

| Rule                                                        | Constraint                                        |
| ----------------------------------------------------------- | ------------------------------------------------- |
| One order per confirmation                                  | `orders.quote_id` unique                          |
| No cross-user quote, cart or address                        | Composite foreign keys that include `user_id`     |
| Totals above ₹2,000 use the two-step stages                 | `quotes_high_value_stage`                         |
| A final confirmation follows exactly one first confirmation | `quotes_final_has_parent`, `quotes_parent_unique` |
| One active cart per user                                    | Partial unique index                              |
| No dish without allergen data                               | `dishes.allergens` is not null and has no default |

The database does not stop an order from pointing at a `high_value_first` quote. `placeOrder` does, and
`tests/security` covers it.

## Genie

The model chooses tools and words. Code decides everything else. Details: [docs/GENIE.md](docs/GENIE.md).

- The model is never offered `place_order` and never sees a confirmation id.
- A preview can be confirmed only by the very next message, and only if the whole message says yes.
- Providers return requests for tools but never run them, so a retry or a switch cannot repeat an action.

## Web app

- There is no framework and no build step. `api.js` calls the REST API, `app.js` picks the page from the address
  (`#/genie`, `#/shops`, `#/orders`), and each page has its own module. None of them decides what may be ordered.
- The modules never import each other in a circle, which a test checks. What several pages need is in `nav.js`, `face.js`,
  `state.js` and `ui.js`. `state.js` also holds the few functions that a lower module must call in a higher one.
- The server compresses every text file of the page once, when it starts, with Brotli and gzip.
- Restaurants and menus come from the REST routes that also serve other clients. The server filters them by diet and
  allergies, and gives the reason for each dish that a menu lists as not available.
- Every picture is drawn in code by `art.js`: food, shops, Genie and the courier. There are no image files to license.
- The order picture follows the status from the server. The courier moves only when the status changes, and its place on
  the street stands for that status. It is not a map position.
- "Speed up delivery" stores a speed, the time of the change and the simulated minutes until then with the order. The one
  timeline in `timeline.ts` continues from there, so no status is left out and a restart changes nothing. "Skip to" moves the simulated minutes to the start of the next status. The page asks for
  the orders every 5 seconds and when a stage ends. Its bar and countdown move in between; the status never does.
- `#/` is the home page, also for signed-in users. It has its own container beside the app, which stays in place behind
  it, so a running answer or an order is not disturbed. `header.js` holds the logo link and the sound control.
  Visitors can try the app, log in or sign up there. Its MCP section shows the addresses of the server that sent the page,
  so the commands to copy are right on every host. A test compares the tool names with the server's own list.
- On a phone the chat fills the screen, and a back button replaces the tabs. `fit` in `app.js` follows `visualViewport`,
  because some browsers lay the keyboard over the page. The header and the message box then stay in the visible part, and
  only the messages scroll.
- `mascot.js` shows Twiggy in one of ten poses, which `art.js` draws once and keeps. The pose follows real events, such as
  the tool that Genie is calling. Celebrations start only after the server has confirmed the order or the new status.
- `sound.js` is the only file that plays sound. It makes the ten effects with Web Audio, so there are no sound files. It
  is muted at first, starts after a click or key press, and remembers the choice in `localStorage`. A sound that fails is
  ignored. Two effects never play over each other.
- Voice is another way to fill the message box. A transcript is never sent by itself, so the server sees a normal message
  and decides alone what a "yes" confirms. Only the last event's complete reply is read aloud, without tool steps,
  addresses or sentences about the profile. The microphone closes after Done, a long pause or 90 seconds, and when the user
  leaves the chat, the tab or the session. `voice.js` is the button, the strip above the message box, the speaker beside
  each reply and the voice settings, which `header.js` shows in the sound menu. Only one reply is read at a time.
  - With an ElevenLabs key, `ears.js` records and streams the sound to ElevenLabs over a WebSocket. Its address comes from
    `/api/voice/listen` and works once, so the key stays on the server. The page keeps every closed segment. If the
    connection breaks, the recording goes through `/api/voice/transcribe` instead. `player.js` plays `/api/voice/speak`
    while it is still being made.
  - Without a key, or after a refusal, `speech.js` uses the browser's own functions.
- `apps/server/src/voice/elevenlabs.ts` is the only code that talks to ElevenLabs.
- `packages/genie/src/agent.ts` answers one message in four steps, each in `turn/`: read the message (`context.ts`), answer
  without the model if code can (`without-model.ts`), look up a restaurant that the user names (`named-restaurant.ts`), and
  otherwise let the model work (`with-model.ts`). `cart-editor.ts` checks its cart changes, `reply-checks.ts` checks what it
  says, and every turn ends in `endings.ts`.
- `packages/genie/src/roman.js` writes Devanagari in English letters. Genie's checks use it on the server, and the page uses
  the same file, so the user reads what the checks read.
- `style.css` starts with the design tokens. `stage.js` holds all motion. It uses Motion's 5 kB (gzipped) browser build,
  and shows still pictures to people who asked their system for less motion.
- Cart changes send the cart id and version that the user sees, so an outdated page cannot change a newer cart.
- The buttons under a question send the same words as typing them. Code on the server decides what they confirm.
- "Review order" uses the same preview, confirmation id and second step above ₹2,000 as every other client.
- A message or an order is never sent again by itself after a lost connection. The page says so and reloads the orders.
- At the start, `connect.js` asks `/health/ready` until the server can take orders. After half a second a waiting screen
  shows the state. The pauses grow from 1 to 8 seconds, and it stops after 2 minutes with "Try again".
- A signed-in user can type on that screen. The text waits in the chat box, and the user sends it.
- Sending empties the chat box at once. A word that a phone's keyboard still holds is finished first, or the keyboard would
  write it into the empty box again. A message comes back into the box only if Genie cannot have read it. Otherwise
  "Edit this message" offers it.
- After 4 quiet minutes the page asks `/health/ready` before it sends a message, so a sleeping server gets it once.
- The fonts and Motion are served by this server. The page loads nothing from other sites.
- Text is always set as text, never as HTML. The token is in `sessionStorage` and ends with the tab.

## Model providers and saved work

- `router.ts` in `packages/genie/src/llm` chooses the provider for each model request. The agent asks it as if it were one
  provider and runs every tool itself, so a change of provider never runs a tool again. Details: [GENIE.md](docs/GENIE.md#when-a-provider-fails).
- `catalog/cache.ts` in `packages/commerce` keeps catalogue rows in memory, by city and query. They are the same for
  everyone: diet, allergies, budget and address are applied afterwards, for each request. Every use first asks the database
  whether a restaurant or dish has changed. Carts, previews and orders never read from it.

## Start and failures

`scripts/start.ts` checks the settings, applies migrations, loads the catalogue and starts the server. Opening a
database connection is tried up to four times. A statement or transaction that was cut off fails and is not repeated.
