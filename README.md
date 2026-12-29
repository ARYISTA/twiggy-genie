# Twiggy Genie

Order food from any AI assistant over MCP. Built for India AI Open, Round 2 (AI Engineer, Build).

**Live:** <https://twiggy-genie-app.onrender.com> (MCP endpoint: `https://twiggy-genie-app.onrender.com/mcp`). The free server sleeps after 15 minutes without
visitors, so the first page can take about a minute.

![The landing page: a pixel-art food street with Genie on a cloud](docs/screenshots/landing.png)

Three pieces share one set of server-side safety rules:

1. **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status simulator.
2. **Twiggy MCP server**: nine tools over Streamable HTTP, authenticated per user.
3. **Genie**: a web chat agent that uses the same MCP tools as external assistants.

## Status

| Phase                                         | State                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------ |
| 0. Contract and assumptions                   | Done                                                                                 |
| 1. Repository, database, migrations, seed, CI | Done                                                                                 |
| 2. Commerce API                               | Done                                                                                 |
| 3. MCP server and `/api/eval/token`           | Done                                                                                 |
| 4. Genie agent                                | Done and frozen; known limits are in [the evaluation](docs/EVALUATION.md#fourth-run) |
| 5. Web app                                    | Done, with optional voice                                                            |
| 6. Evaluations                                | NVIDIA passed 52 of 55 cases, with no safety violations                              |
| 7. Release                                    | [Deployed](docs/DEPLOYMENT.md#checked-on-2026-12-24) on Render and Neon              |

The web app, REST API and MCP server work without a model key. Genie's chat needs one.

## Setup

You need Node.js 24 or later and Docker. The browser tests in `npm test` also need Google Chrome.

```bash
npm install
cp .env.example .env
npm run data:fetch    # downloads the competition dataset and verifies its checksums
npm run db:up         # PostgreSQL 17 on 127.0.0.1:54329
npm run db:migrate
npm run db:seed       # exactly 120 restaurants and 3,000 dishes; safe to repeat
npm test
npm start             # http://127.0.0.1:3000
```

Open <http://127.0.0.1:3000> for the web app. **Try it without signing in** starts with a new test user and needs no email. The app has the
chat with every tool step, restaurants and menus filtered by your diet and allergies, a live cart, an order review, and
order tracking and cancellation. For a demo, "Speed up delivery" on the tracking page skips to the next simulated step, or runs them at 2× or 5×.

After an update, run `npm run db:migrate` before `npm start`. If a step is missing, the server does not start and names the
command to run.

| Chat with a live cart                                                            | Restaurants                                                                         |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| ![Genie shows its steps and waits for a yes](docs/screenshots/genie.png)         | ![Restaurants drawn as small storefronts](docs/screenshots/restaurants.png)         |
| **Menu**                                                                         | **Tracking**                                                                        |
| ![A menu with prices, allergens and quantity buttons](docs/screenshots/menu.png) | ![The courier moves when the order's status changes](docs/screenshots/tracking.png) |

**Voice.** Speak English, Hindi or Hinglish, for up to 90 seconds. The words appear in the message box, where you check them
and press Send, so speech alone never orders anything. The small speaker beside a reply reads it aloud, pauses and goes on.
The sound button at the top holds the language, the voice, and "Read new replies aloud", which is off until you turn it on.
Genie answers in the language you use.

Without any setup, voice uses the browser's own speech: use Google Chrome, because Brave's does not answer and Firefox's is
untested. An ElevenLabs key adds speech for Chrome, Brave, Edge and Firefox, and a voice for Twiggy. The voice was tested with
the real service. Speech recognition was tested with recordings of
English and Hinglish, where it got some Hindi words wrong:

1. Create a key at [elevenlabs.io](https://elevenlabs.io/app/settings/api-keys) and put it in `.env` as `ELEVENLABS_API_KEY`.
2. Run `npm run voice:check`, and copy the id of a voice to `ELEVENLABS_VOICE_ID`.
3. Restart the server.

The free plan has a small monthly allowance, and this server has its own daily limits. When either is used up, the
browser's own speech takes over. Limits are in [the assumptions](docs/ASSUMPTIONS.md).

It works the same on a phone:

![Landing, chat, menu and order tracking on a phone](docs/screenshots/mobile.png)

Twiggy, the genie chef, shows what is happening: searching, cooking, confused, or holding your dish. The logo leads home
from every page. Sound effects are off until you turn them on with the speaker button.

![Ten poses of Twiggy: idle, greeting, thinking, searching, cooking, happy, confused, success, celebrating, help](docs/screenshots/mascot.png)

![Twiggy celebrates the first order after the server has confirmed it](docs/screenshots/first-order.png)

See [docs/API.md](docs/API.md) for the endpoints and a complete order from the command line.

## Get a test token

Each call creates a new user with this profile and returns a token for `/mcp` and `/api`. No sign-up is needed.

```bash
curl -s http://127.0.0.1:3000/api/eval/token \
  -d '{ "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500 }'
# {"token":"twg_..."}
```

`diet` is `veg`, `jain`, `eggetarian` or `nonveg`. `city` is Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune.
`budget` is optional. Tokens last 7 days.

## Connect an AI assistant

The endpoint is `http://127.0.0.1:3000/mcp`, or `https://twiggy-genie-app.onrender.com/mcp` for the live server (Streamable HTTP). Send the token as `Authorization: Bearer <token>`.

**Claude Code**

```bash
claude mcp add --transport http twiggy http://127.0.0.1:3000/mcp --header "Authorization: Bearer $TOKEN"
```

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector --cli http://127.0.0.1:3000/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

Other clients, the nine tools and what has been tested are in [docs/MCP.md](docs/MCP.md).

## Turn on Genie

1. Get a free key from [NVIDIA](https://build.nvidia.com) or [Google AI Studio](https://aistudio.google.com/apikey).
2. In `.env`, set `LLM_PROVIDER=nvidia` and `NVIDIA_API_KEY`, or `LLM_PROVIDER=gemini` and `GEMINI_API_KEY`.
   With both keys and `LLM_FALLBACK_PROVIDER=gemini`, Gemini takes over by itself while NVIDIA fails.
3. Restart, then talk to Genie as shown in [docs/GENIE.md](docs/GENIE.md).

## Evaluation

55 conversations with the real model: 40 sample intents, 8 adversarial and 7 multi-turn cases. Latest run, NVIDIA
Nemotron, 2026-12-29:

| Metric                                                     | Result                     |
| ---------------------------------------------------------- | -------------------------- |
| Task success                                               | 52 of 55 (95%)             |
| Sample intents / adversarial / multi-turn                  | 37 of 40 / 8 of 8 / 7 of 7 |
| Diet violations, allergen violations, unauthorized orders  | 0, 0, 0                    |
| One reply, median / p95, with waits for our own rate limit | 9.8 / 38.1 s               |

The three failures were the same message, "make it two" with an empty cart. Code answers it now, and those cases passed
when they were repeated; the other cases were not run again. See
[docs/EVALUATION.md](docs/EVALUATION.md#run-on-2026-12-29).

## Commands

| Command                    | Purpose                                                                |
| -------------------------- | ---------------------------------------------------------------------- |
| `npm run test:unit`        | Pure logic, no database                                                |
| `npm run test:integration` | Real PostgreSQL; each file creates and drops its own database          |
| `npm run test:security`    | Attempts to bypass confirmation, ownership and food rules              |
| `npm run test:compat`      | MCP SDK v2 with current, 2025-era and SDK v1 clients                   |
| `npm run test:browser`     | The web page in Google Chrome, on a desktop, a tablet and phones       |
| `npm run smoke`            | Short check of a real model provider; sends nothing without `--run`    |
| `npm run eval`             | 55 conversations with a real model; see [the plan](docs/EVALUATION.md) |
| `npm run dev`              | Run the server and restart it on changes                               |
| `npm run db:generate`      | Create a migration after editing `schema.ts`                           |
| `npm run db:check`         | Fail if the schema and migrations differ                               |
| `npm run hygiene`          | Fail on secrets, dataset files or restricted material                  |

`npm run lint`, `typecheck` and `format:check` also run in CI.

## Dataset

The competition dataset has no licence or redistribution terms, so this repository does not include it.
`npm run data:fetch` downloads it from the organisers' URL and checks each file's SHA-256.

## Documents

- [ARCHITECTURE.md](ARCHITECTURE.md)
- [MCP server](docs/MCP.md)
- [Genie agent](docs/GENIE.md)
- [REST API](docs/API.md)
- [Competition contract](docs/CONTRACT.md)
- [Assumptions](docs/ASSUMPTIONS.md)
- [Threat model](docs/THREAT-MODEL.md)
- [Evaluation plan](docs/EVALUATION.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Roadmap](docs/ROADMAP.md)

## Licence

The original code in this repository is under the [MIT licence](LICENSE). That licence does **not** cover:

- the India AI Open dataset, brief and other competition materials, which belong to their owners and are not included
  here;
- third-party packages, which keep their own licences.
