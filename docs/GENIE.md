# Genie

Genie turns chat messages into calls to Twiggy's MCP tools. It runs on the server; model keys never reach a browser.

## Who decides what

| Decision                                                | Made by                                 |
| ------------------------------------------------------- | --------------------------------------- |
| Which dish to suggest, when to ask, how to word a reply | The model                               |
| Diet, allergies, budget, opening hours, delivery area   | The commerce services                   |
| Whether the user agreed to an order                     | Code, from the user's own message       |
| Whether the user agreed to replace the cart             | Code, from the user's own message       |
| Whether the user agreed to cancel an order              | Code, from the user's own message       |
| The confirmation id                                     | Code; the model never sees it           |
| Items and total in a preview                            | Code, from the server's preview         |
| Limits said in chat ("under 300", "allergic to soy")    | Code; they can only make rules stricter |
| Asking which dish "make it two" means in a new chat     | Code, when the cart is empty            |
| Asking which food an unclear allergy means              | Code, before any tool or model is used  |
| Emptying the whole cart                                 | Code, when the user asks for it         |
| Whether a claim in a reply is true                      | Code, from the server's data            |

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

## Cancelling an order

When the user asks to cancel and the model calls `cancel_order`, code names the order with its restaurant, dishes and total
and asks for a yes. The outcome is `awaiting_cancellation`.

- Only a clear yes in the next message, within 10 minutes, cancels the order. Code then calls the tool, not the model.
- "How do I cancel?" can lead to this question, but never to a cancelled order. "Don't cancel", "why did you cancel?" and
  "cancel the naan from my cart" do not lead to it.
- The server still refuses once the restaurant is cooking.

## Reloads and crashes

A message is answered and stored even if the page is closed or reloaded. Until then `GET /api/genie/conversations/:id`
returns it as `pending_message`, and the page shows it with "Genie is thinking" and asks again every 1.5 seconds.

The conversation is locked for 30 seconds at a time, and the lock is renewed while Genie works. After a crash it is free
again within 30 seconds, and `pending_message.interrupted` is true. The message is not repeated by itself, because it may
already have changed the cart or placed an order. The page says so and offers to edit it.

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
- When the user names a dish, only that dish can be added. Code finds the name in the user's own words, with the menu's real
  names, so it does not matter what the model searched for. "Masala Dosa" is not "Mysore Masala Dosa".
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

## Checking what the model says

The rules above protect orders, but a model can still say something false. So its text is held back, checked, and sent as
one `text` event. A false sentence is taken out and code adds what is true.

| The model says                                               | What code does                                                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| The cart is empty                                            | Reads the cart. If it has dishes, the reply lists them                                                   |
| Something was added or removed                               | Needs a successful tool result in this message. Otherwise the reply shows the real cart                  |
| An order was placed or cancelled                             | Compares it with the latest order                                                                        |
| It changed the profile, or offers to                         | Replaces the reply: only the profile settings (`PATCH /api/profile`) can do that, and the allergies stay |
| A dish is "gluten-free" or "safe"                            | Rewrites it to what the menu lists, "lists no gluten", or "gluten not checked" if the dish is unknown    |
| A dish lacks an allergen that it lists                       | Removes the sentence and names the listed allergens                                                      |
| Peanuts are tree nuts                                        | Removes that part. The two are separate allergens in the data, in the profile and in the filters         |
| The profile blocks a dish that it allows                     | Removes the sentence and says that the dish is not blocked                                               |
| A restaurant "avoids" an allergen, or is a "Jain restaurant" | Rewrites it: the restaurant only has some such dishes                                                    |
| An order above the budget is possible                        | Removes the offer and says that the budget applies                                                       |

Code also adds:

- a note, for users with allergies, that an unlisted allergen may still be present and that cross-contamination is not
  reported;
- that no dish can be verified, when the user's allergy is one that restaurants do not report, such as sesame;
- the user's allergies, when nothing suitable was found and the reply does not name them;
- where to change the profile, when the user asks for that, also above a preview or an answer by code;
- why a dish that the user named is not in the preview or the reply.

"Clear my cart" is done by code through the commerce service, without a model and without a new MCP tool. The trace shows
it as `clear_cart`. If it fails, Genie says so and shows what the cart still holds.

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

| Type                       | Meaning                                                    |
| -------------------------- | ---------------------------------------------------------- |
| `text`                     | The checked reply, in one piece                            |
| `restart`                  | Not sent at present, because unchecked text is never shown |
| `tool_call`, `tool_result` | The visible trace                                          |
| `done`                     | The complete reply, the outcome, provider, tokens and time |
| `error`                    | The message could not be answered                          |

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
- Google's documentation does not confirm the marker used to continue a conversation that another provider started. It
  worked with the real API on 2026-12-25: NVIDIA searched and filled the cart, then Gemini made the preview.

Whether a key is free is decided by the provider's account, not by this code.

Add a provider by writing one adapter for `LlmProvider` in `packages/genie/src/llm`. The agent does not change.

## When a provider fails

With `LLM_PROVIDER=nvidia` and `LLM_FALLBACK_PROVIDER=gemini`, NVIDIA is asked first and Gemini answers while NVIDIA fails.
Nobody has to switch. Without `LLM_FALLBACK_PROVIDER`, Genie never uses another provider.

| What happens                                       | Repeated at the same provider                | Then                                          |
| -------------------------------------------------- | -------------------------------------------- | --------------------------------------------- |
| 429, 5xx, network error, model not available       | Once, after 0.5 to 1 second or `Retry-After` | The other provider                            |
| A `Retry-After` longer than 2 seconds              | No                                           | The other provider; this one rests so long    |
| Timeout                                            | No                                           | The other provider                            |
| Quota used up                                      | No                                           | The other provider; this one rests 10 minutes |
| 401 or 403: the key is wrong                       | No                                           | The same, and an error in the log             |
| 400: the request is refused, or an unusable answer | No                                           | The other provider, for this message only     |

- **Circuit breaker.** After `LLM_BREAKER_FAILURES` failures in a row, a provider is not asked for
  `LLM_BREAKER_RECOVERY_SECONDS`. Then one request tries it. If that fails, the pause doubles, up to 10 minutes.
- **One message, one direction.** A provider that failed is asked again for the same message only if the other one fails too.
  The next message starts with NVIDIA again, unless its circuit is open.
- **Nothing is done twice.** The other provider gets the same conversation with the results of all tools that already ran.
  If it still tries to add a dish that is already in the cart from this message, code refuses. `place_order` is never
  offered to any model, so consent works the same with both.
- **An empty or blocked answer is a failure too.** It has no text and no tool call, or the provider's filter stopped it. The
  other provider is asked, and the log says `bad_response`. It does not count for the circuit breaker.
- **No mixed answers.** Half an answer is thrown away. Text is only sent after it is complete and checked.
- **Both fail.** Genie says so, shows the cart if this message changed it, and "Edit this message" brings the text back.
  Nothing is sent again by itself.

Every model request writes one JSON line to the log: provider, time, repeats, tokens, circuit, kind of error and why another
provider was used. It holds no message, address or key. Every web request writes [a line of its own](API.md#request-log).
`GET /health/genie` shows the totals.

## What a model request holds

- Tool definitions without fields that code sets, and without schema details that the server checks anyway.
- The last 8 turns. Up to 10 older ones become one line each, written by code: the user's words and what was done.
- A lookup that was repeated is sent once. When a request would pass `LLM_INPUT_TOKEN_BUDGET`, old lookups leave first,
  then old turns. Lookups are left out whole and never shortened, so an allergen cannot get lost from a dish that is shown.
- The user's diet, allergies and budget are in every request. The server applies them whatever a model has read.

Gemini's context cache is not used. [Google's prices](https://aistudio.google.com/docs/pricing) list explicit caching as not
available on the free plan, and [implicit caching](https://aistudio.google.com/docs/caching) needs at least 4,096 tokens, more
than the part of a request that stays the same here. Cached tokens are counted if Google reports any.

## Limits of this version

- Consent phrases are a fixed list, and so are the emoji that may stand beside them, such as 👍. An unusual yes
  leads to a new preview, never to an order.
- Claims are found with patterns for English, and for some Hinglish and Hindi. Unusual wording can slip through. So can
  a wrong detail, such as a wrong quantity in a sentence about a dish that was really added. The trace, the preview and
  the allergen note come from code.
- Corrections and notes that code adds, such as the allergen note, are in English in every language.
- How well the model writes Hindi and Hinglish was not measured: the evaluation is in English, with one Hinglish case.
- The reply appears at once and not word by word, because it is checked first.
- Request limits, circuits and totals are counted in memory, so they start again when the server restarts.
- Tokens are estimated from the text before sending, because neither provider's tokenizer runs here. The estimate is meant
  to be a little too high. The log and `done` show the numbers that the provider reported.
