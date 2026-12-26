# Architecture

## Diagram

[![Architecture diagram](https://gitdiagram.com/diagram-badge.svg)](https://gitdiagram.com/jaykumar14921/krikbuzz?utm_source=readme&utm_medium=badge)

```mermaid
flowchart TD
  fan(("Fan"))
  subgraph client["Client"]
    app["Live match client + Mojo<br/>[app.js]"]
    sw["Service worker<br/>[sw.js]"]
  end
  subgraph api["API and realtime"]
    routes["REST routes<br/>[routes.js]"]
    ws["WebSocket server<br/>[ws.js]"]
    hub["Fan-out hub<br/>[hub.js]"]
    auth["Auth and roles<br/>[auth.js]"]
  end
  subgraph core["Match core"]
    sim["Match simulator<br/>[simulator.js]"]
    engine["Match engine<br/>[match.js]"]
    store["Match store<br/>[store.js]"]
    db[("SQLite<br/>[db.js]")]
  end
  subgraph help["AI and alerts"]
    ai["AI: commentary, Ask, moderation<br/>[llm.js]"]
    push["Web push alerts<br/>[push.js]"]
  end
  redis[("Redis<br/>optional")]
  llm["LLM provider"]
  pushsvc["Browser push service"]

  fan -->|opens match centre| app
  app -->|REST requests| routes
  app <-->|live balls and chat| ws
  app -->|registers offline shell| sw
  routes -->|verifies token| auth
  routes -->|reads and writes| store
  routes -->|publishes chat| hub
  routes -->|Ask and moderation| ai
  routes -->|saves subscriptions| push
  routes -->|admin simulate| sim
  sim -->|next delivery| engine
  sim -->|persists balls| store
  sim -->|publishes balls| hub
  sim -->|commentary and summaries| ai
  sim -->|wicket alerts| push
  ws -->|joins match room| hub
  ws -->|replays missed balls| store
  hub <-.->|pub/sub across instances| redis
  store --> db
  ai -->|reads match data| store
  ai -->|model calls| llm
  push -->|stores subscriptions| db
  push -->|sends alert| pushsvc
  pushsvc -.->|delivers| sw
```

Based on a GitDiagram export, checked and corrected against the code.

## Data model

| Table | Key | Holds |
|---|---|---|
| `users` | `id`, unique `email` | name, password hash, role |
| `matches` | `id` | teams, status, engine state (JSON, includes `game`) |
| `balls` | (`match_id`, `seq`) | game, innings, over, players, runs, extras, wicket, commentary |
| `predictions` | (`match_id`, `game`, `user_id`, `innings`, `over`) | bucket, points |
| `chat` | `id` | match, user, text |
| `push_subs` | `endpoint` | browser push subscription |
| `settings` | `key` | generated VAPID keys |

A **game** is one loop of the demo match. `seq` increases across games.

## Key flows

**Ball:** the engine creates the delivery, one transaction stores it with the next `seq` and the new match state, the hub broadcasts it, and commentary follows as a separate message so the feed never waits for the model.

**Reconnect:** the client sends its last `seq`. The server buffers live messages, sends stored balls after that `seq` in order, then releases the buffer without duplicates.

**Ask:** the model picks an intent; the server builds the answer from stored data.

## Trade-offs

| Choice | Gain | Cost |
|---|---|---|
| SQLite | No database server, simple transactions | One host only; needs a persistent disk |
| Single simulator, chosen by a Redis lock | One ordered stream | Brief pause if the leader dies |
| Model classifies Ask, server writes the answer | Numbers can't be invented | Less flexible replies |
| Checks on generated text | Blocks unsupported numbers and players | Not every false wording is caught |
| Balls never deleted | Full replay, points persist | Database keeps growing |
| Plain HTML, CSS and JavaScript | No build step | One large client file |

## At 100,000 fans

Socket fan-out on each Node process is the first limit, followed by SQLite being tied to one host, repeated `/api/matches` reads, mass-reconnect replays and LLM quota. The next steps would be more WebSocket instances behind a load balancer, Postgres, a cached scoreboard snapshot, a recent-ball cache and a queue for model calls.