# Genie

Genie turns chat messages into calls to Twiggy's MCP tools. It runs on the server; model keys never reach a browser.

## Who decides what

| Decision                                                | Made by                                 |
| ------------------------------------------------------- | --------------------------------------- |
| Which dish to suggest, when to ask, how to word a reply | The model                               |
| Diet, allergies, budget, opening hours, delivery area   | The commerce services                   |
| Whether the user agreed to an order                     | Code, from the user's own message       |
| Whether the user agreed to replace the cart             | Code, from the user's own message       |
| The confirmation id                                     | Code; the model never sees it           |
| Items and total in a preview                            | Code, from the server's preview         |
| Limits said in chat ("under 300", "allergic to soy")    | Code; they can only make rules stricter |

`place_order` is not offered to the model. After a preview, a message such as "yes" makes the server call it once through
MCP, without asking a model. "Yes, but make it two" is not consent: it changes the cart and leads to a new preview.
Above ₹2,000 a second yes is needed. If the answer to `place_order` is lost, Genie says so and does not try again.

## Replacing a cart

A cart holds one restaurant. When the model adds a dish from another one, code asks the user, in its own words, whether
to replace the cart. The outcome is `awaiting_cart_replacement`.

- Only a clear yes in the next message counts. "Yes, but make it two" and "yes, place the order" do not.
- The question is stored in the user's conversation with the cart's id, its version, the new restaurant and the dish. It
  expires after 10 minutes. The server refuses the change if the cart is different by then.
- The yes replaces the cart and shows a preview. The order needs its own yes.
- The model does not know the arguments `replace_cart` and `expected_cart`; they are dropped if it sends them.
- The model cannot empty the cart first to avoid the question. The last dish stays until a new one is in the cart or the
  turn ends, and it is removed only if the user's message asks for a removal or swap.

## When a search leads nowhere

A model that gets empty results tends to keep guessing. Code limits that for each message:

- An empty search says why: unknown name, other cities only, closed, blocked by diet or allergies, or filters that are too
  strict, with the nearest price or time. Diet, allergies and limits are never relaxed.
- Words such as "jain", "gluten free", "no peanuts" and "spicy" in a search become filters. They are never looked up as a
  name, and they only add to the profile.
- A repeated search is not run. After 3 empty or repeated lookups, or 6 lookups in all, the model loses the search tools
  and must act or answer. If it still insists, code answers with the reasons.
- A search stays in the delivery city, whatever city the model sends. It leaves it only when the user's message names another
  city. Those results are marked as browse only, reach the model without dish ids, and code tells the user that nothing
  from there can be ordered.
- "Something nice" gets a question without a model call.
- A restaurant that the user names is looked up by code. If it does not exist, is closed or is in another city, code says
  so. Nothing from another restaurant can be added in that message.
- A dish is refused when the user asked for another one, for Jain or spicy food, or for a faster delivery. Its own name or
  cuisine must match the request. The name of its restaurant does not count: "Biryani Express 93" sells kathi rolls.
- When a dish is not available, search lists up to three alternatives that share the most words with it and can be ordered
  now. If no dish shares a word, there are none. The user must choose one before it can be added.
  "The first one" can only mean a dish from the last offer.

These rules read simple wording in English and Hinglish. Answers written by code are in English.

## Swapping a dish

A swap is one operation on the server: `add_to_cart` with `replaces_dish_id`. It checks the new dish, keeps the old
quantity unless the user gives one, leaves other dishes alone, and undoes everything if any check or the budget fails.
When the user asks for a swap and the model only adds the new dish, code finds the old one. If that is not clear, the
user is asked. A swapped cart is always shown as a preview. From another restaurant, the question above comes first.

## Try it

```bash
API=http://127.0.0.1:3000/api
TOKEN=$(curl -s $API/eval/token -d '{ "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru" }' | jq -r .token)
AUTH="Authorization: Bearer $TOKEN"
CHAT=$(curl -s -X POST -H "$AUTH" $API/genie/conversations | jq -r .conversation_id)

curl -sN -H "$AUTH" $API/genie/conversations/$CHAT/messages -d '{ "text": "a spicy dosa under 350" }'
curl -sN -H "$AUTH" $API/genie/conversations/$CHAT/messages -d '{ "text": "yes" }'
```

## Events

Each `data:` line is one JSON object, defined in
[`packages/contracts/src/schemas/genie.ts`](../packages/contracts/src/schemas/genie.ts).

| Type                       | Meaning                                                              |
| -------------------------- | -------------------------------------------------------------------- |
| `text`                     | More of the reply                                                    |
| `restart`                  | Drop the text since the last tool call; the model is answering again |
| `tool_call`, `tool_result` | The visible trace                                                    |
| `done`                     | The complete reply, the outcome, tokens and time                     |
| `error`                    | The message could not be answered                                    |

## Model providers

|                        | NVIDIA                                  | Gemini                  |
| ---------------------- | --------------------------------------- | ----------------------- |
| Model                  | `nvidia/nemotron-3.5-lightning-30b-a3b` | `gemini-3.5-flash-lite` |
| Interface              | OpenAI-compatible chat completions      | `streamGenerateContent` |
| Adapter tested against | A local stub                            | A local stub            |
| Called for real        | Smoke test, 2026-12-23                  | Smoke test, 2026-12-23  |

**Default: NVIDIA.** The project prefers it as long as it passes every safety and functionality check, and it passed the
[smoke test](EVALUATION.md#smoke-test-results). Gemini passed too. The full evaluation will confirm or change this.

About the real APIs:

- NVIDIA's API reference does not list a `tools` field, but tool calling worked in the smoke test.
- Google's documentation does not confirm the marker used to continue a conversation that another provider started. This is still untested with the real API.

Limits: a request may take 45 seconds and is repeated once after a temporary error. Without `LLM_FALLBACK_PROVIDER`, Genie
never uses another provider. Whether a key is free is decided by the provider's account, not by this code.

Add a provider by writing one adapter for `LlmProvider` in `packages/genie/src/llm`. The agent does not change.

## Limits of this version

- Consent phrases are a fixed list. An unusual yes leads to a new preview, never to an order.
- The model may still word something badly, such as claiming more than it did. The trace and the preview come from code.
- Request limits are counted in memory, so they start again when the server restarts.
