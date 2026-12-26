'use strict';
process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'test-secret';
const test = require('node:test');
const assert = require('node:assert');
const { MatchEngine, snapshot, computeAwards, buildInningsFacts } = require('../src/match');
const { localCommentary, localSimChat } = require('../src/llm');

test('legal balls only count toward overs; wides and no-balls do not', () => {
  const e = new MatchEngine('test');
  e.deliver({ runs: 1 });                    // legal: 1 run
  e.deliver({ extra: 'wide', runs: 0 });     // illegal: +1 extra
  e.deliver({ extra: 'noball', runs: 0 });   // illegal: +1 extra
  e.deliver({ runs: 2 });                    // legal: 2 runs
  const inn = e.innings[0];
  assert.strictEqual(inn.runs, 1 + 1 + 1 + 2); // 5 total
  assert.strictEqual(inn.legalBalls, 2);
  assert.strictEqual(snapshot(e).innings[0].overs, '0.2');
});

test('over rotates after 6 legal balls, strike swaps, bowler rotates', () => {
  const e = new MatchEngine('test');
  const firstBowler = e.innings[0].currentBowler;
  const firstStriker = e.innings[0].striker;
  const firstNonStriker = e.innings[0].nonStriker;
  for (let i = 0; i < 6; i++) e.deliver({ runs: 0 });
  const inn = e.innings[0];
  assert.strictEqual(inn.legalBalls, 6);
  assert.strictEqual(snapshot(e).innings[0].overs, '1.0');
  assert.strictEqual(inn.overHistory.length, 1);
  assert.notStrictEqual(inn.currentBowler, firstBowler);
  assert.strictEqual(inn.striker, firstNonStriker);
  assert.strictEqual(inn.nonStriker, firstStriker);
});

test('wicket increments wickets, new batter arrives, innings ends at 10', () => {
  const e = new MatchEngine('test');
  for (let i = 0; i < 9; i++) e.deliver({ wicket: 'bowled', runs: 0 });
  assert.strictEqual(e.innings[0].wickets, 9);
  const last = e.deliver({ wicket: 'bowled', runs: 0 });
  assert.strictEqual(last.inningsEnded, 1);
  assert.strictEqual(e.innings[0].wickets, 10);
  assert.strictEqual(e.inningsIndex, 1);
  assert.strictEqual(e.innings[1].target, e.innings[0].runs + 1);
});

test('chasing team reaching target completes the match with full scorecards for both teams', () => {
  const e = new MatchEngine('test', 'India', 'Australia', 2); // 2-over match
  for (let i = 0; i < 12; i++) e.deliver({ runs: 1 }); // 12 runs in innings 1
  assert.strictEqual(e.inningsIndex, 1);
  for (let i = 0; i < 11; i++) e.deliver({ runs: 1 });
  assert.strictEqual(e.innings[1].runs, 11);
  e.deliver({ runs: 2 }); // 13 -> chased on final legal ball
  assert.strictEqual(e.status, 'complete');
  const snap = snapshot(e);
  assert.match(snap.result, /win by 10 wickets/);
  const awards = computeAwards(e);
  assert.strictEqual(awards.scorecards.length, 2);
  assert.strictEqual(awards.scorecards[0].batters.length, 11);
  assert.strictEqual(awards.scorecards[1].batters.length, 11);
  const facts = buildInningsFacts(e, 0);
  assert.strictEqual(facts.runs, 12);
  assert.strictEqual(facts.targetSet, 13);
});

test('sixes, fours, dots and byes carry correct events, team runs, and contextual commentary/chat', () => {
  const e = new MatchEngine('test');
  const six = e.deliver({ runs: 6 });
  const bye = e.deliver({ runs: 0, byes: 2 });
  assert.strictEqual(six.event, 'six');
  assert.strictEqual(bye.runs, 2);
  assert.strictEqual(bye.batRuns, 0);
  assert.strictEqual(e.innings[0].runs, 8);
  const comm = localCommentary(six);
  assert.ok(comm.includes(six.batter));
  assert.ok(comm.includes(six.bowler));
  const chat = localSimChat(snapshot(e), six, 'six', { name: 'Aarav_IND', team: 'IND' });
  assert.ok(chat.length > 5);
});

test('persisted state repairs an invalid bowler without crashing delivery', () => {
  const e = new MatchEngine('test');
  e.innings[0].currentBowler = 'Travis Head';
  e.normalizeState();
  assert.strictEqual(e.innings[0].bowlers[e.innings[0].currentBowler].balls, 0);
  const ball = e.deliver({ runs: 1 });
  assert.strictEqual(ball.bowler, e.innings[0].currentBowler);
  assert.strictEqual(e.innings[0].bowlers[ball.bowler].balls, 1);
});
