'use strict';

// Demo squads. The engine is data-driven, so stored state survives restarts.
const SQUADS = {
  India: [
    'Rohit Sharma', 'Shubman Gill', 'Virat Kohli', 'Shreyas Iyer',
    'Rishabh Pant', 'Hardik Pandya', 'Ravindra Jadeja', 'Kuldeep Yadav',
    'Jasprit Bumrah', 'Mohammed Siraj', 'Axar Patel',
  ],
  Australia: [
    'Travis Head', 'Matthew Short', 'Steve Smith', 'Glenn Maxwell',
    'Mitchell Marsh', 'Ashton Turner', 'Marcus Stoinis', 'Pat Cummins',
    'Adam Zampa', 'Josh Hazlewood', 'Mitchell Starc',
  ],
};

const OUT_TYPES = ['bowled', 'caught', 'leg before wicket', 'run out'];

class MatchEngine {
  constructor(id, home = 'India', away = 'Australia', overs = 20) {
    this.id = id;
    this.home = home;
    this.away = away;
    this.overs = overs;
    this.reset();
  }

  reset() {
    const first = Math.random() < 0.5 ? this.home : this.away;
    const second = first === this.home ? this.away : this.home;
    this.game = (this.game || 0) + 1;
    this.status = 'live';
    this.inningsIndex = 0;
    this.innings = [this._newInnings(first, second), this._newInnings(second, first)];
  }

  normalizeState() {
    if (!Array.isArray(this.innings) || this.innings.length !== 2) {
      this.reset();
    }
    if (!Number.isInteger(this.game)) this.game = 1;
    if (!['live', 'complete'].includes(this.status)) this.status = 'live';
    if (!Number.isInteger(this.inningsIndex) || this.inningsIndex < 0 || this.inningsIndex > 1) {
      this.inningsIndex = 0;
    }

    this.innings.forEach((inn, idx) => {
      const defaultInnings = this._newInnings(
        inn.battingTeam,
        inn.bowlingTeam,
      );
      const battingTeam = inn.battingTeam || defaultInnings.battingTeam;
      const bowlingTeam = inn.bowlingTeam || defaultInnings.bowlingTeam;
      inn.battingTeam = battingTeam;
      inn.bowlingTeam = bowlingTeam;
      inn.batters = inn.batters && typeof inn.batters === 'object' ? inn.batters : {};
      inn.bowlers = inn.bowlers && typeof inn.bowlers === 'object' ? inn.bowlers : {};
      inn.runs = Number.isFinite(inn.runs) ? inn.runs : 0;
      inn.wickets = Number.isFinite(inn.wickets) ? inn.wickets : 0;
      inn.legalBalls = Number.isFinite(inn.legalBalls) ? inn.legalBalls : 0;
      inn.overRuns = Number.isFinite(inn.overRuns) ? inn.overRuns : 0;
      inn.extras = inn.extras && typeof inn.extras === 'object'
        ? inn.extras
        : { wide: 0, noball: 0, byes: 0 };
      inn.overHistory = Array.isArray(inn.overHistory) ? inn.overHistory : [];

      const batSquad = SQUADS[battingTeam] || SQUADS.India;
      const bowlSquad = SQUADS[bowlingTeam] || SQUADS.Australia;
      batSquad.forEach((name) => {
        if (!inn.batters[name]) {
          inn.batters[name] = { runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: '' };
        }
      });
      bowlSquad.forEach((name) => {
        if (!inn.bowlers[name]) {
          inn.bowlers[name] = { balls: 0, runs: 0, wickets: 0, dots: 0 };
        }
      });

      if (!inn.batters[inn.striker]) inn.striker = batSquad[0];
      if (!inn.batters[inn.nonStriker] || inn.nonStriker === inn.striker) inn.nonStriker = batSquad[1];
      if (!Number.isInteger(inn.nextBat) || inn.nextBat < 2) inn.nextBat = 2;
      if (!inn.bowlers[inn.currentBowler]) inn.currentBowler = bowlSquad[bowlSquad.length - 1];
    });
  }

  _newInnings(battingTeam, bowlingTeam) {
    const batSquad = SQUADS[battingTeam] || SQUADS.India;
    const bowlSquad = SQUADS[bowlingTeam] || SQUADS.Australia;
    const batters = {};
    batSquad.forEach(n => { batters[n] = { runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: '' }; });
    const bowlers = {};
    bowlSquad.forEach(n => { bowlers[n] = { balls: 0, runs: 0, wickets: 0, dots: 0 }; });
    return {
      battingTeam, bowlingTeam,
      runs: 0, wickets: 0, legalBalls: 0, overRuns: 0,
      extras: { wide: 0, noball: 0, byes: 0 },
      batters, bowlers,
      striker: batSquad[0], nonStriker: batSquad[1], nextBat: 2,
      currentBowler: bowlSquad[10], lastBowler: null,
      overHistory: [],
      summary: null,
    };
  }

  get inn() { return this.innings[this.inningsIndex]; }

  _swapStrike() {
    const i = this.inn;
    const t = i.striker; i.striker = i.nonStriker; i.nonStriker = t;
  }

  // outcome: { runs, extra: 'wide'|'noball'|null, byes, wicket: type|null }
  // Returns a plain ball object (seq assigned by the store) or null if not live.
  deliver(outcome = {}) {
    if (this.status !== 'live') return null;
    const inn = this.inn;
    const extraType = outcome.extra || null;            // wide / noball => illegal delivery
    const byes = outcome.byes || 0;
    const batRuns = outcome.runs || 0;
    const teamRuns = batRuns + byes + (extraType ? 1 : 0);
    const legal = !extraType;

    const over = Math.floor(inn.legalBalls / 6);
    const ballInOver = inn.legalBalls % 6;
    const batter = inn.striker;
    const bowler = inn.currentBowler;

    inn.runs += teamRuns;
    if (!inn.extras) inn.extras = { wide: 0, noball: 0, byes: 0 };
    if (extraType === 'wide') inn.extras.wide += 1;
    if (extraType === 'noball') inn.extras.noball += 1;
    if (byes) inn.extras.byes += byes;

    const bt = inn.batters[batter];
    const prevRuns = bt.runs;
    bt.runs += batRuns;
    if (legal) bt.balls += 1;
    if (batRuns === 4) bt.fours = (bt.fours || 0) + 1;
    if (batRuns === 6) bt.sixes = (bt.sixes || 0) + 1;
    const milestone = prevRuns < 50 && bt.runs >= 50 ? 50 : prevRuns < 100 && bt.runs >= 100 ? 100 : null;

    const bw = inn.bowlers[bowler];
    if (legal) bw.balls += 1;
    bw.runs += batRuns + (extraType ? 1 : 0); // byes/leg-byes are not debited to the bowler
    if (teamRuns === 0 && legal) bw.dots = (bw.dots || 0) + 1;

    let wicket = null;
    if (outcome.wicket) {
      wicket = { type: outcome.wicket, playerOut: batter };
      bt.out = true;
      bt.dismissal = outcome.wicket === 'run out'
        ? 'run out'
        : outcome.wicket === 'lbw' || outcome.wicket === 'leg before wicket'
          ? `leg before wicket bowled ${bowler}`
          : outcome.wicket === 'caught'
            ? `caught off ${bowler}`
            : `bowled ${bowler}`;
      inn.wickets += 1;
      if (outcome.wicket !== 'run out') bw.wickets += 1;
      if (inn.wickets < 10) {
        inn.striker = (SQUADS[inn.battingTeam] || SQUADS.India)[inn.nextBat];
        inn.nextBat += 1;
      }
    }

    if (legal) inn.legalBalls += 1;
    if ((batRuns + byes) % 2 === 1) this._swapStrike(); // the penalty run is not run

    let event = 'normal';
    if (wicket) event = 'wicket';
    else if (batRuns === 6) event = 'six';
    else if (batRuns === 4) event = 'four';
    else if (teamRuns === 0) event = 'dot';

    inn.overRuns += teamRuns;

    const ball = {
      innings: this.inningsIndex + 1,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      over, ballInOver, batter, bowler,
      runs: teamRuns, batRuns,
      extras: {
        wide: extraType === 'wide',
        noball: extraType === 'noball',
        byes,
        label: extraType === 'wide' ? 'wd' : extraType === 'noball' ? 'nb' : (byes ? 'bye' : ''),
      },
      wicket, event,
      overSummary: null,
      matchContext: {
        score: inn.runs,
        wickets: inn.wickets,
        overs: overStr(inn.legalBalls),
        maxOvers: this.overs,
        batterRuns: bt.runs,
        batterBalls: bt.balls,
        bowlerWickets: bw.wickets,
        bowlerRuns: bw.runs,
        bowlerOvers: overStr(bw.balls),
        milestone,
        target: this.inningsIndex === 1 ? this.innings[0].runs + 1 : null,
        runsNeeded: this.inningsIndex === 1 ? Math.max(0, this.innings[0].runs + 1 - inn.runs) : null,
        ballsLeft: this.inningsIndex === 1 ? Math.max(0, this.overs * 6 - inn.legalBalls) : null,
      },
    };

    const ballsDone = inn.legalBalls >= this.overs * 6;
    const allOut = inn.wickets >= 10;
    const target = this.inningsIndex === 1 ? this.innings[0].runs + 1 : null;
    const chased = target != null && inn.runs >= target;

    const overComplete = legal && inn.legalBalls % 6 === 0;
    const inningsOver = ballsDone || allOut || chased;
    if (overComplete || inningsOver) {
      // A short final over is closed and scored too.
      ball.overSummary = { innings: this.inningsIndex + 1, over, runs: inn.overRuns };
      inn.overHistory.push(inn.overRuns);
      inn.overRuns = 0;
    }
    if (inningsOver) {
      ball.inningsEnded = this.inningsIndex + 1;
      this._endInnings();
    } else if (overComplete) {
      // Over complete and innings continues: swap strike, rotate the bowler.
      this._swapStrike();
      const squad = SQUADS[inn.bowlingTeam] || SQUADS.Australia;
      let idx = squad.indexOf(inn.currentBowler);
      do { idx = (idx + 1) % squad.length; } while (squad[idx] === inn.lastBowler);
      inn.lastBowler = inn.currentBowler;
      inn.currentBowler = squad[idx];
    }
    return ball;
  }

  _endInnings() {
    if (this.inningsIndex === 0) {
      this.inningsIndex = 1;
      this.innings[1].target = this.innings[0].runs + 1;
    } else {
      this.status = 'complete';
    }
  }
}

function overStr(legalBalls) { return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`; }

function resultText(e) {
  const a = e.innings[0], b = e.innings[1];
  if (b.runs >= a.runs + 1) return `${b.battingTeam} win by ${10 - b.wickets} wickets`;
  if (b.runs === a.runs) return 'Match tied';
  return `${a.battingTeam} win by ${a.runs - b.runs} runs`;
}

function computeAwards(e) {
  const a = e.innings[0], b = e.innings[1];
  let winner = null;
  let tied = false;
  let margin = '';
  if (b.runs >= a.runs + 1) {
    winner = b.battingTeam;
    const wktsLeft = 10 - b.wickets;
    margin = `by ${wktsLeft} wicket${wktsLeft === 1 ? '' : 's'}`;
  } else if (b.runs === a.runs) {
    tied = true;
    margin = 'Match tied';
  } else {
    winner = a.battingTeam;
    const runMargin = a.runs - b.runs;
    margin = `by ${runMargin} run${runMargin === 1 ? '' : 's'}`;
  }

  // Gather per-player batting and bowling stats across both innings
  const batMap = new Map();
  const bowlMap = new Map();
  e.innings.forEach((inn) => {
    Object.entries(inn.batters || {}).forEach(([name, st]) => {
      if (!st || (st.runs === 0 && st.balls === 0 && !st.out)) return;
      batMap.set(name, {
        name,
        team: inn.battingTeam,
        runs: st.runs || 0,
        balls: st.balls || 0,
        out: !!st.out,
        sr: st.balls ? +(st.runs / st.balls * 100).toFixed(1) : 0,
      });
    });
    Object.entries(inn.bowlers || {}).forEach(([name, st]) => {
      if (!st || (st.balls === 0 && st.runs === 0 && st.wickets === 0)) return;
      bowlMap.set(name, {
        name,
        team: inn.bowlingTeam,
        wickets: st.wickets || 0,
        runs: st.runs || 0,
        balls: st.balls || 0,
        overs: overStr(st.balls || 0),
        econ: st.balls ? +(st.runs / (st.balls / 6)).toFixed(2) : 0,
      });
    });
  });

  // Highest run scorer
  let highestScorer = null;
  for (const bStat of batMap.values()) {
    if (!highestScorer || bStat.runs > highestScorer.runs ||
      (bStat.runs === highestScorer.runs && bStat.sr > highestScorer.sr)) {
      highestScorer = bStat;
    }
  }

  // Highest wicket-taker
  let highestWicketTaker = null;
  for (const bwStat of bowlMap.values()) {
    if (!highestWicketTaker || bwStat.wickets > highestWicketTaker.wickets ||
      (bwStat.wickets === highestWicketTaker.wickets && bwStat.runs < highestWicketTaker.runs)) {
      highestWicketTaker = bwStat;
    }
  }

  // Player of the match: balanced batting + bowling MVP score with slight winning-team boost
  const allNames = new Set([...batMap.keys(), ...bowlMap.keys()]);
  let playerOfTheMatch = null;
  let bestScore = -Infinity;
  for (const name of allNames) {
    const bt = batMap.get(name);
    const bw = bowlMap.get(name);
    const team = (bt && bt.team) || (bw && bw.team) || e.home;
    const batPts = bt ? bt.runs * 1.1 + (bt.balls >= 6 && bt.sr >= 130 ? (bt.sr - 120) * 0.12 : 0) : 0;
    const bowlPts = bw ? bw.wickets * 24 + (bw.balls >= 6 ? Math.max(-8, (8 - bw.econ) * 2.2) : 0) : 0;
    const winBonus = winner && team === winner ? 10 : 0;
    const score = batPts + bowlPts + winBonus;
    if (score > bestScore) {
      bestScore = score;
      const parts = [];
      if (bt && (bt.runs > 0 || bt.balls > 0)) parts.push(`${bt.runs} (${bt.balls})`);
      if (bw && bw.balls > 0) parts.push(`${bw.wickets}/${bw.runs} (${bw.overs})`);
      playerOfTheMatch = {
        name,
        team,
        summary: parts.join(' · ') || 'All-round impact',
        runs: bt ? bt.runs : 0,
        balls: bt ? bt.balls : 0,
        wickets: bw ? bw.wickets : 0,
        bowlRuns: bw ? bw.runs : 0,
        bowlOvers: bw ? bw.overs : '0.0',
        impactScore: Math.round(score),
      };
    }
  }

  return {
    winner,
    tied,
    margin,
    result: resultText(e),
    inningsSummary: e.innings.map(i => ({
      team: i.battingTeam,
      runs: i.runs,
      wickets: i.wickets,
      overs: overStr(i.legalBalls),
    })),
    scorecards: buildScorecards(e),
    playerOfTheMatch,
    highestScorer,
    highestWicketTaker,
  };
}

function buildScorecards(e) {
  return e.innings.map((inn, idx) => {
    const isActiveInn = e.status === 'live' && idx === e.inningsIndex;
    const isStarted = inn.legalBalls > 0 || inn.runs > 0 || inn.wickets > 0 || isActiveInn;
    const batSquad = SQUADS[inn.battingTeam] || Object.keys(inn.batters || {});
    const bowlSquad = SQUADS[inn.bowlingTeam] || Object.keys(inn.bowlers || {});

    const batters = batSquad.map(name => {
      const st = (inn.batters && inn.batters[name]) || { runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: '' };
      const isAtCrease = isActiveInn && (name === inn.striker || name === inn.nonStriker);
      const batted = st.balls > 0 || st.runs > 0 || st.out || isAtCrease;
      let statusText = isStarted ? 'did not bat' : 'yet to bat';
      if (st.out) statusText = st.dismissal || 'out';
      else if (batted) statusText = isAtCrease ? 'batting*' : 'not out';
      return {
        name,
        runs: st.runs || 0,
        balls: st.balls || 0,
        fours: st.fours || 0,
        sixes: st.sixes || 0,
        sr: st.balls ? +((st.runs / st.balls) * 100).toFixed(1) : 0,
        out: !!st.out,
        batted,
        onStrike: isActiveInn && name === inn.striker,
        statusText,
      };
    });

    const bowlers = bowlSquad.map(name => {
      const bw = (inn.bowlers && inn.bowlers[name]) || { balls: 0, runs: 0, wickets: 0, dots: 0 };
      return {
        name,
        balls: bw.balls || 0,
        overs: overStr(bw.balls || 0),
        runs: bw.runs || 0,
        wickets: bw.wickets || 0,
        dots: bw.dots || 0,
        econ: bw.balls ? +((bw.runs / (bw.balls / 6))).toFixed(2) : 0,
      };
    });

    const ex = inn.extras || { wide: 0, noball: 0, byes: 0 };
    const extrasTotal = (ex.wide || 0) + (ex.noball || 0) + (ex.byes || 0);
    return {
      innings: idx + 1,
      team: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: overStr(inn.legalBalls),
      runRate: inn.legalBalls ? +(inn.runs / (inn.legalBalls / 6)).toFixed(2) : 0,
      extras: { wide: ex.wide || 0, noball: ex.noball || 0, byes: ex.byes || 0, total: extrasTotal },
      started: isStarted,
      batters,
      bowlers,
      summary: inn.summary || null,
    };
  });
}

function buildInningsFacts(e, inningsIdx) {
  const inn = e.innings[inningsIdx];
  if (!inn) return null;
  const batters = Object.entries(inn.batters || {})
    .filter(([, b]) => b.balls > 0 || b.runs > 0)
    .sort((a, b) => b[1].runs - a[1].runs || a[1].balls - b[1].balls);
  const bowlers = Object.entries(inn.bowlers || {})
    .filter(([, b]) => b.balls > 0)
    .sort((a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs);
  const totalFours = batters.reduce((s, [, b]) => s + (b.fours || 0), 0);
  const totalSixes = batters.reduce((s, [, b]) => s + (b.sixes || 0), 0);
  const bestOver = (inn.overHistory || []).length ? Math.max(...inn.overHistory) : 0;
  const bestOverIdx = (inn.overHistory || []).length ? inn.overHistory.indexOf(bestOver) + 1 : null;
  return {
    innings: inningsIdx + 1,
    team: inn.battingTeam,
    bowlingTeam: inn.bowlingTeam,
    runs: inn.runs,
    wickets: inn.wickets,
    overs: overStr(inn.legalBalls),
    runRate: inn.legalBalls ? +(inn.runs / (inn.legalBalls / 6)).toFixed(2) : 0,
    topBatter: batters[0] ? { name: batters[0][0], runs: batters[0][1].runs, balls: batters[0][1].balls, fours: batters[0][1].fours || 0, sixes: batters[0][1].sixes || 0 } : null,
    bestBowler: bowlers[0] ? { name: bowlers[0][0], wickets: bowlers[0][1].wickets, runs: bowlers[0][1].runs, overs: overStr(bowlers[0][1].balls) } : null,
    totalFours,
    totalSixes,
    biggestOver: bestOverIdx ? { over: bestOverIdx, runs: bestOver } : null,
    targetSet: inningsIdx === 0 ? inn.runs + 1 : null,
  };
}

// API-facing scoreboard summary, derived from engine state.
function snapshot(e) {
  const innings = e.innings.map((i, idx) => ({
    team: i.battingTeam,
    runs: i.runs,
    wickets: i.wickets,
    overs: overStr(i.legalBalls),
    runRate: i.legalBalls ? +(i.runs / (i.legalBalls / 6)).toFixed(2) : 0,
    target: idx === 1 ? e.innings[0].runs + 1 : null,
    batting: idx === e.inningsIndex && e.status === 'live',
    summary: i.summary || null,
  }));
  const cur = e.innings[e.inningsIndex];
  return {
    id: e.id,
    homeTeam: e.home,
    awayTeam: e.away,
    oversLimit: e.overs,
    status: e.status,
    innings,
    current: {
      innings: e.inningsIndex + 1,
      over: overStr(cur.legalBalls),
      legalBalls: cur.legalBalls,
      battingTeam: cur.battingTeam,
      bowlingTeam: cur.bowlingTeam,
      striker: cur.striker,
      nonStriker: cur.nonStriker,
      bowler: cur.currentBowler,
      strikerStats: cur.batters[cur.striker],
      nonStrikerStats: cur.batters[cur.nonStriker],
      bowlerStats: cur.bowlers[cur.currentBowler],
    },
    scorecards: buildScorecards(e),
    result: e.status === 'complete' ? resultText(e) : null,
    awards: e.status === 'complete' ? computeAwards(e) : null,
  };
}

module.exports = {
  MatchEngine, SQUADS, OUT_TYPES, snapshot, resultText, computeAwards,
  buildScorecards, buildInningsFacts, overStr,
};
