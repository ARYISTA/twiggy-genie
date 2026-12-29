# MCP server

- Endpoint: `/mcp`, Streamable HTTP, stateless. It serves the 2026-07-28 protocol revision and 2025-era clients.
- Authentication: `Authorization: Bearer <token>` on every request. Get a token from
  [`POST /api/eval/token`](../README.md#get-a-test-token), sign-up or login.
- A missing, unknown, expired or revoked token gets HTTP 401.

## Tools

| Tool                 | Input (`?` is optional)                                                                                                                                                                                                       | Output                                                                                                                                                                                                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_restaurants` | `query?`, `city?`, `cuisine?`, `veg_only?`, `jain_only?`, `max_price?`, `min_rating?`, `max_eta_minutes?`, `min_spice?`, `max_spice?`, `exclude_allergens?`, `limit?` (1 to 20)                                               | `deliver_to`, `notice?` (another city: browse only), `total`, `restaurants` with matching dishes, `blocked` with `reasons`, and `problems` (`dish`, `code`, `message`) for programs, `understood` (how the words were read), `no_match` with the reason and `alternatives` when nothing was found |
| `get_menu`           | `restaurant_id` (`R001`)                                                                                                                                                                                                      | `restaurant`, `deliver_to`, `dishes` with `can_order` and `problems`                                                                                                                                                                                                                              |
| `add_to_cart`        | `dish_id` (`D0001`), `quantity?` (0 to 50), `mode?` (`add` or `set`), `replaces_dish_id?` (swaps in one step), `max_total?`, `replace_cart?`, `expected_cart?` (`cart_id`, `version`, `restaurant_id?`), `exclude_allergens?` | The cart                                                                                                                                                                                                                                                                                          |
| `view_cart`          | none                                                                                                                                                                                                                          | `cart_id`, `version`, `restaurant`, `items`, `total`, `budget`, `eta`, `needs_additional_confirmation`, `problems`                                                                                                                                                                                |
| `preview_order`      | `address_id?`, `max_total?`, `exclude_allergens?`                                                                                                                                                                             | `confirmation_id`, `expires_at`, `restaurant`, `items`, `total`, `address`, `eta`, `needs_additional_confirmation`                                                                                                                                                                                |
| `place_order`        | `confirmation_id`                                                                                                                                                                                                             | `result`: `ORDER_PLACED` with `order`, or `ADDITIONAL_CONFIRMATION_REQUIRED` with `message` and a new `preview`                                                                                                                                                                                   |
| `track_order`        | `order_id?` (latest order)                                                                                                                                                                                                    | `order_id`, `status`, `items`, `total`, `address`, `estimated_delivery_at`, `can_cancel`, `history` and more                                                                                                                                                                                      |
| `cancel_order`       | `order_id`                                                                                                                                                                                                                    | The cancelled order                                                                                                                                                                                                                                                                               |
| `get_account`        | none                                                                                                                                                                                                                          | `diet`, `allergens`, `unverifiable_allergens`, `city`, `budget`, `addresses` with `id` (for `preview_order`) and `is_default`, up to 20 `recent_orders` with `order_id`                                                                                                                           |

The exact JSON Schemas come from `tools/list` and are defined in
[`packages/contracts/src/schemas/commerce.ts`](../packages/contracts/src/schemas/commerce.ts). Results are returned as
structured content and repeated as JSON text. `tools/list` leaves out what a client cannot use, such as the limits of
results. It is about 26 KB.

A refusal has `isError: true` and the text `{"error":{"code","message","details"}}`, with the codes listed in
[API.md](API.md#errors). Arguments that do not match the schema are refused by the MCP SDK with its own message.

## Client setup

Claude Code and MCP Inspector commands are in the [README](../README.md#connect-an-ai-assistant).

**Cursor** (`.cursor/mcp.json`), not tested yet:

```json
{
  "mcpServers": {
    "twiggy": { "url": "http://127.0.0.1:3000/mcp", "headers": { "Authorization": "Bearer <token>" } }
  }
}
```

**Claude Desktop** through the `mcp-remote` bridge, not tested yet:

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["mcp-remote", "http://127.0.0.1:3000/mcp", "--header", "Authorization: Bearer <token>"]
    }
  }
}
```

For a public address, add its host name to `ALLOWED_HOSTS`. Otherwise `/mcp` answers 403.

## What has been checked

| Kind                 | Client                                                           | Result                                                                                                          |
| -------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Automated            | MCP SDK v2 client, 2026-07-28 and 2025-era modes, over real HTTP | `tests/integration/mcp.test.ts`, `tests/security/mcp.test.ts`                                                   |
| Automated            | MCP SDK v1 client                                                | `tests/integration/mcp.test.ts`                                                                                 |
| Manual, tool         | MCP Inspector 2.20.0, CLI mode                                   | All eight tools, two refusals and a bad token: [log](evidence/mcp-inspector.txt)                                |
| Manual, AI assistant | Claude Code 2.1.348                                              | Ordered, tracked and cancelled with consent; stopped at the preview without it: [log](evidence/claude-code.txt) |

`get_account` is newer than the two manual checks, which covered the other eight.
The MCP SDK v2 client also passed those eight tools [on the live server](DEPLOYMENT.md#checked-on-2026-12-24).

Not checked: Cursor, Claude Desktop, and the Inspector's web page.

## Limits

- There is no OAuth. Clients that can only sign in through OAuth cannot connect.
- The server cannot prove that an external assistant asked its user. It can only require a preview first, and a second
  confirmation above ₹2,000.
