# Deployment

One Docker web service on [Render](https://render.com) and one PostgreSQL database on [Neon](https://neon.com). Both have
free plans. Nothing else is needed: the API, the MCP server, Genie and the web page run in the same process.

## Settings

| Variable              | Value                                                                            | Secret |
| --------------------- | -------------------------------------------------------------------------------- | ------ |
| `DATABASE_URL`        | Neon's **direct** connection string (the host without `-pooler`), with `sslmode` | Yes    |
| `NVIDIA_API_KEY`      | Key from [build.nvidia.com](https://build.nvidia.com)                            | Yes    |
| `LLM_PROVIDER`        | `nvidia`                                                                         |        |
| `ALLOWED_HOSTS`       | The public host name only, such as `twiggy-genie-app.onrender.com`               |        |
| `CLIENT_IP_HEADER`    | `cf-connecting-ip` on Render. Leave it empty where no proxy sets the header      |        |
| `SERVICE_TIME`        | `19:00`; see [A3](ASSUMPTIONS.md)                                                |        |
| `ELEVENLABS_API_KEY`  | Optional, for speech in every browser                                            | Yes    |
| `ELEVENLABS_VOICE_ID` | Optional, Twiggy's voice; `npm run voice:check` lists them                       |        |

The image sets `HOST=0.0.0.0` and `DATASET_DIR`, and Render sets `PORT`. [`.env.example`](../.env.example) lists the
optional settings. The server refuses to start with a setting that is wrong, and says which one.

## Steps

1. In Neon, create a project with PostgreSQL 17 in Singapore, close to the Render region, and copy the direct
   connection string.
2. In Render, choose **New → Blueprint** and this repository. [`render.yaml`](../render.yaml) describes the service. Enter
   `DATABASE_URL`, `NVIDIA_API_KEY` and `ALLOWED_HOSTS`, and the two ElevenLabs settings if you want them.
3. Deploy. The build downloads the dataset and stops if a checksum differs. At every start the server checks its
   settings, applies migrations, loads the catalogue and then listens. Users, carts and orders are kept.
4. If Render gave the service another host name, correct `ALLOWED_HOSTS`. Until then `/mcp` answers 403.

Automatic deployment is off in `render.yaml`, so a push alone changes nothing.

## Check a deployment

```bash
URL=https://twiggy-genie-app.onrender.com
curl -s $URL/health/ready     # {"status":"ready"}
TOKEN=$(curl -s $URL/api/eval/token \
  -d '{ "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500 }' | jq -r .token)
npx @modelcontextprotocol/inspector --cli $URL/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list   # eight tools
```

Then open the page, choose **Try it**, and place one order.

Also check the client address: send 125 token requests with a different made-up `cf-connecting-ip` header each. The last
ones must answer 429. If they do not, visitors can choose their own address, and `CLIENT_IP_HEADER` must be cleared.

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
