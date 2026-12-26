CREATE TABLE IF NOT EXISTS match_state (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('fan','admin')), created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS balls (match_id TEXT NOT NULL, seq INTEGER NOT NULL, cycle INTEGER NOT NULL, innings INTEGER NOT NULL, over_no INTEGER NOT NULL, data TEXT NOT NULL, timestamp TEXT NOT NULL, PRIMARY KEY(match_id,seq));
CREATE INDEX IF NOT EXISTS balls_cycle ON balls(match_id,cycle,innings,seq);
CREATE TABLE IF NOT EXISTS predictions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), match_id TEXT NOT NULL, cycle INTEGER NOT NULL, innings INTEGER NOT NULL, over_no INTEGER NOT NULL, bucket TEXT NOT NULL CHECK(bucket IN ('0-5','6-10','11+')), points INTEGER, result TEXT, created TEXT NOT NULL, UNIQUE(user_id,match_id,cycle,innings,over_no));
CREATE INDEX IF NOT EXISTS predictions_rank ON predictions(match_id,cycle,user_id);
CREATE TABLE IF NOT EXISTS over_results (match_id TEXT NOT NULL, cycle INTEGER NOT NULL, innings INTEGER NOT NULL, over_no INTEGER NOT NULL, runs INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(match_id,cycle,innings,over_no));
CREATE TABLE IF NOT EXISTS chat (id TEXT PRIMARY KEY, match_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id), text TEXT NOT NULL, timestamp TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS chat_recent ON chat(match_id,timestamp);
CREATE TABLE IF NOT EXISTS chat_attempts (user_id TEXT NOT NULL REFERENCES users(id), timestamp BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS chat_rate ON chat_attempts(user_id,timestamp);
CREATE TABLE IF NOT EXISTS commentary (match_id TEXT NOT NULL, seq INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(match_id,seq), FOREIGN KEY(match_id,seq) REFERENCES balls(match_id,seq));
CREATE TABLE IF NOT EXISTS ai_jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at BIGINT NOT NULL, error TEXT, usage INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS ai_pending ON ai_jobs(status,next_at);
CREATE TABLE IF NOT EXISTS summaries (match_id TEXT NOT NULL, cycle INTEGER NOT NULL, innings INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(match_id,cycle,innings));
CREATE TABLE IF NOT EXISTS subscriptions (endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, data TEXT NOT NULL, created BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS events_created ON events(created);

