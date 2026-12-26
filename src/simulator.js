'use strict';
const db = require('./db');
const { MatchEngine, snapshot, resultText, computeAwards, buildInningsFacts } = require('./match');
const store = require('./store');
const push = require('./push');
const hub = require('./hub');
const { commentaryFor, simChatText, summarizeInnings } = require('./llm');

const engines = new Map(); // in-process cache; DB is the source of truth
const reactionCounts = new Map(); // matchId -> Map(msgId -> { emoji: count })

const SIM_FANS = [
  { name: 'Aarav_IND', team: 'IND', color: '#38bdf8' },
  { name: 'PriyaFromPune', team: 'IND', color: '#60a5fa' },
  { name: 'KabirCricket', team: 'IND', color: '#22c55e' },
  { name: 'Ananya_BLR', team: 'IND', color: '#38bdf8' },
  { name: 'Liam_MCG', team: 'AUS', color: '#fbbf24' },
  { name: 'Chloe_Sydney', team: 'AUS', color: '#facc15' },
  { name: 'NoahB_Aus', team: 'AUS', color: '#f59e0b' },
  { name: 'DevMumbai', team: 'IND', color: '#0ea5e9' },
  { name: 'Riya_Delhi', team: 'IND', color: '#38bdf8' },
  { name: 'Jack_Perth', team: 'AUS', color: '#fbbf24' },
  { name: 'Vikram_Chn', team: 'IND', color: '#22d3ee' },
  { name: 'Maya_Hyd', team: 'IND', color: '#38bdf8' },
];

let simChatSeq = 1;
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

async function publishSimChat(matchId, ball, eventKind, battingTeamOverride = '') {
  const e = getEngine(matchId);
  const snap = snapshot(e);
  // Prefer a fan who reacts strongly to the batting side on big moments
  let fanPool = SIM_FANS;
  const batTeam = battingTeamOverride || (ball && ball.battingTeam) || (snap.current && snap.current.battingTeam) || '';
  if (eventKind === 'six' || eventKind === 'four') {
    const loyal = SIM_FANS.filter(f => (f.team === 'IND' && /india/i.test(batTeam)) || (f.team === 'AUS' && /austral/i.test(batTeam)));
    if (loyal.length && Math.random() < 0.72) fanPool = loyal;
  }
  const fan = pick(fanPool);

  const { text, source } = await simChatText(snap, ball, eventKind, fan);
  const id = `sim-${Date.now()}-${simChatSeq++}`;
  const defaultEmojis = eventKind === 'six' ? ['🔥', '🙌'] : eventKind === 'wicket' ? ['😱', '👏'] : eventKind === 'four' ? ['👏', '🔥'] : ['🔥'];
  const reactions = {};
  defaultEmojis.forEach(em => { reactions[em] = 1 + Math.floor(Math.random() * 4); });
  if (!reactionCounts.has(matchId)) reactionCounts.set(matchId, new Map());
  reactionCounts.get(matchId).set(id, reactions);

  hub.publish(matchId, {
    type: 'chat',
    id,
    name: fan.name,
    team: fan.team,
    avatarColor: fan.color,
    text,
    source,
    simulated: true,
    reactions,
    created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
  });
}

function addReaction(matchId, msgId, emoji) {
  if (!reactionCounts.has(matchId)) reactionCounts.set(matchId, new Map());
  const map = reactionCounts.get(matchId);
  if (!map.has(msgId)) map.set(msgId, {});
  const counts = map.get(msgId);
  counts[emoji] = (counts[emoji] || 0) + 1;
  hub.publish(matchId, { type: 'chat_reaction', id: msgId, emoji, count: counts[emoji], counts });
  return counts;
}

function upsertMatchRow(e) {
  db.prepare(`INSERT INTO matches (id, home_team, away_team, status, state) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET status = excluded.status, state = excluded.state`)
    .run(e.id, e.home, e.away, e.status, JSON.stringify(e));
}

function saveState(e) {
  db.prepare("UPDATE matches SET status = ?, state = ?, updated_at = datetime('now') WHERE id = ?")
    .run(e.status, JSON.stringify(e), e.id);
}

// Rehydrate an engine from persisted state (prototype methods are not serialized).
function getEngine(matchId) {
  // With several instances the database is the only source of truth.
  if (!hub.shared() && engines.has(matchId)) return engines.get(matchId);
  let e;
  const row = db.prepare('SELECT state, home_team, away_team FROM matches WHERE id = ?').get(matchId);
  if (row && row.state) {
    e = Object.assign(Object.create(MatchEngine.prototype), JSON.parse(row.state));
    e.normalizeState();
    saveState(e);
  } else {
    e = new MatchEngine(matchId, (row && row.home_team) || 'India', (row && row.away_team) || 'Australia');
    upsertMatchRow(e);
  }
  engines.set(matchId, e);
  return e;
}

function randomOutcome() {
  const r = Math.random();
  if (r < 0.015) return { wicket: ['bowled', 'caught', 'leg before wicket', 'run out'][Math.floor(Math.random() * 4)], runs: 0 };
  if (r < 0.030) return { extra: 'wide', runs: 0 };
  if (r < 0.045) return { extra: 'noball', runs: 0 };
  if (r < 0.058) return { runs: 0, byes: 1 };
  if (r < 0.440) return { runs: 0 };
  if (r < 0.730) return { runs: 1 };
  if (r < 0.860) return { runs: 2 };
  if (r < 0.885) return { runs: 3 };
  if (r < 0.955) return { runs: 4 };
  return { runs: 6 };
}

function triggerInningsSummary(matchId, e, completedInningsNum) {
  const idx = completedInningsNum - 1;
  const facts = buildInningsFacts(e, idx);
  if (!facts) return;
  const game = e.game;
  summarizeInnings(facts)
    .then(({ highlights, source }) => {
      const summary = {
        innings: completedInningsNum,
        team: facts.team,
        runs: facts.runs,
        wickets: facts.wickets,
        overs: facts.overs,
        highlights,
        source,
      };
      if (hub.shared()) e = getEngine(matchId);
      if (e.game === game && e.innings[idx]) {
        e.innings[idx].summary = summary;
        saveState(e);
      }
      hub.publish(matchId, { type: 'innings_summary', ...summary });
    })
    .catch(() => {});
}

// Core delivery pipeline, shared by the simulator loop and the admin simulate route.
// Order matters: persist -> save state -> broadcast -> (async commentary/scoring/summary side-effects).
async function step(matchId, forcedOutcome) {
  // One write transaction, so two instances can never produce the same ball or seq.
  const done = db.transaction(() => {
    const e = getEngine(matchId);
    if (e.status !== 'live') return null;
    const ball = e.deliver(forcedOutcome || randomOutcome());
    if (!ball) return null;
    const seq = store.persistBall(matchId, ball);
    saveState(e);
    return { e, ball, seq };
  }).immediate();
  if (!done) return null;
  const { e, ball, seq } = done;
  const payload = store.ballToPayload(store.getBall(matchId, seq));
  payload.battingTeam = ball.battingTeam;
  payload.bowlingTeam = ball.bowlingTeam;
  hub.publish(matchId, payload);
  if (ball.wicket) push.sendWicket(payload);

  // Trigger context-aware live fan chat reactions on big moments (skipped during rapid unit tests)
  if (process.env.KRIKBUZZ_SIM !== 'off') {
    if (ball.wicket) setTimeout(() => { publishSimChat(matchId, payload, 'wicket', ball.battingTeam).catch(() => {}); }, 700).unref?.();
    else if (ball.batRuns === 6) setTimeout(() => { publishSimChat(matchId, payload, 'six', ball.battingTeam).catch(() => {}); }, 650).unref?.();
    else if (ball.batRuns === 4) setTimeout(() => { publishSimChat(matchId, payload, 'four', ball.battingTeam).catch(() => {}); }, 750).unref?.();
    else if (ball.extras.wide && Math.random() < 0.45) setTimeout(() => { publishSimChat(matchId, payload, 'wide', ball.battingTeam).catch(() => {}); }, 900).unref?.();
  }

  if (ball.overSummary) {
    const fanOver = ball.overSummary.over + 1; // balls store 0-based overs; fans count from 1
    const scored = store.scoreOver(matchId, ball.overSummary.innings, fanOver);
    hub.publish(matchId, { type: 'over', innings: ball.overSummary.innings, over: fanOver, runs: ball.overSummary.runs, actualBucket: scored.actualBucket });
    if (process.env.KRIKBUZZ_SIM !== 'off' && Math.random() < 0.65) {
      setTimeout(() => { publishSimChat(matchId, payload, 'over', ball.battingTeam).catch(() => {}); }, 1400).unref?.();
    }
  }

  if (ball.inningsEnded) {
    triggerInningsSummary(matchId, e, ball.inningsEnded);
  }

  if (e.status === 'complete') {
    const awards = computeAwards(e);
    hub.publish(matchId, { type: 'match_complete', result: resultText(e), awards });
    if (process.env.KRIKBUZZ_SIM !== 'off') {
      setTimeout(() => { publishSimChat(matchId, payload, 'complete', ball.battingTeam).catch(() => {}); }, 800).unref?.();
    }
  }

  // Async commentary: the ball is already persisted and delivered. Failures are swallowed.
  commentaryFor(ball)
    .then(({ text, source }) => {
      db.prepare('UPDATE balls SET commentary = ? WHERE match_id = ? AND seq = ?').run(text, matchId, seq);
      hub.publish(matchId, { type: 'commentary', seq, text, source });
    })
    .catch(() => {});
  return seq;
}

function resetMatch(matchId) {
  const e = getEngine(matchId);
  e.reset();
  saveState(e);
  hub.publish(matchId, { type: 'match_reset', game: e.game, message: 'New match starting — same teams, fresh pitch.' });
}

function startSimulator() {
  // Ensure the persistent demo match exists.
  getEngine('demo');
  if (process.env.KRIKBUZZ_SIM === 'off') {
    console.log('[krikbuzz] simulator disabled (KRIKBUZZ_SIM=off)');
    return;
  }
  const interval = Math.min(Number(process.env.SIM_INTERVAL_MS) || 2600, 2600); // plus jitter stays under 3s
  const loop = async () => {
    try {
      if (await hub.isLeader()) {
        if (getEngine('demo').status === 'complete') resetMatch('demo'); // loop with no pause
        await step('demo');
      }
    } catch (e) { console.error('[krikbuzz] simulator step failed:', e.message); }
    setTimeout(loop, interval + Math.floor(Math.random() * 300)).unref?.();
  };
  setTimeout(loop, 800).unref?.();

  // Ambient live fan chat loop grounded in the real-time match score
  const chatLoop = () => {
    hub.isLeader().then(yes => yes && publishSimChat('demo', null, 'ambient')).catch(() => {});
    setTimeout(chatLoop, 7500 + Math.floor(Math.random() * 5000)).unref?.();
  };
  setTimeout(chatLoop, 2400).unref?.();

  console.log(`[krikbuzz] demo simulator running (1 ball ~ every ${interval}ms, loops forever)`);
}

// Scoreboard snapshot enriched with per-player extras from the balls table.
function getSnapshot(matchId) {
  const e = getEngine(matchId);
  const snap = snapshot(e);
  snap.game = e.game;
  const first = db.prepare('SELECT MIN(seq) AS s, COUNT(*) AS c FROM balls WHERE match_id = ? AND game = ?').get(matchId, e.game);
  snap.gameStartSeq = first.c ? first.s
    : db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM balls WHERE match_id = ?').get(matchId).s;
  try {
    const c = snap.current;
    const se = c.strikerStats || {};
    const ne = c.nonStrikerStats || {};
    c.strikerExtras = (se.fours != null || se.sixes != null)
      ? { fours: se.fours || 0, sixes: se.sixes || 0 }
      : store.playerExtras(matchId, c.innings, c.striker);
    c.nonStrikerExtras = (ne.fours != null || ne.sixes != null)
      ? { fours: ne.fours || 0, sixes: ne.sixes || 0 }
      : store.playerExtras(matchId, c.innings, c.nonStriker);
    const be = c.bowlerStats || {};
    c.bowlerExtras = be.dots != null
      ? { dots: be.dots || 0 }
      : store.bowlerExtras(matchId, c.bowler);
  } catch { /* extras are cosmetic; never break the scoreboard */ }
  return snap;
}

module.exports = { startSimulator, step, resetMatch, getEngine, snapshot, getSnapshot, addReaction, publishSimChat };
