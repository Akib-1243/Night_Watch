# Night Watch

Night Watch is a real-time, per-session fraud rule engine for simulated banking events.

## Run locally

```powershell
npm ci
npm run build
npm start
```

The service listens on `http://127.0.0.1:8080` by default.

## Environment

- `GEMINI_API_KEY` - optional Gemini API key. Gemini is selected automatically when this key is present.
- `COMPILER_PROVIDER` - `gemini`, `anthropic`, or `auto` (default: auto).
- `ANTHROPIC_API_KEY` - optional Anthropic API key for LLM compilation.
- `ANTHROPIC_AUTH_TOKEN` - optional bearer-token alternative.
- `ANTHROPIC_BASE_URL` - Anthropic API base URL.
- `GEMINI_BASE_URL` - Gemini API base URL.
- `COMPILER_MODEL` - compiler model name. Default is `gemini-4-hydrogen` with Gemini, otherwise the configured Anthropic model.
- `PORT` - HTTP port, default `8080`.
- `HOST` - bind address, default `0.0.0.0`.
- `LOG_LEVEL` - Fastify log level.

Create a root `.env` file and set `GEMINI_API_KEY` there. `COMPILER_PROVIDER=auto`
selects Gemini when a Gemini key is present. Restart the server after changing
environment values. `.env` is gitignored; never commit credentials.

## Endpoints

- `GET /health` returns `{"status":"ok"}`.
- `POST /decide` validates and processes one banking event.

## Validation

```powershell
npm test
npm run build
npm run replay -- kit/reference/Night_Watch_Night_0.json http://127.0.0.1:8080
```

For duplicate and shuffled replay coverage:

```powershell
npm run replay -- kit/reference/Night_Watch_Night_0.json http://127.0.0.1:8080 --dup --shuffle-wave
```

## Docker

```powershell
npm run build
docker build -t night-watch .
docker run --rm -p 8080:8080 night-watch
```

Deploy only one replica. Night state is in memory and is not horizontally shareable.

## Render

The root `render.yaml` defines a single Docker web service with `/health` checks.
Connect this repository to Render and deploy the Blueprint. Set `GEMINI_API_KEY`
as a Render secret when prompted; do not commit `.env`. Use one always-on instance
because session state is held in memory.
