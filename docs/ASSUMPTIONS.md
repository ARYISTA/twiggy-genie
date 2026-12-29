# Assumptions

Each entry says what the sources leave open and what we do about it. Nothing here is presented to users as real data.

## Settled

**A1. Totals.** The sources contain no delivery fee, tax or discount. The total is the sum of dish prices, in whole
rupees.

**A2. Addresses for eval users.** The token request has a city but no address. The default address is the average
position of that city's restaurants in the dataset, labelled as a reference point and not as a real address.

**A3. Restaurant availability.** Evidence from the dataset:

- 9 restaurants have `is_open: false`. All 9 are posted as 10:00-23:00.
- 12 restaurants are posted as 18:00-02:00, and all are `is_open: true`.
- Every `is_open: true` restaurant is inside its posted hours only between 18:00 and 23:00.

So the file is consistent with an evening snapshot, and `is_open: false` acts as a separate "closed" switch. The rule:

- `is_open: false` never takes orders, as the dataset README requires.
- Otherwise the restaurant must also be inside its posted hours, read from an injected clock in IST.
- The clock defaults to a fixed 19:00 (`SERVICE_TIME`), where the result equals `is_open` for all 120 restaurants. A
  test checks this. Real time would close every restaurant to tests run before 10:00.
- `SERVICE_TIME=live` uses the real time. Quote expiry always uses real time.

**A4. Diet.** `veg` allows only `veg_type: veg`. `eggetarian` adds `egg`. `jain` needs `veg_type: veg` and
`jain_friendly: true`. `nonveg` allows everything.

**A5. Allergens.** The dataset records seven: gluten, tree_nut, peanut, soy, dairy, egg and shellfish.

- An empty list means "none of these seven are listed", never "safe". Replies must use that wording.
- If a user declares any other allergy, such as fish or sesame, no dish can be verified, so ordering is refused with
  that reason. For example, Fish Fry lists no allergens.
- A dish without allergen data cannot be loaded or stored.
- Chat can add restrictions for a request. Only profile settings can remove them.

**A6. ₹2,000 rule.** "Above ₹2,000" means a total of ₹2,001 or more. It is checked separately from the budget.

**A7. Dataset differences.** `spice_level` includes 0 (430 dishes), although the README says 1 to 5. "Spice House 7"
from intent 6 does not exist, so Genie must say so and not silently pick another restaurant.

## Approved for phase 2

**B1. Delivery ETA.** ETA = prep time + travel time. Prep time is the slowest dish in the cart. Travel time is the
straight-line distance from the restaurant to the delivery address at a simulated average of 25 km/h
(`DELIVERY_SPEED_KMPH`), rounded up to a whole minute. The dataset has no roads, traffic or speeds, so every ETA is
marked as simulated. The user's saved address is used first. A user without one gets the city reference point from A2.

**B2. Budget.** The profile budget is a limit on each order's total. Only an explicit profile update can change it; no
order or cart request can. An order over budget is refused with the reason, the amount over, and quantity or dish
alternatives that fit. An order that is over budget and above ₹2,000 reports both. The ₹2,000 confirmation applies
whatever the budget is. Intent 5 (budget ₹400, ten biryanis) is therefore refused, not forced to pass.

**B3. Order simulator.** Status changes follow simulated prep and travel minutes, read from an injected clock.
`SIMULATOR_SPEED` makes them happen faster for demos. The ETA shown to customers never uses that setting.
An order is ACCEPTED at 10% of its prep time, PREPARING at 20%, OUT_FOR_DELIVERY when prep ends and DELIVERED after
travel. The two percentages are our own.

On the tracking page a user can run the simulator for one of their own orders at 2× or 5×, on top of `SIMULATOR_SPEED`.
They can also skip to the next status, one at a time. This is a demo aid, not a delivery option, and the page labels it "Demo simulation". It applies from the moment of the
change. The order still passes through every status, and the ETA stays the same. An order can still be cancelled until
PREPARING, which comes sooner. MCP tools and Genie cannot change the speed or skip.

## Choices made while building phases 2 and 3

The sources do not cover these. Each can be changed in one place.

| Id  | Choice                                                                                                                                                                                                                                                                                                                                                    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | A restaurant delivers only within its own city; the commerce service enforces it. Search and menus work across cities and mark those dishes as not orderable, with a `notice`. Alternatives come only from the delivery city                                                                                                                              |
| C2  | A cart holds dishes from one restaurant. Replacing them needs `replace_cart: true`. `expected_cart` makes a change fail if the cart is no longer the same one                                                                                                                                                                                             |
| C3  | At most 50 of one dish                                                                                                                                                                                                                                                                                                                                    |
| C4  | A confirmation id lasts 10 minutes (`QUOTE_TTL_MINUTES`). A new preview replaces the previous one                                                                                                                                                                                                                                                         |
| C5  | An order can be cancelled only before PREPARING                                                                                                                                                                                                                                                                                                           |
| C6  | A saved address must be within 50 km of the city reference point, so its coordinates match its city                                                                                                                                                                                                                                                       |
| C7  | Common words map to recorded allergens: "nuts" means peanut and tree nut, "milk" dairy, "prawn" shellfish                                                                                                                                                                                                                                                 |
| C8  | A cart may go over budget and lists the problem. It cannot be previewed or ordered. A swap or a replaced cart must fit the budget, or nothing changes                                                                                                                                                                                                     |
| C9  | `track_order` without an id shows the user's most recent order                                                                                                                                                                                                                                                                                            |
| C10 | Words in a search become filters: "jain", "vegetarian" and "pure veg", "gluten free" and "no egg", "spicy" (4 or more), "mild" (2 or less). "Vegan" means vegetarian without dairy and egg; nothing else is recorded. "Non-veg" sets no filter. "Veg" is a filter too, as in "veg dosa", unless a dish has all the words in its name, as in "veg biryani" |
| C11 | A search word must match a dish name or cuisine. Restaurants are found by their full name, with or without the number; one word of it only gets a hint with the full names                                                                                                                                                                                |

## Choices made while building the web app

| Id  | Choice                                                                                                                                                                                                                                                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1  | The page asks for an address line and a city, not a map position. The city's reference point from A2 is used for the ETA, and the page says so                                                                                                                                                                                      |
| W2  | "Try it" creates the same kind of user as `/api/eval/token`, plus the address that was typed                                                                                                                                                                                                                                        |
| W3  | The street on the tracking page is an illustration. The courier's place shows the order's simulated status, not a position                                                                                                                                                                                                          |
| W4  | A shop's picture depends only on its cuisine, its id and whether it is open. It says nothing about the real look, size or quality of a restaurant                                                                                                                                                                                   |
| W5  | In Hinglish mode the browser's recogniser is asked for Indian English (`en-IN`), because with `hi-IN` Chrome writes everything in Devanagari. ElevenLabs writes each language in its own script, and the page then turns Hindi into English letters. Spelling follows a list of common words and the menu's words, then the letters |
| W6  | A transcript waits in the message box until the user sends it. Chrome heard "add two" as "add to" in our test, so it must be read first                                                                                                                                                                                             |
| W7  | The address and sentences about the user's profile are not read aloud, because others may hear them. The voice says that they are on the screen                                                                                                                                                                                     |
| W8  | Each live recording counts as 90 seconds of the server's daily limit, because only the browser knows its real length. 30 minutes a day are therefore 20 recordings for all users together. The limit is a setting                                                                                                                   |
| W9  | Only signed-in users use ElevenLabs. The microphone is in the chat, which visitors reach after "Try it"                                                                                                                                                                                                                             |

## Choices made while building phase 4

| Id  | Choice                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G1  | Consent is a message that says only yes, in English, Hinglish or Hindi, directly after a preview. An emoji such as 👎 takes the yes back. Anything else needs a new preview                                                                                                    |
| G2  | "Under ₹300" in chat limits each search price and the order total until an order is placed. A new amount replaces it. It never raises the profile budget                                                                                                                       |
| G3  | "Allergic to soy" or "no peanuts" in chat applies to the whole conversation. "Jain food" in chat applies to that message. Other diets mentioned only in chat are left to the model                                                                                             |
| G4  | Genie cancels an order only when the user's message asks for it and a separate yes follows within 10 minutes                                                                                                                                                                   |
| G6  | Genie replaces a cart from another restaurant only after a separate yes, within 10 minutes and while the cart is unchanged. The yes adds the one dish that was named in the question                                                                                           |
| G7  | Genie removes the last dish of a cart only when the user's message asks for a removal or swap                                                                                                                                                                                  |
| G8  | "Spicy" means spice level 3 or more in chat, and 4 or more as a word in a search                                                                                                                                                                                               |
| G9  | A swap replaces the whole line of the old dish and keeps its quantity unless the message has a number                                                                                                                                                                          |
| G10 | The dataset lists allergens that are present. A missing one is treated as unknown, so Genie says "not listed" and never "free of". Cross-contamination is not in the data                                                                                                      |
| G11 | Peanut and tree nut are separate, as in the dataset. An allergy to one does not block the other, but Genie points it out                                                                                                                                                       |
| G12 | "Clear my cart" empties the cart without a second question, because it can be filled again and orders nothing. The whole message must be such an instruction                                                                                                                   |
| G13 | Code decides the language of the answer from the user's words: Devanagari is Hindi, Hindi words in English letters or both scripts together are Hinglish. A short answer such as "yes" keeps the language before it. English messages get the same prompt as in the evaluation |
| G14 | Hindi amounts and foods are read by code: "teen sau ke andar" is a limit of ₹300, and "moongphali se allergy" is peanut. This can only add limits. A yes is read from the user's original words                                                                                |
| G15 | When a message mentions an allergy but no food is understood, Genie asks which food it is, and adds or orders nothing until the user names it or says that there is none                                                                                                       |
| G5  | `gemini-2.5-flash` was replaced: Google's documentation says it has been routed to `gemini-3.5-flash-lite` since 2026-12-01, so that name is the default                                                                                                                       |
