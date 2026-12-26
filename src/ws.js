'use strict';
const db = require('./db');
const store = require('./store');
const hub = require('./hub');

// Connection handler for /ws?matchId=<id>&since=<seq>
//
// Replay correctness under races:
//   1. The client is added to the room FIRST, with live=false and a buffer.
//      Any event published from this moment is buffered, not dropped.
//   2. Missed balls (seq > since) are read from the DB in ASC order and sent.
//   3. The client goes live; the buffer is drained, skipping anything with
//      seq <= last replayed seq (already delivered) and sending the rest in
//      order. Events published after the DB read therefore arrive exactly
//      once, after the replay, with no gaps or duplicates.
function handleConnection(ws, req) {
  const url = new URL(req.url, 'http://localhost');
  const matchId = url.searchParams.get('matchId');
  let since = parseInt(url.searchParams.get('since') || '0', 10);
  if (!Number.isFinite(since) || since < 0) since = 0;

  if (!matchId || !db.prepare('SELECT 1 AS x FROM matches WHERE id = ?').get(matchId)) {
    ws.close(4000, 'unknown matchId');
    return;
  }

  const send = (obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
  const client = { ws, live: false, buffer: [] };
  hub.add(matchId, client);

  send({ type: 'hello', matchId, since });

  const missed = store.ballsSince(matchId, since);
  let last = since;
  for (const row of missed) {
    send(store.ballToPayload(row));
    if (row.seq > last) last = row.seq;
  }

  client.last = last;
  client.live = true;
  for (const payload of client.buffer) {
    if (payload.seq == null || payload.seq > last) send(payload);
  }
  client.buffer = null;

  ws.on('close', () => hub.remove(matchId, client));
  ws.on('error', () => hub.remove(matchId, client));
}

module.exports = { handleConnection };
