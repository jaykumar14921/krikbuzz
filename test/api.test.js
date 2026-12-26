'use strict';
process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'test-secret';
process.env.KRIKBUZZ_SIM = 'off';
process.env.ADMIN_EMAIL = 'admin@test.dev';
process.env.ADMIN_PASSWORD = 'admin-pass-123';
process.env.LLM_API_KEY = ''; // keep tests deterministic and offline

const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { server, main } = require('../server');
const store = require('../src/store');

let base;
async function start() {
  await main();
  if (!server.listening) await new Promise(r => server.on('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
}
async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test.before(start);

test('health endpoint and non-secret AI status endpoint', async () => {
  const r = await api('/health');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body, { status: 'ok' });

  const ai = await api('/ai/status');
  assert.strictEqual(ai.status, 200);
  assert.strictEqual(typeof ai.body.configured, 'boolean');
  assert.strictEqual('apiKey' in ai.body, false);
});

test('auth: signup, login, bad login rejected, weak password rejected', async () => {
  const s = await api('/auth/signup', { method: 'POST', body: { email: 'Fan@Test.dev', password: 'password123', name: 'Test Fan' } });
  assert.strictEqual(s.status, 201);
  assert.strictEqual(s.body.user.role, 'fan');
  assert.ok(s.body.token);

  const dup = await api('/auth/signup', { method: 'POST', body: { email: 'fan@test.dev', password: 'password123', name: 'Again' } });
  assert.strictEqual(dup.status, 409);

  const weak = await api('/auth/signup', { method: 'POST', body: { email: 'weak@test.dev', password: 'short', name: 'Weak' } });
  assert.strictEqual(weak.status, 400);

  const bad = await api('/auth/login', { method: 'POST', body: { email: 'fan@test.dev', password: 'wrong-password' } });
  assert.strictEqual(bad.status, 401);

  const login = await api('/auth/login', { method: 'POST', body: { email: 'fan@test.dev', password: 'password123' } });
  assert.strictEqual(login.status, 200);
  assert.strictEqual(login.body.user.email, 'fan@test.dev');
});

test('admin bootstrap works and role is enforced on simulate', async () => {
  const admin = await api('/auth/login', { method: 'POST', body: { email: 'admin@test.dev', password: 'admin-pass-123' } });
  assert.strictEqual(admin.status, 200);
  assert.strictEqual(admin.body.user.role, 'admin');

  const fan = await api('/auth/login', { method: 'POST', body: { email: 'fan@test.dev', password: 'password123' } });
  const denied = await api('/matches/demo/simulate', { method: 'POST', body: { action: 'six' }, token: fan.body.token });
  assert.strictEqual(denied.status, 403);

  const noAuth = await api('/matches/demo/simulate', { method: 'POST', body: { action: 'six' } });
  assert.strictEqual(noAuth.status, 401);

  const ok = await api('/matches/demo/simulate', { method: 'POST', body: { action: 'dot' }, token: admin.body.token });
  assert.strictEqual(ok.status, 202);
});

test('scoreboard reflects simulated balls with correct overs math and full scorecards', async () => {
  const admin = await api('/auth/login', { method: 'POST', body: { email: 'admin@test.dev', password: 'admin-pass-123' } });
  await api('/matches/demo/simulate', { method: 'POST', body: { action: 'reset' }, token: admin.body.token });
  await api('/matches/demo/simulate', { method: 'POST', body: { action: 'four' }, token: admin.body.token });
  await api('/matches/demo/simulate', { method: 'POST', body: { action: 'wide' }, token: admin.body.token });
  await api('/matches/demo/simulate', { method: 'POST', body: { action: 'dot' }, token: admin.body.token });

  const m = await api('/matches');
  const demo = m.body.matches.find(x => x.id === 'demo');
  const inn1 = demo.innings[0];
  assert.strictEqual(inn1.runs, 4 + 1 + 0); // four + wide extra + dot
  assert.strictEqual(inn1.overs, '0.2');    // wide did not count; four + dot = 2 legal balls
  assert.strictEqual(demo.scorecards.length, 2);
  assert.strictEqual(demo.scorecards[0].batters.length, 11);
  assert.strictEqual(demo.scorecards[1].batters.length, 11);

  // Verify buildContext no longer marks FOUR as dot
  const ctx = store.buildContext('demo');
  assert.match(ctx, /4 runs/);
});

test('balls replay: increasing sequence, since filter works', async () => {
  const all = await api('/matches/demo/balls?since=0');
  assert.ok(all.body.balls.length >= 3);
  const seqs = all.body.balls.map(b => b.seq);
  assert.deepStrictEqual([...seqs].sort((a, b) => a - b), seqs);
  assert.strictEqual(new Set(seqs).size, seqs.length);

  const mid = seqs[Math.floor(seqs.length / 2)];
  const rest = await api(`/matches/demo/balls?since=${mid}`);
  assert.ok(rest.body.balls.every(b => b.seq > mid));
  assert.strictEqual(rest.body.balls[0].seq, seqs.find(s => s > mid));
});

test('websocket reconnect replays missed balls in order then goes live', async () => {
  const admin = await api('/auth/login', { method: 'POST', body: { email: 'admin@test.dev', password: 'admin-pass-123' } });
  await api('/matches/demo/simulate', { method: 'POST', body: { action: 'six' }, token: admin.body.token });
  const { balls } = (await api('/matches/demo/balls?since=0')).body;
  const lastSeq = balls[balls.length - 1].seq;

  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws?matchId=demo&since=${Math.max(0, lastSeq - 3)}`);
  const received = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.close(); reject(new Error('timed out waiting for ws messages')); }, 5000);
    ws.on('open', async () => {
      // Trigger a fresh live ball after replay begins (sim is off in tests)
      setTimeout(() => {
        api('/matches/demo/simulate', { method: 'POST', body: { action: 'four' }, token: admin.body.token }).catch(() => {});
      }, 80);
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(data);
      received.push(msg);
      if (msg.type === 'ball' && msg.seq > lastSeq) { clearTimeout(timer); resolve(); }
    });
    ws.on('error', reject);
  });
  const replayed = received.filter(m => m.type === 'ball' && m.seq <= lastSeq);
  const live = received.filter(m => m.type === 'ball' && m.seq > lastSeq);
  const replaySeqs = replayed.map(m => m.seq);
  assert.deepStrictEqual(replaySeqs, [...replaySeqs].sort((a, b) => a - b));
  assert.ok(live.length >= 1, 'a live ball should follow the replay');
  assert.ok(live[0].seq > replayed[replayed.length - 1].seq);
  for (const m of replayed.concat(live)) {
    assert.strictEqual(typeof m.runs, 'number', `ball ${m.seq} missing runs`);
    assert.strictEqual(typeof m.batRuns, 'number', `ball ${m.seq} missing batRuns`);
    assert.ok(m.extras && typeof m.extras === 'object');
  }
  ws.close();
});

test('predictions: lock, duplicate prevention, and over scoring', async () => {
  const admin = await api('/auth/login', { method: 'POST', body: { email: 'admin@test.dev', password: 'admin-pass-123' } });
  await api('/matches/demo/simulate', { method: 'POST', body: { action: 'reset' }, token: admin.body.token });

  const fan = await api('/auth/login', { method: 'POST', body: { email: 'fan@test.dev', password: 'password123' } });
  const tok = fan.body.token;

  const p = await api('/matches/demo/predictions', { method: 'POST', body: { innings: 1, over: 1, bucket: '6-10' }, token: tok });
  assert.strictEqual(p.status, 201);

  const dup = await api('/matches/demo/predictions', { method: 'POST', body: { innings: 1, over: 1, bucket: '0-5' }, token: tok });
  assert.strictEqual(dup.status, 409);

  const bad = await api('/matches/demo/predictions', { method: 'POST', body: { innings: 1, over: 1, bucket: '99' }, token: tok });
  assert.strictEqual(bad.status, 400);

  for (let i = 0; i < 6; i++) {
    await api('/matches/demo/simulate', { method: 'POST', body: { action: 'dot' }, token: admin.body.token });
  }

  const locked = await api('/matches/demo/predictions', { method: 'POST', body: { innings: 1, over: 1, bucket: '0-5' }, token: tok });
  assert.strictEqual(locked.status, 409);

  const lb = await api('/matches/demo/leaderboard');
  const me = lb.body.leaderboard.find(r => r.name === 'Test Fan');
  assert.ok(me, 'fan appears on leaderboard');
  assert.strictEqual(me.points, 3);
});

test('chat: persist, rate limit (5/10s), moderation rejection (422)', async () => {
  const fan = await api('/auth/login', { method: 'POST', body: { email: 'fan@test.dev', password: 'password123' } });
  const tok = fan.body.token;

  for (let i = 0; i < 5; i++) {
    const r = await api('/matches/demo/chat', { method: 'POST', body: { text: `Come on India! ${i}` }, token: tok });
    assert.strictEqual(r.status, 201);
  }
  const limited = await api('/matches/demo/chat', { method: 'POST', body: { text: 'sixth message too fast' }, token: tok });
  assert.strictEqual(limited.status, 429);

  await api('/auth/signup', { method: 'POST', body: { email: 'mod@test.dev', password: 'password123', name: 'Mod Fan' } });
  const mod = await api('/auth/login', { method: 'POST', body: { email: 'mod@test.dev', password: 'password123' } });
  const abusive = await api('/matches/demo/chat', { method: 'POST', body: { text: 'you are such an idiot' }, token: mod.body.token });
  assert.strictEqual(abusive.status, 422);

  const hist = await api('/matches/demo/chat');
  assert.ok(hist.body.messages.some(m => m.text.startsWith('Come on India!')));
  assert.ok(!hist.body.messages.some(m => m.text.includes('idiot')));
});

test('ask: grounded answers only, bowler/score/boundary lookups, unavailable info refused', async () => {
  const fan = await api('/auth/login', { method: 'POST', body: { email: 'fan@test.dev', password: 'password123' } });
  const tok = fan.body.token;

  const score = await api('/matches/demo/ask', { method: 'POST', body: { question: 'What is the current score?' }, token: tok });
  assert.strictEqual(score.status, 200);
  assert.match(score.body.answer, /\d+\/\d+/);
  assert.ok(['local', 'llm'].includes(score.body.source));

  const bowler = await api('/matches/demo/ask', { method: 'POST', body: { question: 'Who is the best bowler?' }, token: tok });
  assert.strictEqual(bowler.status, 200);
  assert.match(bowler.body.answer, /\d+\/\d+/);

  const toss = await api('/matches/demo/ask', { method: 'POST', body: { question: 'Who won the toss and what will they do?' }, token: tok });
  assert.strictEqual(toss.status, 200);
  assert.match(toss.body.answer, /don't have that information/i);
});

test('summary endpoint responds cleanly', async () => {
  const r = await api('/matches/demo/summary');
  assert.strictEqual(r.status, 200);
  assert.ok(Array.isArray(r.body.summaries));
});

test.after(() => new Promise(r => server.close(r)));
