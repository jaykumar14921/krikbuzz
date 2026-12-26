'use strict';
// WebSocket fan-out hub. In-process by default; when REDIS_URL is set,
// events are also published over Redis pub/sub so multiple server instances
// deliver the same live events to their connected clients.
class Hub {
  constructor() {
    this.rooms = new Map(); // matchId -> Set of clients
    this.redis = null;
    this.sub = null;
    this.instanceId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  async init() {
    const url = process.env.REDIS_URL;
    if (!url) return;
    try {
      const { createClient } = require('redis');
      this.redis = createClient({ url });
      this.sub = this.redis.duplicate();
      await this.redis.connect();
      await this.sub.connect();
      await this.sub.pSubscribe('krikbuzz:match:*', (msg, channel) => {
        const matchId = channel.slice('krikbuzz:match:'.length);
        const envelope = JSON.parse(msg);
        if (envelope && envelope.__from === this.instanceId) return;
        this._localPublish(matchId, envelope && envelope.__from ? envelope.payload : envelope);
      });
      console.log('[krikbuzz] Redis pub/sub enabled for cross-instance fan-out');
    } catch (e) {
      console.warn('[krikbuzz] Redis unavailable, using in-process fan-out only:', e.message);
      this.redis = null;
      this.sub = null;
    }
  }

  shared() { return Boolean(this.redis); }

  // Only one instance drives the simulator.
  async isLeader() {
    if (!this.redis) return true;
    const key = 'krikbuzz:sim:leader';
    if (await this.redis.set(key, this.instanceId, { NX: true, PX: 8000 })) return true;
    if (await this.redis.get(key) !== this.instanceId) return false;
    await this.redis.pExpire(key, 8000);
    return true;
  }

  // At most `max` hits per window. Counted synchronously (or atomically in Redis),
  // so parallel requests cannot slip through.
  async allow(key, max, windowMs) {
    if (this.redis) {
      const k = `krikbuzz:rate:${key}`;
      const n = await this.redis.incr(k);
      if (n === 1) await this.redis.pExpire(k, windowMs);
      return n <= max;
    }
    const now = Date.now();
    this.hits = this.hits || new Map();
    const recent = (this.hits.get(key) || []).filter(t => now - t < windowMs);
    const ok = recent.length < max;
    if (ok) recent.push(now);
    this.hits.set(key, recent);
    return ok;
  }

  add(matchId, client) {
    if (!this.rooms.has(matchId)) this.rooms.set(matchId, new Set());
    this.rooms.get(matchId).add(client);
  }

  remove(matchId, client) {
    const room = this.rooms.get(matchId);
    if (room) room.delete(client);
  }

  publish(matchId, payload) {
    if (this.redis) {
      const envelope = { __from: this.instanceId, payload };
      this.redis.publish(`krikbuzz:match:${matchId}`, JSON.stringify(envelope)).catch(() => {});
    }
    this._localPublish(matchId, payload);
  }

  _localPublish(matchId, payload) {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;
    const data = JSON.stringify(payload);
    const dead = [];
    for (const client of room) {
      try {
        if (client.live === false && client.buffer) {
          client.buffer.push(payload); // replay in progress: buffer, drain later
        } else if (payload.type === 'ball' && payload.seq <= client.last) {
          // already sent during replay (possible across instances)
        } else if (client.ws.readyState === 1) {
          client.ws.send(data);
        }
      } catch {
        dead.push(client);
      }
    }
    dead.forEach(c => this.remove(matchId, c));
  }

  clientCount(matchId) { return this.rooms.get(matchId)?.size || 0; }
}

module.exports = new Hub();
