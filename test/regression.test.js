'use strict';
process.env.DB_PATH = ':memory:';
process.env.KRIKBUZZ_SIM = 'off';
process.env.JWT_SECRET = 'test';
process.env.LLM_API_KEY = 'stub';
process.env.LLM_PROVIDER = 'gemini';
process.env.LLM_MODEL = 'gemini-4-hydrogen';

const test = require('node:test');
const assert = require('node:assert');

// Stand-in model: slow moderation, and it tries to invent a statistic.
const realFetch = global.fetch;
let reply = () => 'Rohit Sharma has 999 runs.';
global.fetch = async (url, opts) => {
  if (!String(url).includes('googleapis')) return realFetch(url, opts);
  await new Promise(r => setTimeout(r, 100));
  const text = opts.body.includes('moderation') ? 'ALLOW' : reply();
  return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) };
};

const { server } = require('../server');
const sim = require('../src/simulator');
const llm = require('../src/llm');
let base, token;

const call = async (path, body) => {
  const r = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
};
const fresh = () => { sim.resetMatch('demo'); return sim.getEngine('demo'); };

test.before(async () => {
  sim.getEngine('demo');
  await new Promise(r => server.listen(0, r));
  base = `http://localhost:${server.address().port}/api`;
  token = (await call('/auth/signup', { email: 'r@test.dev', password: 'password123', name: 'R' })).body.token;
});
test.after(() => new Promise(r => server.close(r)));

test('a plain wide keeps the strike; a run out is not the bowler wicket', () => {
  let e = fresh();
  const striker = e.inn.striker;
  e.deliver({ extra: 'wide' });
  assert.strictEqual(e.inn.striker, striker);
  e = fresh();
  const bowler = e.inn.currentBowler;
  e.deliver({ wicket: 'run out' });
  assert.strictEqual(e.inn.bowlers[bowler].wickets, 0);
});

test('an over that began with a wide is locked', async () => {
  fresh();
  await sim.step('demo', { extra: 'wide' });
  const r = await call('/matches/demo/predictions', { innings: 1, over: 1, bucket: '0-5' });
  assert.strictEqual(r.status, 409);
});

test('a short final over is scored', async () => {
  const e = fresh();
  assert.strictEqual((await call('/matches/demo/predictions', { innings: 2, over: 1, bucket: '6-10' })).status, 201);
  e.innings[0].runs = 3; e.inningsIndex = 1;
  await sim.step('demo', { runs: 6 });
  assert.strictEqual((await call('/matches/demo/leaderboard')).body.leaderboard[0].points, 10);
});

test('restarting the match keeps seq increasing and keeps points', async () => {
  fresh();
  const last = await sim.step('demo', { runs: 1 });
  sim.resetMatch('demo');
  const next = await sim.step('demo', { runs: 1 });
  assert.strictEqual(next, last + 1);
  assert.strictEqual((await call(`/matches/demo/balls?since=${last}`)).body.balls.length, 1);
  assert.strictEqual((await call('/matches/demo/leaderboard')).body.leaderboard[0].points, 10);
});

test('20 parallel messages: only 5 accepted', async () => {
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => call('/matches/demo/chat', { text: `go ${i}` })));
  assert.strictEqual(rs.filter(r => r.status === 201).length, 5);
});

test('ask never repeats a number the model made up', async () => {
  fresh();
  let r = await call('/matches/demo/ask', { question: 'who has scored the most runs?' });
  assert.doesNotMatch(r.body.answer, /999/);
  reply = () => '{"intent":"top_scorer"}';
  await sim.step('demo', { runs: 4 });
  r = await call('/matches/demo/ask', { question: 'who is leading the batting charts?' });
  assert.strictEqual(r.body.source, 'llm');
  assert.match(r.body.answer, /4 runs off 1 balls/);
});

test('commentary with invented facts is replaced', async () => {
  const ball = fresh().deliver({ runs: 1 });
  for (const bad of ['SIX! Huge hit!', 'That is 999 for him.']) {
    reply = () => bad;
    assert.strictEqual((await llm.commentaryFor(ball)).source, 'local');
  }
});
