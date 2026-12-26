# Krikbuzz Live

A mobile-first, real-time T20 match centre: live scoreboard and ball-by-ball feed, over predictions with a leaderboard, moderated fan chat, "Ask the match" and wicket alerts. A built-in simulator runs the `demo` match (India v Australia) forever.

## Run it

```bash
npm install                 # Node 18.17+
cp .env.example .env        # set JWT_SECRET, ADMIN_*, LLM_API_KEY
npm start                   # http://localhost:3000
npm test
```

Docker: `docker build -t krikbuzz . && docker run -p 3000:3000 --env-file .env -v kb:/app/data krikbuzz`

Deploy on a host that keeps a process running and supports WebSockets, with a persistent disk for `data/`. Use HTTPS: push alerts and offline mode need it.

| Variable | Purpose |
|---|---|
| `JWT_SECRET` | Signs login tokens. Required when `NODE_ENV=production` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Creates the admin on boot. Sign-up always creates a fan |
| `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL` | `gemini`, `anthropic`, `groq` or `openrouter`. Server-side only |
| `DB_PATH` | SQLite file |
| `REDIS_URL` | Fan-out between instances |
| `SIM_INTERVAL_MS` | Ball interval, capped at 2600 ms |
| `KRIKBUZZ_SIM` | `off` stops the simulator |
| `VAPID_*` | Web Push keys, generated if unset |

## Architecture

```
Browser (HTML/CSS/JS + service worker)
   | REST            | WebSocket /ws
Express API        Hub  <-- Redis pub/sub --> other instances
   |                 |
SQLite (users, balls, predictions, chat)  <--  Simulator + match engine
```

## API

- `GET /api/health`
- `POST /api/auth/signup`, `POST /api/auth/login` → `{ token, user }` (Bearer auth)
- `GET /api/matches`, `GET /api/matches/:id/balls?since=<seq>`, `GET /api/matches/:id/summary`
- `WS /ws?matchId=<id>&since=<seq>`
- `POST /api/matches/:id/predictions` `{ innings, over, bucket }`, `GET /api/matches/:id/leaderboard`
- `GET|POST /api/matches/:id/chat`, `POST /api/matches/:id/chat/:msgId/react`
- `POST /api/matches/:id/ask` `{ question }` → `{ answer, source }`
- `POST /api/matches/:id/simulate` (admin)
- `GET /api/push/key`, `POST /api/push/subscribe`, `POST /api/push/unsubscribe`

## How it works

**A reconnecting fan.** Every ball has a `seq` that only increases, including across match restarts. The client sends the last one it saw. The server adds the socket to the room in buffering mode, sends every stored ball after that `seq` in order, then releases the buffer, skipping balls already sent.

**Stopping invented stats.** For Ask, the model only classifies the question (intent, player, over). The server writes the answer from stored data, so no number comes from the model. Unsupported questions are refused. Commentary, summaries and simulated chat are model-written, so they are checked: a line with a number or player not in its input, or a false six, four or wicket claim, is replaced by a template. This check catches common inventions, not every possible wording.

**Scoring.** Predictions lock at the first delivery of the over, including a wide or no-ball. 10 points for the right bucket, 3 for a neighbouring one. A final over cut short still counts. Points carry across match restarts.

**Chat.** 5 messages per 10 seconds per fan, counted before moderation runs (rejected messages count too). A local block list always applies; the model adds a second check. If the model is unavailable, only the block list runs.

## What breaks first at 100,000 fans

1. **Sockets and fan-out.** One Node process serialises and writes every message to every socket. Run many WebSocket instances behind a load balancer.
2. **SQLite.** It works for instances on **one host** sharing `DB_PATH`. Several hosts need Postgres.
3. **Scoreboard reads.** Each client re-fetches `/api/matches` after balls. Cache the snapshot or push it over the socket.
4. **Replay storms.** Mass reconnects each read the database. Cache recent balls and page old ones.
5. **LLM quota.** Moderation and Ask grow with traffic. Queue them and cache answers per ball.

Balls are never deleted, so the database grows while the demo runs. Archive old games for a long-lived deployment.

## Scaling to two instances

Start both with the same `REDIS_URL` and `DB_PATH` on one host. A Redis lock makes one of them run the simulator; both deliver the same balls.

## Test status

Automated tests cover auth and roles, scoring rules, replay, predictions, the chat limit and AI guardrails (with a stand-in model). Checked by hand: two instances with Redis, and phone-width layout. Not yet verified: calls to a real LLM, push delivery to a device, voice input, and load on a deployed link.
"# krikbuzz" 
