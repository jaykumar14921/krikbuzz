'use strict';
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const store = require('./store');
const llm = require('./llm');
const hub = require('./hub');
const sim = require('./simulator');
const push = require('./push');

const router = express.Router();
const wrap = fn => (req, res) => {
  Promise.resolve(fn(req, res)).catch(e => {
    res.status(e.status || 500).json({ error: e.message || 'internal error' });
  });
};

router.get('/health', (req, res) => res.json({ status: 'ok' }));
router.get('/ai/status', (req, res) => res.json(llm.llmStatus()));

// --- Auth -------------------------------------------------------------------
router.post('/auth/signup', wrap(async (req, res) => {
  const user = auth.signup(req.body || {});
  res.status(201).json({ token: auth.signToken(user), user });
}));

router.post('/auth/login', wrap(async (req, res) => {
  const user = auth.login(req.body || {});
  res.json({ token: auth.signToken(user), user });
}));

// --- Matches ----------------------------------------------------------------
router.get('/matches', wrap(async (req, res) => {
  res.json({ matches: store.listMatches().map(m => sim.getSnapshot(m.id)) });
}));

router.get('/matches/:id/balls', wrap(async (req, res) => {
  const since = Math.max(0, parseInt(req.query.since, 10) || 0);
  const rows = store.ballsSince(req.params.id, since);
  res.json({ balls: rows.map(store.ballToPayload) });
}));

router.get('/matches/:id/summary', wrap(async (req, res) => {
  const snap = sim.getSnapshot(req.params.id);
  const summaries = (snap.innings || []).map(i => i.summary).filter(Boolean);
  res.json({ summaries });
}));

// --- Predictions --------------------------------------------------------------
router.post('/matches/:id/predictions', auth.authRequired, wrap(async (req, res) => {
  const { innings, over, bucket } = req.body || {};
  const st = store.matchStatus(req.params.id);
  if (!st) throw auth.httpError(404, 'match not found');
  if (![1, 2].includes(innings)) throw auth.httpError(400, 'innings must be 1 or 2');
  if (!Number.isInteger(over) || over < 1 || over > st.overs) throw auth.httpError(400, `over must be an integer 1-${st.overs}`);
  if (!store.BUCKETS.includes(bucket)) throw auth.httpError(400, `bucket must be one of: ${store.BUCKETS.join(', ')}`);
  // Lock when that over has started: over k (1-based) begins with legal ball (k-1)*6 + 1.
  if (st.status !== 'live' || innings < st.currentInnings
      || (innings === st.currentInnings && st.legalBalls >= (over - 1) * 6 + 1)
      || store.overStarted(req.params.id, st.game, innings, over)) {
    throw auth.httpError(409, 'predictions for this over are locked');
  }
  try {
    store.addPrediction(req.params.id, req.user.id, innings, over, bucket);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw auth.httpError(409, 'you already predicted for this innings and over');
    throw e;
  }
  res.status(201).json({ ok: true, innings, over, bucket });
}));

router.get('/matches/:id/leaderboard', wrap(async (req, res) => {
  res.json({ leaderboard: store.getLeaderboard(req.params.id) });
}));

// --- Chat ----------------------------------------------------------------------
router.get('/matches/:id/chat', wrap(async (req, res) => {
  res.json({ messages: store.recentChat(req.params.id) });
}));

router.post('/matches/:id/chat', auth.authRequired, wrap(async (req, res) => {
  const text = String((req.body || {}).text || '').trim();
  if (!text) throw auth.httpError(400, 'text is required');
  if (text.length > 280) throw auth.httpError(400, 'messages are limited to 280 characters');
  // Sliding-window rate limit: 5 messages per 10 seconds per fan.
  if (!await hub.allow(`chat:${req.params.id}:${req.user.id}`, 5, 10_000)) {
    throw auth.httpError(429, 'rate limit: 5 messages per 10 seconds');
  }
  // Moderation runs before publication. If the LLM is unavailable, the local
  // wordlist fallback decides - documented in README.
  const verdict = await llm.moderate(text);
  if (!verdict.ok) throw auth.httpError(422, 'message rejected by moderation');
  const msg = store.addChat(req.params.id, req.user.id, req.user.name, text);
  hub.publish(req.params.id, { type: 'chat', id: msg.id, name: msg.name, text: msg.text });
  res.status(201).json({ ok: true });
}));

const ALLOWED_REACTIONS = ['🔥', '👏', '😂', '😱', '💙', '💛', '🏏', '🙌'];
router.post('/matches/:id/chat/:msgId/react', wrap(async (req, res) => {
  const emoji = String((req.body || {}).emoji || '');
  if (!ALLOWED_REACTIONS.includes(emoji)) throw auth.httpError(400, 'unsupported reaction emoji');
  const counts = sim.addReaction(req.params.id, String(req.params.msgId), emoji);
  res.json({ ok: true, counts });
}));

// --- Ask the match ---------------------------------------------------------------
router.post('/matches/:id/ask', auth.authRequired, wrap(async (req, res) => {
  const question = String((req.body || {}).question || '').trim();
  if (!question) throw auth.httpError(400, 'question is required');
  if (question.length > 500) throw auth.httpError(400, 'question is limited to 500 characters');
  if (!store.matchStatus(req.params.id)) throw auth.httpError(404, 'match not found');
  const { answer, source } = await llm.askAnswer(question, req.params.id);
  res.json({ answer, source }); // source: 'llm' | 'local' - always shown in the UI
}));

// --- Wicket push notifications ----------------------------------------------
router.get('/push/key', (req, res) => res.json({ key: push.publicKey }));
router.post('/push/subscribe', wrap(async (req, res) => {
  if (!push.subscribe(req.body || {})) throw auth.httpError(400, 'invalid push subscription');
  res.status(201).json({ ok: true });
}));
router.post('/push/unsubscribe', wrap(async (req, res) => {
  push.unsubscribe((req.body || {}).endpoint);
  res.json({ ok: true });
}));

// --- Admin simulate ----------------------------------------------------------------
const FORCED = {
  dot: { runs: 0 },
  one: { runs: 1 },
  four: { runs: 4 },
  six: { runs: 6 },
  wide: { extra: 'wide', runs: 0 },
  wicket: { runs: 0, wicket: 'bowled' },
};

router.post('/matches/:id/simulate', auth.authRequired, auth.adminRequired, wrap(async (req, res) => {
  const action = String((req.body || {}).action || 'ball');
  if (action === 'reset') {
    sim.resetMatch(req.params.id);
    return res.status(202).json({ ok: true, action });
  }
  const forced = action === 'ball' ? null : FORCED[action];
  if (action !== 'ball' && !forced) throw auth.httpError(400, `unknown action: ${action}`);
  const seq = await sim.step(req.params.id, forced);
  res.status(202).json({ ok: true, action, seq });
}));

module.exports = router;
