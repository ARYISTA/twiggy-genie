# REST API

JSON over HTTP. The request and response shapes are Zod schemas in
[`packages/contracts/src/schemas/commerce.ts`](../packages/contracts/src/schemas/commerce.ts), and the MCP tools use the
same ones. Unknown fields are rejected. Money is in whole rupees.

Every route except `/health` and those below it, `/api/options`, sign-up, login and `/api/eval/token` needs `Authorization: Bearer <token>`. Tokens last 7 days.

| Method and path                 | Input                                                                                                                                                                       | Success                                                                                                                                                       |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                   |                                                                                                                                                                             | 200 `ok`, or the same 503 as `/health/ready`                                                                                                                  |
| `GET /health/live`              |                                                                                                                                                                             | 200 if the process answers; never uses the database                                                                                                           |
| `GET /health/ready`             |                                                                                                                                                                             | 200 `ready`, or 503 `starting` with `waiting_for`: `database` or `catalogue`                                                                                  |
| `GET /health/genie`             |                                                                                                                                                                             | 200, the provider in use, circuit state, errors, tokens and time of each provider, and cache hits; counted in memory since the start; never uses the database |
| `GET /api/options`              |                                                                                                                                                                             | 200, diets, allergens and cities for a form, and whether Genie is on                                                                                          |
| `POST /api/auth/signup`         | `email`, `password` (10 or more characters), `diet`, `allergens`, `city`, optional `budget`, `address`                                                                      | 201, token                                                                                                                                                    |
| `POST /api/auth/login`          | `email`, `password`                                                                                                                                                         | 200, token                                                                                                                                                    |
| `POST /api/eval/token`          | `diet`, `allergens`, `city`, optional `budget`                                                                                                                              | 200, only `token`, for a new user                                                                                                                             |
| `POST /api/auth/logout`         |                                                                                                                                                                             | 204                                                                                                                                                           |
| `GET /api/profile`              |                                                                                                                                                                             | 200, profile with addresses                                                                                                                                   |
| `PATCH /api/profile`            | Any of `diet`, `allergens`, `city`, `budget` (`null` removes it)                                                                                                            | 200, profile                                                                                                                                                  |
| `POST /api/profile/addresses`   | `label`, `line`, `city`, `lat`, `lng`                                                                                                                                       | 201, the new default address                                                                                                                                  |
| `GET /api/restaurants`          | `query`, `city`, `cuisine`, `veg_only`, `jain_only`, `max_price`, `min_rating`, `max_eta_minutes`, `min_spice`, `max_spice`, `exclude_allergens` (comma-separated), `limit` | 200, matches and blocked dishes                                                                                                                               |
| `GET /api/restaurants/:id/menu` |                                                                                                                                                                             | 200, dishes with `can_order` and reasons                                                                                                                      |
| `GET /api/cart`                 |                                                                                                                                                                             | 200, cart with problems                                                                                                                                       |
| `POST /api/cart/items`          | `dish_id`, `quantity`, `mode` (`add` or `set`), `replaces_dish_id`, `max_total`, `replace_cart`, `expected_cart`, `exclude_allergens`                                       | 200, cart                                                                                                                                                     |
| `DELETE /api/cart`              |                                                                                                                                                                             | 200, empty cart                                                                                                                                               |
| `POST /api/orders/preview`      | Optional `address_id`, `max_total`, `exclude_allergens`                                                                                                                     | 200, `confirmation_id` and summary                                                                                                                            |
| `POST /api/orders`              | `confirmation_id`                                                                                                                                                           | 201 `ORDER_PLACED`, or 200 `ADDITIONAL_CONFIRMATION_REQUIRED` with no order                                                                                   |
| `GET /api/orders`               |                                                                                                                                                                             | 200, the 20 latest orders, each with `demo`: speed and current stage                                                                                          |
| `GET /api/orders/:id`           |                                                                                                                                                                             | 200, order with status history                                                                                                                                |
| `POST /api/orders/:id/speed`    | `speed`: 1, 2 or 5                                                                                                                                                          | 200, order with `demo`. Speeds up the simulator only, never the ETA                                                                                           |
| `POST /api/orders/:id/skip`     | `from`: the status the user sees                                                                                                                                            | 200, order in its next status; unchanged if it has already left `from`                                                                                        |
| `POST /api/orders/:id/cancel`   |                                                                                                                                                                             | 200, cancelled order                                                                                                                                          |

The same server sends the web app at `/`.

## Genie

| Method and path                              | Input                               | Success                                                                                                                               |
| -------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/genie/conversations`              |                                     | 201, `conversation_id`                                                                                                                |
| `GET /api/genie/conversations/:id`           |                                     | 200, turns with their tool calls, `awaiting_confirmation`, `awaiting_cart_replacement`, `awaiting_cancellation` and `pending_message` |
| `POST /api/genie/conversations/:id/messages` | `text`                              | 200, server-sent events; see [GENIE.md](GENIE.md#events)                                                                              |
| `POST /api/voice/listen`                     | `tongue`                            | 200, a one-time WebSocket address for one recording                                                                                   |
| `POST /api/voice/transcribe?tongue=`         | 16-bit samples, 16 kHz, one channel | 200, `text`                                                                                                                           |
| `POST /api/voice/speak`                      | `text`                              | 200, a stream of 16-bit samples, 24 kHz, one channel                                                                                  |

## Errors

```json
{ "error": { "code": "OVER_BUDGET", "message": "The total is ₹686, ...", "details": {} } }
```

`code` is stable. `details.problems` lists every rule that failed, not only the first.

| Status | Codes                                                                                                                                                                                                                       |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `VALIDATION_FAILED`                                                                                                                                                                                                         |
| 401    | `UNAUTHENTICATED`                                                                                                                                                                                                           |
| 404    | `NOT_FOUND`, also used for things that belong to someone else                                                                                                                                                               |
| 409    | `EMAIL_TAKEN`, `CART_HAS_OTHER_RESTAURANT`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_USED`, `CONFIRMATION_REPLACED`, `CART_CHANGED`, `PRICE_CHANGED`, `ORDER_NOT_CANCELLABLE`, `ORDER_FINISHED`, `CONVERSATION_BUSY`           |
| 422    | `CART_EMPTY`, `RESTAURANT_CLOSED`, `OUT_OF_DELIVERY_AREA`, `DIET_BLOCKED`, `ALLERGEN_BLOCKED`, `ALLERGEN_UNVERIFIABLE`, `OVER_BUDGET`, `QUANTITY_LIMIT`, `ADDRESS_REQUIRED`, `ADDRESS_OUTSIDE_CITY`, `CONFIRMATION_INVALID` |
| 429    | `RATE_LIMITED`                                                                                                                                                                                                              |
| 503    | `GENIE_UNAVAILABLE`: no model is configured                                                                                                                                                                                 |

## Request log

The server writes one JSON line for every request, when its answer begins:
`{"event":"request","method":"GET","path":"/api/cart","status":200,"ms":12}`. The line holds no query, body, header or
address. Successful `/health/live` checks are left out.

## A complete order

With the server running and `curl` and `jq` installed:

```bash
API=http://127.0.0.1:3000/api
TOKEN=$(curl -s $API/auth/signup -d '{
  "email": "you@example.com", "password": "a long password", "diet": "veg", "allergens": ["peanut"],
  "city": "Bengaluru", "budget": 800,
  "address": { "label": "Home", "line": "MG Road", "city": "Bengaluru", "lat": 12.975, "lng": 77.606 }
}' | jq -r .token)
AUTH="Authorization: Bearer $TOKEN"

curl -s -H "$AUTH" "$API/restaurants?min_spice=4&max_price=300" | jq
curl -s -H "$AUTH" $API/cart/items -d '{ "dish_id": "D0001", "quantity": 2 }' | jq
ID=$(curl -s -H "$AUTH" -X POST $API/orders/preview | jq -r .confirmation_id)
curl -s -H "$AUTH" $API/orders -d "{ \"confirmation_id\": \"$ID\" }" | jq
```
