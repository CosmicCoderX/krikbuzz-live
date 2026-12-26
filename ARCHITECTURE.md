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
  Worker[Async AI worker] --> Gemini[Gemini or Groq]
  Worker --> DB
  Cricket[CricketData API] --> Poller[Live match poller]
  Poller --> API
  API --> Worker
```

The API listens on one Node process. The demo simulator commits a delivery and its updated state in a single database transaction. A separate poller reads committed ball rows in sequence order and publishes them before commentary events. AI work runs in a background queue and cannot delay delivery persistence or WebSocket fan-out. The CricketData adapter supplies current scorecard snapshots; it does not fabricate ball-by-ball data.

## Reconnect and delivery ordering

Each demo delivery has a per-match integer `seq`, protected by the database transaction. A WebSocket client connects with `matchId` and its last received `since` value. The server captures a replay boundary, streams every stored ball in `(since, boundary]` in ascending order, and temporarily buffers newly published live balls. After replay it flushes that buffer by sequence, drops duplicates, and closes a connection if it detects a gap. Clients persist their last sequence and reconnect with it. WebSocket ping/pong checks dead peers; closed sockets are removed from the hub set.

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

The current hub is a single-process implementation. At larger scale, run multiple stateless API/hub instances behind a load balancer, use Redis Pub/Sub (or Redis Streams when durable consumer offsets are needed) to fan out committed events to each instance, and use PostgreSQL as the shared source of truth. Keep replay reads paginated and indexed by `(match_id, seq)`, cap per-socket buffered bytes, and close persistently slow consumers. Horizontal scaling should also split AI workers from API instances and apply provider quotas centrally. Redis-backed fan-out is a planned good-to-have, not an implemented feature in this build.
