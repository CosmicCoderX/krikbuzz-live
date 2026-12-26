# Krikbuzz Live

Krikbuzz Live is a mobile-first cricket match centre. It runs an always-on `demo` simulator alongside an optional CricketData match and provides a sequenced WebSocket feed, persistent predictions and chat, and match-grounded AI features.

## Run locally

1. Install Node.js 22.13 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env`. Set `JWT_SECRET` to a random value and fill in optional provider credentials. Keep `.env` private; it is ignored by Git.
4. Run `npm start` and open `http://localhost:5000`.

Without a `DATABASE_URL`, development uses SQLite under `data/`. Production requires `DATABASE_URL` (PostgreSQL, including Supabase Postgres). `ADMIN_EMAIL` and `ADMIN_PASSWORD` create an admin account on first startup. Sign up from the UI to create a fan account.

## Modes and providers

- `SIMULATOR_ENABLED=true` runs the persistent demo match at the configured `BALL_INTERVAL_MS` (default 2500 ms). It is enabled by default and the `demo` match remains listed even if simulation is paused.
- `MATCH_PROVIDER=auto` keeps the demo match and adds a live CricketData match when available. `simulator` disables provider polling; `cricketdata` requires `CRICKETDATA_API_KEY`. `CRICKETDATA_MATCH_ID` optionally selects a match. `CRICKETDATA_POLL_INTERVAL_MS` defaults to 30 minutes to fit low-quota plans.
- Gemini is selected by default using `GEMINI_API_KEY`; Groq is available with `AI_PROVIDER=groq` and `GROQ_API_KEY`. Provider calls stay on the server. Chat has a deterministic abusive-language fallback when AI is unavailable or exceeds its 900 ms moderation timeout.
- Supabase is used as PostgreSQL: set `DATABASE_URL` to the Supabase database connection string. Do not put the service-role key or database URL in browser code.
- **Redis multi-instance WebSocket fan-out (optional):** set `REDIS_ENABLED=true` and `REDIS_URL=redis://...` (optional `REDIS_CHANNEL`, default `krikbuzz:ws:events`) to publish live WebSocket events across multiple server instances via Redis Pub/Sub. Each instance stamps envelopes with a unique `instanceId` to suppress self-echo duplicates, and gracefully falls back to the single-instance in-memory hub if Redis is disabled or unavailable. `/api/admin` reports `wsFanout` (`"redis"` or `"single-instance"`) and `redisConnected`.

## Test accounts

The isolated contract test creates `fan@local.test` / `ExamplePassword123!` and `admin@local.test` / `TestAdmin123!` in a temporary database. These accounts are not added to your regular database. To create an admin locally, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` before starting the app; create fans through signup.

## Feature checklist

- [x] Auth signup/login, password hashing, bearer tokens, server-enforced fan/admin roles.
- [x] Sequenced persistent demo deliveries, legal-ball score math, replay endpoint and WebSocket fan-out.
- [x] Reconnect replay in sequence order before the live stream; gap detection and heartbeat.
- [x] Prediction uniqueness, over-start lock, automatic scoring, and leaderboard.
- [x] Match chat, five-message/10-second per-user limit, clear controls, deterministic abuse fallback, and AI moderation when configured.
- [x] Commentary generated asynchronously from delivery facts; verified fallback line on provider failure.
- [x] Match Q&A computes answer facts from stored match state; AI only classifies intent, and unsupported questions are refused.
- [x] Responsive UI with loading, error, offline, and empty states; keyboard focus and live chat announcements.
- [x] Redis-backed multi-instance WebSocket fan-out (`REDIS_ENABLED=true` + `REDIS_URL`) with self-echo suppression and automatic single-instance fallback.

## AI usage log

- **Moderation:** Gemini/Groq returns an allow/deny decision; a deterministic local filter rejects common threats and abusive terms and provides a safe-message fallback if the provider is down or slow.
- **Ball commentary:** the model chooses among lines built from that delivery's stored facts. A deterministic verified line is stored if the provider fails.
- **Ask the match:** AI classifies the question intent. The server forms the response only from stored match stats and refuses unsupported requests; model output never supplies numeric stats.
- **Innings summary:** the model orders three server-computed highlights; stored figures are passed through unchanged.

## Verification commands

- `npm test` runs API contract, auth, persistence, scoring, rate-limit, moderation fallback, and provider adapter tests.
- `npm run build` checks application and script syntax.
- `npm run load` starts an isolated local server by default and tests 50 WebSocket clients, reconnect replay, sequence continuity, and delivery latency. Set `CLIENTS` and `DURATION_MS` to change the run; set `BASE_URL` to test an already-running server.
