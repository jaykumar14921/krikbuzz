'use strict';
const db = require('./db');
const store = require('./store');
const { SQUADS } = require('./match');

// Reject model text that states a number, player or big event absent from its input.
const NUMBER = /\d+(?:\.\d+)?/g;
function grounded(text, facts, ball) {
  const source = JSON.stringify(facts);
  const known = new Set((source.match(NUMBER) || []).map(Number));
  const t = text.replace(/\bT20\b/gi, '');
  if ((t.match(NUMBER) || []).some(n => !known.has(Number(n)))) return false;
  if (Object.values(SQUADS).flat().some(name =>
    name.split(' ').some(part => new RegExp(`\\b${part}\\b`, 'i').test(t) && !source.includes(part)))) return false;
  if (/\b(hundred|century|fifty)\b/i.test(t) && !(ball && ball.matchContext?.milestone)) return false;
  if (ball) {
    if (!ball.wicket && /\b(wicket!|bowled!|caught|lbw|run out|dismiss)/i.test(t)) return false;
    if (ball.batRuns !== 6 && /\bsix\b(?!-)/i.test(t)) return false;
    if (ball.batRuns !== 4 && /\b(four|boundary)\b/i.test(t)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// LLM access. Everything degrades gracefully: with no LLM_API_KEY (or on any
// provider error/timeout/401) the app uses clearly-labeled local fallbacks.
// Provider + model + key are read strictly server-side from environment vars.
// ---------------------------------------------------------------------------

function getConfig() {
  const provider = (process.env.LLM_PROVIDER || 'gemini').toLowerCase();
  return {
    provider,
    apiKey: (process.env.LLM_API_KEY || '').trim(),
    model: (process.env.LLM_MODEL || defaultModelFor(provider)).trim(),
  };
}

function defaultModelFor(provider) {
  if (provider === 'gemini') return 'gemini-4-hydrogen';
  if (provider === 'anthropic') return 'claude-sonnet-4-5';
  if (provider === 'groq') return 'llama-3.1-8b-instant';
  return 'meta-llama/llama-3.1-8b-instant';
}

function llmStatus() {
  const cfg = getConfig();
  return {
    configured: Boolean(cfg.apiKey),
    provider: cfg.provider,
    model: cfg.model,
    paused: Date.now() < circuitOpenUntil,
    lastError: lastErrorReason,
  };
}

// Circuit breaker so an invalid placeholder key or outage never stalls live events.
let circuitOpenUntil = 0;
let consecutiveFailures = 0;
let lastErrorReason = null;
let warnedOnce = false;

function tripCircuit(reason, cooldownMs = 60_000) {
  lastErrorReason = reason;
  circuitOpenUntil = Date.now() + cooldownMs;
  if (!warnedOnce) {
    warnedOnce = true;
    console.warn(`[krikbuzz] LLM unavailable (${reason}) — using grounded local fallbacks for ${Math.round(cooldownMs / 1000)}s. Set a valid LLM_API_KEY and LLM_MODEL in .env to enable live AI.`);
  }
}

async function llmChat(systemPrompt, userPrompt, maxTokens = 180) {
  const { provider, apiKey, model } = getConfig();
  if (!apiKey) return null;
  if (Date.now() < circuitOpenUntil) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    let url, headers = { 'Content-Type': 'application/json' }, body;
    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ];
    if (provider === 'gemini') {
      url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const isGemini4 = /^gemini-4\b/i.test(model);
      body = {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ parts: [{ text: userPrompt }] }],
        generationConfig: isGemini4
          ? {
              maxOutputTokens: Math.max(maxTokens, 512),
              thinkingConfig: { thinkingLevel: 'LOW' },
            }
          : { maxOutputTokens: maxTokens, temperature: 0.4 },
      };
    } else if (provider === 'groq') {
      url = 'https://api.groq.com/openai/v1/chat/completions';
      headers['Authorization'] = `Bearer ${apiKey}`;
      body = { model, messages, max_tokens: maxTokens, temperature: 0.4 };
    } else if (provider === 'anthropic') {
      url = 'https://api.anthropic.com/v1/messages';
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
      body = { model, max_tokens: maxTokens, system: systemPrompt, messages: [{ role: 'user', content: userPrompt }] };
    } else { // openrouter
      url = 'https://openrouter.ai/api/v1/chat/completions';
      headers['Authorization'] = `Bearer ${apiKey}`;
      body = { model, messages, max_tokens: maxTokens, temperature: 0.4 };
    }

    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        tripCircuit(`HTTP ${res.status} from ${provider} (${model})`, 120_000);
      } else {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 2) tripCircuit(`HTTP ${res.status} from ${provider}`, 45_000);
      }
      return null;
    }

    const json = await res.json();
    consecutiveFailures = 0;
    lastErrorReason = null;
    if (provider === 'gemini') {
      const parts = (json.candidates && json.candidates[0] && json.candidates[0].content &&
        json.candidates[0].content.parts) || [];
      const textPart = parts.find(p => p && !p.thought && typeof p.text === 'string' && p.text.trim()) ||
        parts.find(p => p && typeof p.text === 'string' && p.text.trim());
      return textPart ? textPart.text.trim() : null;
    }
    if (provider === 'anthropic') {
      return (json.content && json.content[0] && json.content[0].text || '').trim() || null;
    }
    return (json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content || '').trim() || null;
  } catch (e) {
    consecutiveFailures += 1;
    if (consecutiveFailures >= 2) tripCircuit(e.name === 'AbortError' ? 'timeout' : 'network error', 45_000);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// --- Commentary (strictly grounded in ball + matchContext snapshot) ----------
function phaseLabel(over, maxOvers = 20) {
  if (over < 6) return 'Powerplay';
  if (over >= maxOvers - 4) return 'death overs';
  return 'middle overs';
}

function localCommentary(b) {
  const ctx = b.matchContext || null;
  const phase = phaseLabel(b.over || 0, (ctx && ctx.maxOvers) || 20);
  const chaseTag = ctx && ctx.target && ctx.runsNeeded != null && ctx.runsNeeded > 0
    ? ` ${ctx.runsNeeded} needed off ${ctx.ballsLeft}.`
    : '';
  const scoreTag = ctx ? ` (${b.battingTeam || ''} ${ctx.score}/${ctx.wickets})`.replace('( ', '(') : '';

  if (b.wicket) {
    const out = b.wicket.playerOut || b.batter;
    const wktScore = ctx ? ` for ${ctx.batterRuns}` : '';
    const bowlerFig = ctx ? ` (${ctx.bowlerWickets}/${ctx.bowlerRuns})` : '';
    const map = {
      bowled: `BOWLED! ${b.bowler} shatters the stumps to remove ${out}${wktScore}!${scoreTag}`,
      lbw: `OUT LEG BEFORE WICKET! ${b.bowler} traps ${out}${wktScore} plumb in front!${bowlerFig}`,
      'leg before wicket': `OUT LEG BEFORE WICKET! ${b.bowler} traps ${out}${wktScore} plumb in front!${bowlerFig}`,
      caught: `WICKET! ${out}${wktScore} falls caught off ${b.bowler}! Huge moment.${scoreTag}`,
      'run out': `RUN OUT! ${out}${wktScore} is short of the crease — disaster!${scoreTag}`,
    };
    return map[b.wicket.type] || `WICKET! ${out} (${b.wicket.type}) off ${b.bowler}!${scoreTag}`;
  }

  if (ctx && ctx.milestone === 100) {
    return `CENTURY! ${b.batter} reaches 100* off ${ctx.batterBalls} balls with ${b.batRuns}! What a knock!`;
  }
  if (ctx && ctx.milestone === 50) {
    return `FIFTY! ${b.batter} brings up ${ctx.batterRuns}* off ${ctx.batterBalls} balls in style!${scoreTag}`;
  }

  if (b.extras && b.extras.wide) {
    return pick([
      `Wide from ${b.bowler}, drifting off line. Extra run for ${b.battingTeam || b.batter}.${chaseTag}`,
      `Called wide — pressure showing from ${b.bowler} in the ${phase}.${chaseTag}`,
    ]);
  }
  if (b.extras && b.extras.noball) {
    return `NO BALL from ${b.bowler}! Extra run, ${b.batter} waits.${chaseTag}`;
  }
  if (b.extras && b.extras.byes) {
    return `${b.extras.byes} bye${b.extras.byes > 1 ? 's' : ''} — sneaks past the keeper off ${b.bowler}.${chaseTag}`;
  }

  if (b.batRuns === 6) {
    return pick([
      `SIX! ${b.batter} launches ${b.bowler} over the ropes!${ctx ? ` Moves to ${ctx.batterRuns}*.` : ''}${chaseTag}`,
      `MASSIVE! ${b.batter} clears the fence off ${b.bowler} in the ${phase}!${scoreTag}`,
      `INTO THE STANDS! Pure timing from ${b.batter} against ${b.bowler}!${chaseTag}`,
    ]);
  }
  if (b.batRuns === 4) {
    return pick([
      `FOUR! ${b.batter} pierces the gap off ${b.bowler}!${ctx ? ` Now ${ctx.batterRuns} off ${ctx.batterBalls}.` : ''}`,
      `Cracking boundary! ${b.batter} punishes ${b.bowler} to the fence.${chaseTag}`,
      `Timed to perfection — four runs for ${b.batter} in the ${phase}!${scoreTag}`,
    ]);
  }
  if (b.batRuns === 3) {
    return `Three well-run by ${b.batter} off ${b.bowler} — great running between the wickets.${chaseTag}`;
  }
  if (b.batRuns === 2) {
    return pick([
      `Two runs for ${b.batter} off ${b.bowler}, pushed firmly into the deep.${chaseTag}`,
      `Quick brace keeps the board ticking for ${b.batter}.${scoreTag}`,
    ]);
  }
  if (b.batRuns === 1) {
    return pick([
      `Single rotated by ${b.batter} off ${b.bowler}.${chaseTag}`,
      `Nudged into space for one — strike turns over.${scoreTag}`,
      `${b.batter} works ${b.bowler} away for a tidy single.${chaseTag}`,
    ]);
  }
  return pick([
    `Dot ball! Tight line from ${b.bowler} to ${b.batter} in the ${phase}.${chaseTag}`,
    `No run. ${b.bowler} builds pressure on ${b.batter}.${scoreTag}`,
    `Defended solidly by ${b.batter}, ${b.bowler} keeps it tight.${chaseTag}`,
  ]);
}

// Asynchronous by contract: persistence and live delivery never wait for this.
async function commentaryFor(ball) {
  const local = localCommentary(ball);
  const facts = {
      innings: ball.innings,
      battingTeam: ball.battingTeam,
      over: `${ball.over}.${ball.ballInOver}`,
      batter: ball.batter,
      bowler: ball.bowler,
      batRuns: ball.batRuns,
      teamRuns: ball.runs,
      extras: ball.extras,
      wicket: ball.wicket,
      matchContext: ball.matchContext || null,
  };
  const llm = await llmChat(
    'You are a crisp T20 cricket broadcaster. Write ONE punchy, match-aware commentary line (max 115 characters) describing the delivery in the JSON. Reference the live score, milestone, or chase situation when present. Use ONLY facts in the JSON — never invent events, shots you cannot confirm, players, or numbers.',
    JSON.stringify(facts),
    65
  );
  const cleaned = llm ? llm.replace(/^["']|["']$/g, '').trim() : '';
  const text = cleaned && cleaned.length <= 160 && grounded(cleaned, facts, ball) ? cleaned : local;
  return { text, source: cleaned && text === cleaned ? 'llm' : 'local' };
}

// --- Chat moderation --------------------------------------------------------
const LOCAL_BLOCK_PATTERNS = [
  /\bidiot\b/i, /\bstupid\b/i, /\bdumbass\b/i, /\bbastard\b/i, /\basshole\b/i,
  /\bhate you\b/i, /\byou suck\b/i, /\bkill yourself\b/i, /\bkys\b/i, /\bfuck\w*/i,
  /\bshithead\b/i, /\bbitch\b/i, /\bmadarchod\b/i, /\bbhenchod\b/i, /\bchutiya\b/i,
  /\brandi\b/i, /\bgaand\b/i, /\bkamina\b/i, /\bharami\b/i,
];

async function moderate(text) {
  if (LOCAL_BLOCK_PATTERNS.some(re => re.test(text))) return { ok: false, source: 'local' };
  if (getConfig().apiKey) {
    const raw = await llmChat(
      'You are a chat moderation system for a family-friendly cricket app. Reply with exactly one word: BLOCK if the message is abusive, harassing, hateful, or contains slurs/profanity, otherwise ALLOW.',
      `Message: "${text}"`,
      5
    );
    if (raw) {
      const verdict = raw.trim().toUpperCase();
      if (verdict.startsWith('BLOCK')) return { ok: false, source: 'llm' };
      if (verdict.startsWith('ALLOW')) return { ok: true, source: 'llm' };
    }
  }
  return { ok: true, source: 'local' };
}

// --- Context-aware Fan Chat simulation --------------------------------------
function localSimChat(snap, ball, eventKind, fan) {
  const cur = snap && snap.current ? snap.current : null;
  const inn = snap && cur ? snap.innings[cur.innings - 1] : null;
  const batTeam = (ball && ball.battingTeam) || (cur && cur.battingTeam) || 'The batting side';
  const bowlTeam = (ball && ball.bowlingTeam) || (cur && cur.bowlingTeam) || 'The bowlers';
  const fanSupportsBat = (fan.team === 'IND' && /india/i.test(batTeam)) || (fan.team === 'AUS' && /austral/i.test(batTeam));
  const batter = (ball && ball.batter) || (cur && cur.striker) || 'the batter';
  const bowler = (ball && ball.bowler) || (cur && cur.bowler) || 'the bowler';
  const scoreStr = inn ? `${batTeam} ${inn.runs}/${inn.wickets} (${inn.overs})` : '';
  const need = inn && inn.target ? Math.max(0, inn.target - inn.runs) : null;
  const parts = inn ? inn.overs.split('.') : ['0', '0'];
  const ballsLeft = inn ? Math.max(0, ((snap.oversLimit || 20) * 6) - (Number(parts[0]) * 6 + Number(parts[1] || 0))) : 120;
  const bRuns = cur && cur.strikerStats ? cur.strikerStats.runs : null;

  if (eventKind === 'wicket') {
    const out = (ball && ball.wicket && ball.wicket.playerOut) || batter;
    return fanSupportsBat
      ? pick([
          `Oh no! ${out} gone off ${bowler}… huge blow at ${scoreStr} 😬`,
          `Tough wicket to lose right there. ${batTeam} need to rebuild!`,
          `${bowler} got us there! Come on ${batTeam}, steady partnership needed!`,
        ])
      : pick([
          `BOOM! ${bowler} strikes!! ${out} walks back — ${bowlTeam} right on top! 🔥`,
          `What a breakthrough by ${bowler}! ${scoreStr} now!`,
          `Get in! ${out} out and ${bowlTeam} seize the momentum! 👏`,
        ]);
  }
  if (eventKind === 'six') {
    return fanSupportsBat
      ? pick([
          `SIX!! ${batter} sends ${bowler} straight into the crowd! ${scoreStr} 🚀`,
          `What a hit from ${batter}!${need !== null ? ` Only ${need} more needed!` : ' Loving this tempo!'}`,
          `Pure power from ${batter}!! ${batTeam} fans on their feet!`,
        ])
      : pick([
          `Oof, ${bowler} missed the length and ${batter} made it pay. Need a tight reply!`,
          `That went miles… ${bowlTeam} have to pull it back next ball.`,
        ]);
  }
  if (eventKind === 'four') {
    return fanSupportsBat
      ? pick([
          `Classy four by ${batter}! ${scoreStr} looking sharp.`,
          `Timed it brilliantly off ${bowler}!${need !== null ? ` ${need} off ${ballsLeft} now.` : ''}`,
        ])
      : pick([
          `Gap found off ${bowler} — tighten up the field, ${bowlTeam}!`,
          `${batter} is finding the fence too easily right now.`,
        ]);
  }
  if (eventKind === 'wide') {
    return `Wide from ${bowler} — free run at ${scoreStr}. Lines need tightening!`;
  }
  if (eventKind === 'complete') {
    const res = (snap && snap.result) || 'What a finish!';
    return pick([
      `${res}! Incredible game between both sides.`,
      `GG everyone! ${res} — who gets your Player of the Match?`,
    ]);
  }
  if (eventKind === 'over') {
    return pick([
      `End of the over: ${scoreStr}.${need !== null ? ` ${need} needed off ${ballsLeft} balls!` : ' Big next over coming up — lock your predictions!'}`,
      `Over done at Current Run Rate ${inn ? inn.runRate : '0.00'}. Who are you backing for the next over bucket?`,
    ]);
  }

  // Ambient messages strictly grounded in the live match state
  const pool = [];
  if (scoreStr) pool.push(`${scoreStr} — Current Run Rate ${inn.runRate}. ${fanSupportsBat ? `${batTeam} pacing this well!` : `Time for ${bowlTeam} to break this stand!`}`);
  if (cur && bRuns !== null) pool.push(`${cur.striker} on ${bRuns} runs (${cur.strikerStats.balls} balls) facing ${cur.bowler} — fascinating duel.`);
  if (need !== null && need > 0) pool.push(`Equation check: ${batTeam} need ${need} off ${ballsLeft} balls. Going down to the wire?`);
  if (cur && cur.bowlerStats && cur.bowlerStats.wickets > 0) pool.push(`${cur.bowler} has ${cur.bowlerStats.wickets}/${cur.bowlerStats.runs} so far — dangerous spell.`);
  if (pool.length === 0) pool.push('Match just warming up — drop your predictions for the next over!');
  return pick(pool);
}

async function simChatText(snap, ball, eventKind, fan) {
  const local = localSimChat(snap, ball, eventKind, fan);
  // Only spend LLM tokens on high-signal events to keep costs/latency low.
  const useLlm = getConfig().apiKey && ['wicket', 'six', 'complete'].includes(eventKind) && Date.now() >= circuitOpenUntil;
  if (!useLlm) return { text: local, source: 'local' };

  const cur = snap && snap.current;
  const inn = cur && snap.innings ? snap.innings[cur.innings - 1] : null;
  const ctxSummary = inn
    ? `${inn.team} ${inn.runs}/${inn.wickets} (${inn.overs} overs, Current Run Rate ${inn.runRate})${inn.target ? `, chasing ${inn.target}` : ''}. Event: ${eventKind}.`
    : `Event: ${eventKind}.`;
  const ballSummary = ball ? `${ball.over}.${ball.ballInOver} ${ball.batter} versus ${ball.bowler}, batRuns=${ball.batRuns}, wicket=${ball.wicket ? ball.wicket.type : 'none'}` : '';

  const llm = await llmChat(
    `You are ${fan.name}, a passionate ${fan.team === 'IND' ? 'India' : 'Australia'} cricket fan in a live match chat. Write ONE short, natural fan reaction (max 110 characters, max 1 emoji). Use only facts provided — never invent scores or players.`,
    `${ctxSummary} ${ballSummary}`,
    45
  );
  const cleaned = llm ? llm.replace(/^["']|["']$/g, '').trim() : '';
  return cleaned && cleaned.length <= 150 && grounded(cleaned, [ctxSummary, ballSummary], ball) ? { text: cleaned, source: 'llm' } : { text: local, source: 'local' };
}

// --- Ask the match (Mojo) ---------------------------------------------------
function findMentionedPlayer(qLower, e) {
  const all = new Set();
  e.innings.forEach(i => {
    Object.keys(i.batters || {}).forEach(n => all.add(n));
    Object.keys(i.bowlers || {}).forEach(n => all.add(n));
  });
  for (const fullName of all) {
    const parts = fullName.toLowerCase().split(/[\s.]+/).filter(p => p.length >= 3);
    if (qLower.includes(fullName.toLowerCase()) || parts.some(p => new RegExp(`\\b${p}\\b`, 'i').test(qLower))) {
      return fullName;
    }
  }
  return null;
}

function localAnswer(question, matchId) {
  const row = db.prepare('SELECT state FROM matches WHERE id = ?').get(matchId);
  if (!row) return "I don't have any stored data for this match yet.";
  const e = JSON.parse(row.state);
  const maxOvers = e.overs || 20;
  const cur = e.innings[e.inningsIndex];
  const over = `${Math.floor(cur.legalBalls / 6)}.${cur.legalBalls % 6}`;
  const rr = cur.legalBalls ? (cur.runs / (cur.legalBalls / 6)).toFixed(2) : '0.00';
  const q = question.toLowerCase();

  // Explicit refusal for out-of-scope facts
  if (/toss|weather|rain|pitch|umpire|stadium|venue|crowd|captain|head to head|history|news|injur|world cup|ipl|career|average|ranking|who will win|predict.*winner/.test(q)) {
    return "I don't have that information in the stored match data. I can only answer from this match's recorded balls, scores, and player stats.";
  }

  // Player-specific stats question
  const player = findMentionedPlayer(q, e);
  if (player) {
    const bits = [];
    e.innings.forEach((inn) => {
      const bt = inn.batters && inn.batters[player];
      if (bt && (bt.balls > 0 || bt.runs > 0 || bt.out)) {
        const sr = bt.balls ? ((bt.runs / bt.balls) * 100).toFixed(1) : '0.0';
        const status = bt.out ? (bt.dismissal || 'out') : 'not out';
        const bdry = (bt.fours || bt.sixes) ? `, ${bt.fours || 0} fours, ${bt.sixes || 0} sixes` : '';
        bits.push(`Batting (${inn.battingTeam}): ${bt.runs} runs off ${bt.balls} balls (Strike Rate ${sr}${bdry}, ${status})`);
      }
      const bw = inn.bowlers && inn.bowlers[player];
      if (bw && (bw.balls > 0 || bw.wickets > 0 || bw.runs > 0)) {
        const econ = bw.balls ? (bw.runs / (bw.balls / 6)).toFixed(2) : '0.00';
        bits.push(`Bowling (${inn.bowlingTeam}): ${bw.wickets}/${bw.runs} in ${Math.floor(bw.balls / 6)}.${bw.balls % 6} overs (Economy ${econ})`);
      }
    });
    return bits.length
      ? `${player} in this match — ${bits.join(' | ')}.`
      : `${player} hasn't batted or bowled yet in this match.`;
  }

  // Result / winner
  if (/\b(winner|who won|result|match status)\b/.test(q)) {
    if (e.status === 'complete') {
      const a = e.innings[0], b = e.innings[1];
      if (b.runs >= a.runs + 1) return `${b.battingTeam} won by ${10 - b.wickets} wickets (${a.battingTeam} ${a.runs}/${a.wickets} versus ${b.battingTeam} ${b.runs}/${b.wickets}).`;
      if (b.runs === a.runs) return `The match ended in a tie (${a.runs}/${a.wickets} versus ${b.runs}/${b.wickets}).`;
      return `${a.battingTeam} won by ${a.runs - b.runs} runs (${a.battingTeam} ${a.runs}/${a.wickets} versus ${b.battingTeam} ${b.runs}/${b.wickets}).`;
    }
    return `Match is live: ${cur.battingTeam} are ${cur.runs}/${cur.wickets} after ${over} overs.`;
  }

  // Run rate / chase equation
  if (/run rate|required rate|rrr|crr|target|need|chase|balls left/.test(q)) {
    if (e.inningsIndex === 1) {
      const target = e.innings[0].runs + 1;
      const need = Math.max(0, target - cur.runs);
      const ballsLeft = Math.max(0, maxOvers * 6 - cur.legalBalls);
      const rrr = ballsLeft ? (need / (ballsLeft / 6)).toFixed(2) : '0.00';
      return `${cur.battingTeam} need ${need} off ${ballsLeft} balls to chase ${target}. Current run rate: ${rr} · Required run rate: ${rrr}.`;
    }
    return `Current run rate is ${rr} (${cur.battingTeam} ${cur.runs}/${cur.wickets} in ${over} overs).`;
  }

  // Top scorer
  if (/top scorer|best batter|most runs|highest (individual )?score|batting/.test(q)) {
    const tops = e.innings.map((i, idx) => {
      const t = Object.entries(i.batters || {}).filter(([, b]) => b.balls > 0 || b.runs > 0).sort((a, b) => b[1].runs - a[1].runs)[0];
      if (!t) return null;
      const sr = t[1].balls ? ((t[1].runs / t[1].balls) * 100).toFixed(1) : '0.0';
      return `Innings ${idx + 1} (${i.battingTeam}): ${t[0]} with ${t[1].runs} runs off ${t[1].balls} balls (Strike Rate ${sr})`;
    }).filter(Boolean);
    return tops.length ? tops.join(' · ') + '.' : 'No batting data recorded yet in this match.';
  }

  // Score
  if (/\b(score|runs|standings?|total)\b/.test(q)) {
    let a = `${cur.battingTeam} are ${cur.runs}/${cur.wickets} after ${over} overs (Run Rate ${rr}).`;
    if (e.inningsIndex === 1) {
      const need = Math.max(0, e.innings[0].runs + 1 - cur.runs);
      const ballsLeft = Math.max(0, maxOvers * 6 - cur.legalBalls);
      a += ` Chasing ${e.innings[0].runs + 1}, they need ${need} off ${ballsLeft} balls.`;
    }
    return a;
  }

  // Best bowler / most wickets
  if (/best bowler|top bowler|most wickets|bowling figures|who is bowling|bowler/.test(q)) {
    if (/who is bowling|current bowler/.test(q) && e.status === 'live') {
      const bs = cur.bowlers[cur.currentBowler] || { wickets: 0, runs: 0, balls: 0 };
      return `Currently bowling: ${cur.currentBowler} (${bs.wickets}/${bs.runs} in ${Math.floor(bs.balls / 6)}.${bs.balls % 6} overs).`;
    }
    const tops = e.innings.map((i, idx) => {
      const t = Object.entries(i.bowlers || {}).filter(([, b]) => b.balls > 0).sort((a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs)[0];
      if (!t) return null;
      return `Innings ${idx + 1} (${i.bowlingTeam}): ${t[0]} with ${t[1].wickets}/${t[1].runs} (${Math.floor(t[1].balls / 6)}.${t[1].balls % 6} overs)`;
    }).filter(Boolean);
    return tops.length ? tops.join(' · ') + '.' : 'No bowling figures recorded yet.';
  }

  // Current batters / crease
  if (/who is batting|on strike|crease|striker|partnership/.test(q)) {
    if (e.status !== 'live') return `The match is complete. Final score: ${e.innings.map(i => `${i.battingTeam} ${i.runs}/${i.wickets}`).join(' versus ')}.`;
    const s = cur.batters[cur.striker] || { runs: 0, balls: 0 };
    const ns = cur.batters[cur.nonStriker] || { runs: 0, balls: 0 };
    return `At the crease for ${cur.battingTeam}: ${cur.striker} (${s.runs}* off ${s.balls} balls) on strike and ${cur.nonStriker} (${ns.runs}* off ${ns.balls} balls) facing ${cur.currentBowler}.`;
  }

  // Boundaries
  if (/four|six|boundar/.test(q)) {
    const parts = e.innings.map((i) => {
      const f = Object.values(i.batters || {}).reduce((s, b) => s + (b.fours || 0), 0);
      const sx = Object.values(i.batters || {}).reduce((s, b) => s + (b.sixes || 0), 0);
      return `${i.battingTeam}: ${f} fours, ${sx} sixes`;
    });
    return `Boundaries so far — ${parts.join(' · ')}.`;
  }

  // Specific over lookup or recent balls
  const overMatch = q.match(/\bover\s+(\d{1,2})\b/);
  if (overMatch) {
    const ovNum = Number(overMatch[1]);
    const rows = db.prepare('SELECT * FROM balls WHERE match_id = ? AND innings = ? AND over = ? AND game = ? ORDER BY seq ASC')
      .all(matchId, e.inningsIndex + 1, ovNum - 1, e.game || 1);
    if (!rows.length) return `I don't have recorded balls for over ${ovNum} of innings ${e.inningsIndex + 1} yet.`;
    const sum = rows.reduce((s, r) => s + r.runs, 0);
    return `Innings ${e.inningsIndex + 1}, over ${ovNum} (${sum} runs): ` + rows.map(r => {
      const extras = JSON.parse(r.extras);
      const batRuns = r.runs - (extras.wide ? 1 : 0) - (extras.noball ? 1 : 0) - (extras.byes || 0);
      return store.describeBall({ over: r.over, ballInOver: r.ball_in_over, batter: r.batter, bowler: r.bowler, batRuns, extras, wicket: r.wicket ? JSON.parse(r.wicket) : null });
    }).join('; ') + '.';
  }

  if (/last ball|last over|recent|going on|happening/.test(q)) {
    const last = db.prepare('SELECT * FROM balls WHERE match_id = ? AND game = ? ORDER BY seq DESC LIMIT 6').all(matchId, e.game || 1).reverse();
    if (!last.length) return 'No deliveries recorded yet in this match.';
    return 'Recent deliveries: ' + last.map(r => {
      const extras = JSON.parse(r.extras);
      const batRuns = r.runs - (extras.wide ? 1 : 0) - (extras.noball ? 1 : 0) - (extras.byes || 0);
      return store.describeBall({
        over: r.over, ballInOver: r.ball_in_over, batter: r.batter, bowler: r.bowler,
        batRuns, extras, wicket: r.wicket ? JSON.parse(r.wicket) : null,
      });
    }).join('; ') + '.';
  }

  if (/wicket|out|who got out|fall/.test(q)) {
    const out = Object.entries(cur.batters || {}).filter(([, b]) => b.out).map(([n, b]) => `${n} ${b.runs} (${b.dismissal || 'out'})`);
    return out.length ? `${cur.battingTeam} wickets down: ${out.join(', ')}.` : `${cur.battingTeam} haven't lost a wicket yet — ${cur.runs}/${cur.wickets}.`;
  }

  return "I can answer from this match's stored data — score, run rate, chase equation, top batters, bowling figures, player stats, boundaries, wickets, and recent overs. I don't have information beyond this match.";
}

// The model only works out WHAT is being asked. Every number in the reply comes
// from localAnswer(), which reads the stored match, so the model cannot invent one.
const INTENTS = {
  score: 'what is the score', run_rate: 'what is the run rate', top_scorer: 'top scorer',
  best_bowler: 'best bowler', current_bowler: 'current bowler', crease: 'who is on strike',
  boundaries: 'boundaries', wickets: 'wickets fallen', recent: 'last over', result: 'match result',
};
const REFUSAL = "I don't have that information in the stored match data.";

async function askAnswer(question, matchId) {
  const players = Object.values(SQUADS).flat();
  const raw = await llmChat(
    'Classify a cricket question. Reply with JSON only: {"intent":"...","player":null,"over":null}. ' +
    `intent is one of: ${Object.keys(INTENTS).join(', ')}, player, over, unsupported. ` +
    'Use unsupported for anything a live scorecard cannot answer (toss, weather, history, predictions, opinions). ' +
    `player must be exactly one of: ${players.join(', ')}.`,
    question,
    60
  );
  let pick;
  try { pick = JSON.parse(raw.match(/\{[\s\S]*\}/)[0]); } catch { pick = null; }
  const local = localAnswer(question, matchId);
  if (!pick || /^I don't have that information/.test(local)) return { answer: local, source: 'local' };
  if (pick.intent === 'unsupported') return { answer: REFUSAL, source: 'llm' };
  let canonical = INTENTS[pick.intent];
  if (pick.intent === 'player' && players.includes(pick.player)) canonical = pick.player;
  if (pick.intent === 'over' && Number.isInteger(pick.over)) canonical = `over ${pick.over}`;
  return canonical ? { answer: localAnswer(canonical, matchId), source: 'llm' } : { answer: local, source: 'local' };
}

// --- G2: Innings Summary (3 highlights) -------------------------------------
function localInningsSummary(facts) {
  const h = [];
  h.push(`${facts.team} posted ${facts.runs}/${facts.wickets} in ${facts.overs} overs (Run Rate ${facts.runRate})${facts.targetSet ? `, setting a target of ${facts.targetSet}` : ''}.`);
  if (facts.topBatter) {
    h.push(`${facts.topBatter.name} led the batting with ${facts.topBatter.runs} runs off ${facts.topBatter.balls} balls (${facts.topBatter.fours} fours, ${facts.topBatter.sixes} sixes).`);
  } else {
    h.push(`${facts.totalFours} fours and ${facts.totalSixes} sixes scored across the innings.`);
  }
  if (facts.bestBowler && facts.bestBowler.wickets > 0) {
    h.push(`${facts.bestBowler.name} topped the bowling for ${facts.bowlingTeam} with ${facts.bestBowler.wickets}/${facts.bestBowler.runs} in ${facts.bestBowler.overs} overs.`);
  } else if (facts.biggestOver) {
    h.push(`Peak momentum came in over ${facts.biggestOver.over}, which yielded ${facts.biggestOver.runs} runs.`);
  } else {
    h.push(`Boundary tally: ${facts.totalFours} fours and ${facts.totalSixes} sixes.`);
  }
  return h.slice(0, 3);
}

async function summarizeInnings(facts) {
  const local = localInningsSummary(facts);
  if (!getConfig().apiKey) return { highlights: local, source: 'local' };
  const raw = await llmChat(
    'Write EXACTLY 3 concise bullet highlights (one per line, no numbering/bullets prefix, max 110 chars each) summarizing this T20 cricket innings. Use ONLY facts in the JSON — never invent numbers or events.',
    JSON.stringify(facts),
    180
  );
  if (raw) {
    const lines = raw.split(/\r?\n/).map(s => s.replace(/^[-•*\d.)\s]+/, '').trim()).filter(Boolean).slice(0, 3);
    if (lines.length === 3 && lines.every(l => grounded(l, facts))) return { highlights: lines, source: 'llm' };
  }
  return { highlights: local, source: 'local' };
}

module.exports = {
  llmChat, llmStatus, commentaryFor, moderate, askAnswer,
  localAnswer, localCommentary, simChatText, localSimChat, summarizeInnings,
};
