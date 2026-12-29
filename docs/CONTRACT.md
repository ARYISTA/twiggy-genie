# Competition contract

Taken from the Round 2 brief and the dataset README. **Fixed** items come from those sources. **Our choice** items
fill gaps and may change.

## `POST /api/eval/token`

Fixed:

```jsonc
// request
{ "diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": [], "city": "...", "budget": 500 }
// response
{ "token": "..." }
```

- Every call creates a fresh user with that profile.
- The token works as the bearer token on `/mcp`.

Our choice:

- The response is HTTP 200 and holds only `token`.
- `budget` may be left out, because 39 of the 40 sample profiles have none.
- An unknown city or diet returns HTTP 400.
- An allergen the dataset does not record is accepted, then handled as described in [A5](ASSUMPTIONS.md).
- The user gets a default address, described in [A2](ASSUMPTIONS.md).

## MCP tools

Endpoint: `/mcp`, Streamable HTTP, one bearer token per user. Fixed tool names:

| Tool                 | Fixed requirement                                                   | Our choice                                                                                 |
| -------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `search_restaurants` | Filters: cuisine, veg, price, rating, delivery ETA                  | Returns matching dishes with each restaurant                                               |
| `get_menu`           | Works on `R001`                                                     | Marks dishes that the user's profile blocks                                                |
| `add_to_cart`        | Works with `D0001`; never adds a dish that breaks diet or allergens | `mode: add` (default) raises the quantity; `mode: set` replaces it, and 0 removes the dish |
| `view_cart`          |                                                                     | Returns total and cart version                                                             |
| `preview_order`      | Returns a confirmation id                                           | Optional `max_total` can only tighten the limit                                            |
| `place_order`        | Needs a valid, unexpired confirmation id from `preview_order`       | Two steps above ₹2,000                                                                     |
| `track_order`        | PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED        | `order_id` is optional: the latest order is used                                           |
| `cancel_order`       |                                                                     | Allowed in PLACED and ACCEPTED                                                             |

One more tool is our choice: `get_account` reads the user's addresses, limits and recent orders. The brief names none for
that, and without it no client could know an `address_id`.

Details and client setup: [MCP.md](MCP.md). All tools have typed input and output schemas. No tool accepts a user id: identity comes only from the token.

## Mandatory requirements

| Id  | Requirement                                                                                             | Phase  |
| --- | ------------------------------------------------------------------------------------------------------- | ------ |
| M1  | Sign-up, login, profile (address, diet, allergens, default budget); carts and orders belong to one user | 2      |
| M2  | Search filters, menus, carts, order lifecycle simulator; closed restaurants refuse orders               | 2      |
| M3  | Eight MCP tools with schemas and auth, working in a real MCP client                                     | 3      |
| M4  | Multi-turn agent; one clarifying question when unclear; preview, then wait for "yes"                    | 4      |
| M5  | Allergen, diet, ₹2,000 and injection guardrails in code                                                 | 2 to 4 |
| M6  | Evaluation script reporting success, violations, tool calls, latency and cost                           | 6      |

Submission: a public GitHub repository created after the brief unlocked, a deployment, a README that explains how to
get a test token, and ARCHITECTURE.md.
