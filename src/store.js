'use strict';
const db = require('./db');

function currentGame(matchId) {
  const row = db.prepare('SELECT state FROM matches WHERE id = ?').get(matchId);
  return row ? JSON.parse(row.state).game || 1 : 1;
}

function describeBall(b) {
  const bits = [];
  if (b.wicket) bits.push(`WICKET (${b.wicket.type})`);
  if (b.extras && b.extras.wide) bits.push('wide');
  if (b.extras && b.extras.noball) bits.push('no ball');
  if (b.extras && b.extras.byes) bits.push(`${b.extras.byes} bye${b.extras.byes > 1 ? 's' : ''}`);
  if (b.batRuns > 0) bits.push(`${b.batRuns} run${b.batRuns > 1 ? 's' : ''}`);
  if (!bits.length) bits.push('dot ball');
  return `${b.over}.${b.ballInOver} ${b.batter} versus ${b.bowler}: ${bits.join(', ')}`;
}

const insertBallTx = db.transaction((matchId, ball) => {
  const { s } = db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM balls WHERE match_id = ?').get(matchId);
  db.prepare(`INSERT INTO balls (match_id, seq, innings, over, ball_in_over, batter, bowler, runs, extras, wicket, event, game)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(matchId, s, ball.innings, ball.over, ball.ballInOver, ball.batter, ball.bowler,
      ball.runs, JSON.stringify(ball.extras), ball.wicket ? JSON.stringify(ball.wicket) : null, ball.event, currentGame(matchId));
  db.prepare("UPDATE matches SET updated_at = datetime('now') WHERE id = ?").run(matchId);
  return s;
});

function persistBall(matchId, ball) { return insertBallTx(matchId, ball); }

function getBall(matchId, seq) {
  return db.prepare('SELECT * FROM balls WHERE match_id = ? AND seq = ?').get(matchId, seq);
}

function ballToPayload(row) {
  const extras = JSON.parse(row.extras);
  const batRuns = row.runs - (extras.wide ? 1 : 0) - (extras.noball ? 1 : 0) - (extras.byes || 0);
  return {
    type: 'ball',
    seq: row.seq,
    game: row.game,
    innings: row.innings,
    over: row.over,
    ballInOver: row.ball_in_over,
    batter: row.batter,
    bowler: row.bowler,
    runs: row.runs,
    batRuns,
    extras,
    wicket: row.wicket ? JSON.parse(row.wicket) : null,
    event: row.event,
    commentary: row.commentary,
  };
}

function ballsSince(matchId, since) {
  return db.prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
    .all(matchId, since);
}

const BUCKETS = ['0-5', '6-10', '11+'];
function bucketFor(runs) { return runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+'; }

// Score all predictions for a completed over. Runs are recomputed from the
// persisted balls table (single source of truth), not from engine memory.
function scoreOver(matchId, innings, over) {
  // `over` is 1-based (fan-facing). Balls store the 0-based over index.
  const { r } = db.prepare('SELECT COALESCE(SUM(runs), 0) AS r FROM balls WHERE match_id = ? AND game = ? AND innings = ? AND over = ?')
    .get(matchId, currentGame(matchId), innings, over - 1);
  const game = currentGame(matchId);
  const actual = bucketFor(r);
  const tx = db.transaction(() => {
    const rows = db.prepare('SELECT user_id, bucket FROM predictions WHERE match_id = ? AND game = ? AND innings = ? AND over = ?')
      .all(matchId, game, innings, over);
    let awarded = 0;
    for (const row of rows) {
      const d = Math.abs(BUCKETS.indexOf(row.bucket) - BUCKETS.indexOf(actual));
      const pts = d === 0 ? 10 : d === 1 ? 3 : 0;
      if (pts > 0) {
        db.prepare('UPDATE predictions SET points = ? WHERE match_id = ? AND game = ? AND user_id = ? AND innings = ? AND over = ?')
          .run(pts, matchId, game, row.user_id, innings, over);
        awarded += 1;
      }
    }
    return awarded;
  });
  const awarded = tx();
  return { runs: r, actualBucket: actual, awarded };
}

const insertPredictionStmt = db.prepare(
  'INSERT INTO predictions (match_id, game, user_id, innings, over, bucket) VALUES (?, ?, ?, ?, ?, ?)');

function addPrediction(matchId, userId, innings, over, bucket) {
  insertPredictionStmt.run(matchId, currentGame(matchId), userId, innings, over, bucket);
}

// Lock status for a target innings/over, derived from the persisted engine state.
function matchStatus(matchId) {
  const row = db.prepare('SELECT state FROM matches WHERE id = ?').get(matchId);
  if (!row) return null;
  const e = JSON.parse(row.state);
  const cur = e.innings[e.inningsIndex];
  return {
    status: e.status,
    inningsIndex: e.inningsIndex,
    currentInnings: e.inningsIndex + 1,
    currentOver: Math.floor(cur.legalBalls / 6),
    legalBalls: cur.legalBalls,
    overs: e.overs,
    game: e.game || 1,
  };
}

function getLeaderboard(matchId) {
  return db.prepare(`
    SELECT u.name AS name, SUM(p.points) AS points, COUNT(*) AS predictions
    FROM predictions p JOIN users u ON u.id = p.user_id
    WHERE p.match_id = ?
    GROUP BY p.user_id ORDER BY points DESC, predictions DESC, u.name ASC LIMIT 50`)
    .all(matchId);
}

function countRecentChat(matchId, userId, seconds) {
  return db.prepare(`SELECT COUNT(*) AS c FROM chat
    WHERE match_id = ? AND user_id = ? AND created_at > datetime('now', ?)`)
    .get(matchId, userId, `-${seconds} seconds`).c;
}

function addChat(matchId, userId, name, text) {
  const info = db.prepare('INSERT INTO chat (match_id, user_id, name, text) VALUES (?, ?, ?, ?)')
    .run(matchId, userId, name, text);
  return { id: info.lastInsertRowid, match_id: matchId, user_id: userId, name, text };
}

function recentChat(matchId, limit = 50) {
  return db.prepare('SELECT id, name, text, created_at FROM chat WHERE match_id = ? ORDER BY id DESC LIMIT ?')
    .all(matchId, limit).reverse();
}

function listMatches() {
  return db.prepare('SELECT id, home_team, away_team, status FROM matches ORDER BY id').all();
}

// Grounded context for "Ask the match". Everything below comes from the
// database - the LLM is explicitly forbidden from adding facts of its own.
function buildContext(matchId) {
  const row = db.prepare('SELECT state FROM matches WHERE id = ?').get(matchId);
  if (!row) return null;
  const e = JSON.parse(row.state);
  const maxOvers = e.overs || 20;
  const lines = [];
  lines.push(`Match: ${e.home} vs ${e.away} (${maxOvers}-over T20). Status: ${e.status}.`);
  e.innings.forEach((i, idx) => {
    const overs = `${Math.floor(i.legalBalls / 6)}.${i.legalBalls % 6}`;
    const rr = i.legalBalls ? (i.runs / (i.legalBalls / 6)).toFixed(2) : '0.00';
    let head = `Innings ${idx + 1}: ${i.battingTeam} ${i.runs}/${i.wickets} in ${overs} overs (Run Rate ${rr})`;
    if (idx === 1) {
      const target = e.innings[0].runs + 1;
      const need = Math.max(0, target - i.runs);
      const ballsLeft = Math.max(0, maxOvers * 6 - i.legalBalls);
      const reqRR = ballsLeft ? (need / (ballsLeft / 6)).toFixed(2) : '0.00';
      head += `, target ${target}`;
      if (e.status === 'live' && e.inningsIndex === 1) {
        head += `, need ${need} off ${ballsLeft} balls (Required Run Rate ${reqRR})`;
      }
    }
    lines.push(head + '.');

    const batters = Object.entries(i.batters || {})
      .filter(([, b]) => b.balls > 0 || b.runs > 0 || b.out)
      .sort((a, b) => b[1].runs - a[1].runs || a[1].balls - b[1].balls);
    if (batters.length) {
      const batList = batters.map(([name, b]) => {
        const sr = b.balls ? ((b.runs / b.balls) * 100).toFixed(1) : '0.0';
        const status = b.out ? (b.dismissal || 'out') : 'not out';
        const bdry = (b.fours || b.sixes) ? `, ${b.fours || 0} fours, ${b.sixes || 0} sixes` : '';
        return `${name}: ${b.runs} runs off ${b.balls} balls (Strike Rate ${sr}${bdry}, ${status})`;
      }).join(' | ');
      lines.push(`  Batting (${i.battingTeam}): ${batList}`);
      lines.push(`  Top scorer (${i.battingTeam}): ${batters[0][0]} ${batters[0][1].runs} runs off ${batters[0][1].balls} balls.`);
    }

    const bowlers = Object.entries(i.bowlers || {})
      .filter(([, b]) => b.balls > 0 || b.wickets > 0 || b.runs > 0)
      .sort((a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs);
    if (bowlers.length) {
      const bowlList = bowlers.map(([name, b]) => {
        const ov = `${Math.floor(b.balls / 6)}.${b.balls % 6}`;
        const econ = b.balls ? (b.runs / (b.balls / 6)).toFixed(2) : '0.00';
        return `${name}: ${b.wickets}/${b.runs} (${ov} overs, Economy ${econ})`;
      }).join(' | ');
      lines.push(`  Bowling (${i.bowlingTeam}): ${bowlList}`);
    }

    if (i.overHistory && i.overHistory.length) {
      lines.push(`  Over runs (${i.battingTeam}): ${i.overHistory.map((r, k) => `Over ${k + 1}: ${r} runs`).join(', ')}.`);
    }
    if (i.extras) {
      const tot = (i.extras.wide || 0) + (i.extras.noball || 0) + (i.extras.byes || 0);
      if (tot > 0) lines.push(`  Extras (${i.battingTeam}): ${tot} (wides ${i.extras.wide || 0}, no balls ${i.extras.noball || 0}, byes ${i.extras.byes || 0}).`);
    }
  });
  if (e.status === 'live') {
    const c = e.innings[e.inningsIndex];
    const overNum = Math.floor(c.legalBalls / 6) + 1;
    const phase = overNum <= 6 ? 'Powerplay' : overNum <= 15 ? 'Middle overs' : 'Death overs';
    const bs = c.bowlers[c.currentBowler] || { wickets: 0, runs: 0, balls: 0 };
    const ss = c.batters[c.striker] || { runs: 0, balls: 0 };
    const ns = c.batters[c.nonStriker] || { runs: 0, balls: 0 };
    lines.push(`Right now (${phase}, Innings ${e.inningsIndex + 1}): ${c.battingTeam} batting. Striker: ${c.striker} (${ss.runs}* off ${ss.balls} balls). Non-striker: ${c.nonStriker} (${ns.runs}* off ${ns.balls} balls). Bowler: ${c.currentBowler} (${bs.wickets}/${bs.runs} in ${Math.floor(bs.balls / 6)}.${bs.balls % 6} overs).`);
  }
  const last = db.prepare('SELECT * FROM balls WHERE match_id = ? AND game = ? ORDER BY seq DESC LIMIT 12').all(matchId, e.game || 1).reverse();
  if (last.length) {
    lines.push('Recent deliveries: ' + last.map(r => {
      const extras = JSON.parse(r.extras);
      const batRuns = r.runs - (extras.wide ? 1 : 0) - (extras.noball ? 1 : 0) - (extras.byes || 0);
      return describeBall({
        over: r.over, ballInOver: r.ball_in_over, batter: r.batter, bowler: r.bowler,
        batRuns, extras, wicket: r.wicket ? JSON.parse(r.wicket) : null,
      });
    }).join('; ') + '.');
  }
  if (e.status === 'complete') {
    const a = e.innings[0], b = e.innings[1];
    if (b.runs >= a.runs + 1) lines.push(`Result: ${b.battingTeam} won by ${10 - b.wickets} wickets.`);
    else if (b.runs === a.runs) lines.push('Result: Match tied.');
    else lines.push(`Result: ${a.battingTeam} won by ${a.runs - b.runs} runs.`);
  }
  return lines.join('\n');
}

// Per-player display extras for the scorecard (4s/6s for batters, dots for bowlers).
function playerExtras(matchId, innings, name) {
  const rows = db.prepare('SELECT runs, extras FROM balls WHERE match_id = ? AND game = ? AND innings = ? AND batter = ?')
    .all(matchId, currentGame(matchId), innings, name);
  let fours = 0, sixes = 0;
  for (const r of rows) {
    const ex = JSON.parse(r.extras);
    const bat = r.runs - (ex.wide ? 1 : 0) - (ex.noball ? 1 : 0) - (ex.byes || 0);
    if (bat === 4) fours++;
    if (bat === 6) sixes++;
  }
  return { fours, sixes };
}

function bowlerExtras(matchId, name) {
  const rows = db.prepare('SELECT runs FROM balls WHERE match_id = ? AND game = ? AND bowler = ?').all(matchId, currentGame(matchId), name);
  return { dots: rows.filter(r => r.runs === 0).length };
}

// True once any delivery (legal or not) of this over has been bowled. over is 1-based.
function overStarted(matchId, game, innings, over) {
  return !!db.prepare('SELECT 1 FROM balls WHERE match_id = ? AND game = ? AND innings = ? AND over = ? LIMIT 1')
    .get(matchId, game, innings, over - 1);
}

module.exports = {
  currentGame, overStarted,
  describeBall, persistBall, getBall, ballToPayload, ballsSince,
  playerExtras, bowlerExtras,
  scoreOver, bucketFor, BUCKETS, addPrediction, matchStatus,
  getLeaderboard, countRecentChat, addChat, recentChat, listMatches, buildContext,
};
