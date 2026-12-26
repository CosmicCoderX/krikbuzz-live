# Krikbuzz Live architecture

## Runtime flow

```mermaid
flowchart LR
  Browser[Mobile web client] -->|HTTP JSON| API[Node HTTP API]
  Browser <-->|/ws matchId since| Hub[WebSocket hub]
  API --> DB[(SQLite dev / PostgreSQL production)]
  Sim[Demo ball simulator] --> DB
  DB -->|sequenced balls and events| Fanout[Poller and event fan-out]
  Fanout --> Hub
  Hub <-->|Redis Pub/Sub| Redis[(Redis channel)]
  Worker[Async AI worker] --> Gemini[Gemini or Groq]
  Worker --> DB
  Cricket[CricketData API] --> Poller[Live match poller]
  Poller --> API
  API --> Worker
```

Each app process runs an HTTP API and a local WebSocket hub. With Redis enabled, each hub publishes outgoing events to a shared Redis Pub/Sub channel and forwards messages from other instances to its connected clients. Every durable event carries its database event ID, so a hub suppresses a duplicate when multiple instances' database pollers publish the same row. The hub ignores its own Redis echo. If Redis is disabled or fails during startup, the process falls back to local fan-out and reports its mode through the admin API. AI work runs in a background queue and cannot delay delivery persistence or WebSocket fan-out. The CricketData adapter supplies current scorecard snapshots; it does not fabricate ball-by-ball data.

## Reconnect and delivery ordering

Each demo delivery has a per-match integer `seq`, protected by the database transaction. A WebSocket client connects with `matchId` and its last received `since` value. The server captures a replay boundary, streams every stored ball in `(since, boundary]` in ascending order, and temporarily buffers newly published live balls. After replay it flushes that buffer by sequence, drops duplicates, and closes a connection if it detects a gap. Redis transports the live event between hubs; persisted events retain their event ID across instances to avoid duplicate chat and notification delivery. Clients persist their last sequence and reconnect with it. WebSocket ping/pong checks dead peers; closed sockets are removed from the hub set.

The API `GET /api/matches/:id/balls?since=n` returns stored rows with `seq > n` in ascending order. The live CricketData snapshot has no ball sequence because the provider plan does not supply ball-by-ball events.

## Data model

| Table | Purpose |
| --- | --- |
| `match_state` | Current serialized state and next sequence for each match. |
| `balls` | Immutable delivery records keyed by `(match_id, seq)`. |
| `users` | Email, display name, password hash, and `fan`/`admin` role. |
| `predictions` | One user prediction per `(match, cycle, innings, over)`; DB uniqueness is authoritative. |
| `over_results` | Completed-over runs and source delivery data. |
| `chat` | Persisted moderated chat messages by match and user. |
| `chat_attempts` | Persisted timestamps used for the five-per-ten-second chat limit. |
| `commentary` | One stored verified line per delivery. |
| `ai_jobs` | Retryable asynchronous commentary and summary work. |
| `summaries` | Stored innings summary and verified highlights. |
| `events` | Durable short-lived notifications used for WebSocket fan-out. |
| `subscriptions` | Push subscription data owned by a user. |

`server/schema.sql` is the schema source. The development adapter uses SQLite WAL mode and serializes transactions. Production uses PostgreSQL; transactions take a PostgreSQL advisory lock to keep simulator and scoring updates consistent across a shared database.

## Grounded AI and failure behavior

Commentary input is the committed delivery only. The model selects one of server-built fact lines; it cannot invent free-form match facts. If the request fails, the worker stores a deterministic line from that same delivery. The ball event is published independently of the AI worker.

For Ask the match, the server calculates player and match statistics from `match_state` before answering. The model can classify a question intent but does not create response values. Unsupported intents and requests for unrelated or historical information receive a refusal. Chat moderation uses the provider decision with a local deterministic fallback for common abuse and threat patterns when the request is unavailable or times out.

## Scaling toward 100,000 fans

Redis-backed hub fan-out is implemented and covered by a two-hub test with a mocked Redis broker, including duplicate publication and startup-failure fallback. The app still uses database polling on each instance, so PostgreSQL is the shared source of truth for replay and events. For larger fan counts, run API/hub instances behind a load balancer, retain the Redis bus, and consider Redis Streams if durable consumer offsets are needed. Keep replay reads paginated and indexed by `(match_id, seq)`, cap per-socket buffered bytes, and close persistently slow consumers. Split AI workers from API instances and apply provider quotas centrally. The local 50-client load test does not verify a production Redis deployment or a 100,000-client scale target.
