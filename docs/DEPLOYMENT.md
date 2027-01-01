# Deployment

One Docker web service on [Render](https://render.com) and one PostgreSQL database on [Neon](https://neon.com). Both have
free plans. Nothing else is needed: the API, the MCP server, Genie and the web page run in the same process.

Live at <https://twiggy-genie-app.onrender.com>.

## Settings

| Variable                 | Value                                                                                            | Secret |
| ------------------------ | ------------------------------------------------------------------------------------------------ | ------ |
| `DATABASE_URL`           | Neon's **direct** connection string (the host without `-pooler`), with `sslmode`                 | Yes    |
| `NVIDIA_API_KEY`         | Key from [build.nvidia.com](https://build.nvidia.com)                                            | Yes    |
| `LLM_PROVIDER`           | `nvidia`                                                                                         |        |
| `LLM_FALLBACK_PROVIDER`  | `gemini`: answers while NVIDIA fails                                                             |        |
| `GEMINI_API_KEY`         | Key from [Google AI Studio](https://aistudio.google.com/apikey). Without it there is no fallback | Yes    |
| `NVIDIA_TIMEOUT_SECONDS` | `20`; the slowest of 140 measured calls took 10.3 seconds                                        |        |
| `GEMINI_TIMEOUT_SECONDS` | `30`                                                                                             |        |
| `ALLOWED_HOSTS`          | The public host name only, such as `twiggy-genie-app.onrender.com`                               |        |
| `CLIENT_IP_HEADER`       | `cf-connecting-ip` on Render. Leave it empty where no proxy sets the header                      |        |
| `SERVICE_TIME`           | `19:00`; see [A3](ASSUMPTIONS.md)                                                                |        |
| `ELEVENLABS_API_KEY`     | Optional, for speech in every browser                                                            | Yes    |
| `ELEVENLABS_VOICE_ID`    | Optional, Twiggy's voice; `npm run voice:check` lists them                                       |        |

The image sets `HOST=0.0.0.0` and `DATASET_DIR`, and Render sets `PORT`. [`.env.example`](../.env.example) lists the
optional settings. The server refuses to start with a setting that is wrong, and says which one.

## Steps

1. In Neon, create a project with PostgreSQL 17 in Singapore, close to the Render region, and copy the direct
   connection string.
2. In Render, choose **New → Blueprint** and this repository. [`render.yaml`](../render.yaml) describes the service. Enter
   `DATABASE_URL`, `NVIDIA_API_KEY`, `GEMINI_API_KEY` and `ALLOWED_HOSTS`, and the two ElevenLabs settings if you want them.
3. Deploy. The build downloads the dataset and stops if a checksum differs. At every start the server checks its
   settings, applies migrations, loads the catalogue and then listens. Users, carts and orders are kept.
4. If Render gave the service another host name, correct `ALLOWED_HOSTS`. Until then `/mcp` answers 403.

Automatic deployment is off in `render.yaml`, so a push alone changes nothing. A service that already exists is not asked
for new secret settings: add `GEMINI_API_KEY` in its dashboard by hand.

## Check a deployment

```bash
URL=https://twiggy-genie-app.onrender.com
curl -s $URL/health/ready     # {"status":"ready"}
TOKEN=$(curl -s $URL/api/eval/token \
  -d '{ "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500 }' | jq -r .token)
npx @modelcontextprotocol/inspector --cli $URL/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list   # nine tools
```

Then open the page, choose **Try it**, and place one order.

Also check the request limit: send 125 token requests with the body `{}` within a minute. The last ones must answer 429.
Then send one with a made-up `cf-connecting-ip` header. Cloudflare must refuse it with 403 (error 1000). If it does not,
visitors can choose their own address, and `CLIENT_IP_HEADER` must be cleared.

## Checked on 2026-12-24

Against the live server, commit `4e9b782`:

| Area                                              | Result                                                                                                                                                     |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Health, web page, security headers                | Passed                                                                                                                                                     |
| Sign-up, login, logout, profile                   | Passed; a wrong password and a missing token were refused                                                                                                  |
| Search, menu, cart, order, tracking, cancellation | Passed; a repeated confirmation made no second order                                                                                                       |
| MCP with a token from `/api/eval/token`           | All eight tools passed; no token gives 401, a made-up confirmation is refused                                                                              |
| Genie with NVIDIA Nemotron                        | Searched, stopped at the preview, ordered after "yes", tracked and cancelled                                                                               |
| ElevenLabs                                        | Reading aloud worked. A 40-second mix of recorded English and Hinglish was written down in Brave, with some wrong words ("add kar do" became "air kar do") |
| Request limit                                     | 120 of 125 requests passed, 5 got 429. A made-up `cf-connecting-ip` was refused by Cloudflare                                                              |

Seen, not fixed: Genie answered one Hinglish request in English, and mentioned a refund, which the app does not have. The
order itself was cancelled correctly.

## Restart after an outage

On 2026-12-31 Render stopped the free instance and did not start another one for about 17 hours, although UptimeRobot
requested the page every 5 minutes. [`auto-restart.yml`](../.github/workflows/auto-restart.yml) now checks
`/health/live` about every 15 minutes. If the site stays down for about 3 minutes, it restarts the service. If that does not
help, it deploys the commit that was live again, at most once in 6 hours. It leaves a suspended service and a running
deployment alone.

1. In Render, create a key under **Account Settings → API Keys**. Treat it like a password.
2. Save it as the repository secret `RENDER_API_KEY`: `gh secret set RENDER_API_KEY`.
3. Run the workflow once by hand: `gh workflow run auto-restart.yml`. That run also checks the key.

For a service of your own, change the address, the service ID and the repository name in the workflow. GitHub can start
scheduled runs late, and turns them off in a public repository after 60 days without activity. To take the site down on
purpose, suspend the service in Render.

## Run the image yourself

```bash
docker build -t twiggy-genie .
docker run -p 3000:3000 -e DATABASE_URL=postgres://... twiggy-genie
```

## Limits of the free plans

- Render stops a free service after 15 minutes without requests. The next request waits about a minute. The page itself
  comes from that server, so a new visitor first sees Render's own waiting page. Twiggy's waiting screen appears once the
  page has loaded, for example while the database wakes up, or in a tab that was already open. Open the page shortly
  before a demo or a test.
- Render checks `/health/live`. Do not change it to `/health` or `/health/ready`: these use the database, which could then
  never sleep and would use up Neon's free hours.
- Rate limits and Genie's daily request limit are counted in memory, so they start again with the process.
- Anyone can use the page, so visitors share the 500 model requests a day. MCP and the REST API do not use the model.
