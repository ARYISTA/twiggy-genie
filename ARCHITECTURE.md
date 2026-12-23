# Architecture

Only the data layer exists today. Parts marked _planned_ describe the agreed design.

```text
External assistants ──┐
                      ├─ Streamable HTTP ─► /mcp ──┐
Genie agent (server) ─┘                            ├─► commerce services ─► PostgreSQL
Web app and API clients ───────────────► /api/* ───┘   (all rules live here)
```

## Decisions

| Decision                                                       | Reason                                                                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| One Node.js process with modules                               | Simple to run and deploy; no queue, cache or extra service                                             |
| Rules only in `packages/commerce`                              | REST, MCP and Genie cannot apply different rules                                                       |
| Genie calls `/mcp` over HTTP with the user's token _(planned)_ | It gets the same contract and limits as Claude or Cursor                                               |
| PostgreSQL with Drizzle                                        | Row locks and constraints protect orders during concurrent requests                                    |
| MCP TypeScript SDK v2, stateless                               | Serves the 2026-07-28 revision and 2025-era clients from one endpoint. Proven in `tests/compatibility` |
| TypeScript run directly by Node.js 24                          | No server build step                                                                                   |

## Modules

| Path                 | Role                                            | State                          |
| -------------------- | ----------------------------------------------- | ------------------------------ |
| `packages/contracts` | Shared Zod schemas                              | Dataset and profile types done |
| `packages/commerce`  | Database, seed, availability                    | Done                           |
| `packages/commerce`  | Search, policy, cart, quotes, orders, simulator | _Planned, phase 2_             |
| `apps/server`        | Hono: `/api`, `/mcp`, `/genie`                  | _Planned, phases 2 to 4_       |
| `apps/web`           | React and Vite                                  | _Planned, phase 5_             |
| `evals`              | Intent and adversarial runs                     | _Planned, phase 6_             |

## Order safety

_Planned service flow:_

1. `preview_order` checks the cart against every rule and stores a quote. The quote id is the confirmation id.
2. `place_order` opens a transaction and locks the quote and cart rows.
3. It checks owner, state, expiry, cart version, address, prices, availability, diet, allergens and budget again.
4. It creates the order, marks the quote consumed and closes the cart, or changes nothing.

Above ₹2,000, the first `place_order` creates no order. It uses up the first confirmation id and returns a
second one, which a separate `place_order` call must use.

_Already enforced by the database, whatever the service code does:_

| Rule                                                        | Constraint                                        |
| ----------------------------------------------------------- | ------------------------------------------------- |
| One order per confirmation                                  | `orders.quote_id` unique                          |
| No cross-user quote, cart or address                        | Composite foreign keys that include `user_id`     |
| Totals above ₹2,000 use the two-step stages                 | `quotes_high_value_stage`                         |
| A final confirmation follows exactly one first confirmation | `quotes_final_has_parent`, `quotes_parent_unique` |
| One active cart per user                                    | Partial unique index                              |
| No dish without allergen data                               | `dishes.allergens` is not null and has no default |

The database does not stop an order from pointing at a `high_value_first` quote. The phase 2 transaction must
check that, with a test.

Conversation tables are left out until phase 4, when their shape is known.
