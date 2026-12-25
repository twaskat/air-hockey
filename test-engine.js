/* Engine checks. Run: node test-engine.js [games per level, default 30] */
'use strict';
const { create, C, LEVELS } = require('./engine.js');

const GAMES = +process.argv[2] || 30;
const TOUCH = C.PUCK_R + C.MALLET_R;
let failures = 0;
function check(name, ok, detail) {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  (' + detail + ')' : ''}`);
}
function rng(seed) { let a = seed; return () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; }; }

/* How far the puck is outside the legal area, allowing for corners, mouth and pocket. */
function outside(p) {
  const r = C.PUCK_R, k = C.CORNER_R, l = (C.W - C.GOAL_W) / 2;
  let out = Math.max(r - p.x, p.x - C.W + r);
  const past = Math.max(-p.y, p.y - C.H);
  if (past > 0) return Math.max(out, l + r - p.x, p.x - (C.W - l - r), past - C.GOAL_DEPTH + r);
  if (p.x <= l || p.x >= C.W - l) out = Math.max(out, past + r);
  else if (past > -r) for (const x of [l, C.W - l]) out = Math.max(out, r - Math.hypot(p.x - x, past));
  const cx = Math.min(Math.max(p.x, k), C.W - k), cy = Math.min(Math.max(p.y, k), C.H - k);
  if (cx !== p.x && cy !== p.y) out = Math.max(out, Math.hypot(p.x - cx, p.y - cy) - (k - r));
  return out;
}

/* Watches a game and records the worst of everything. */
function watcher() {
  const w = { nan: 0, outside: 0, overlap: 0, malletOut: 0, speed: 0, still: 0, noCross: 0, frames: 0 };
  let still = 0, noCross = 0, half = 0;
  w.look = (g, dt) => {
    const s = g.state, p = s.puck;
    w.frames++;
    if (![p.x, p.y, p.vx, p.vy, ...s.mallets.flatMap(m => [m.x, m.y, m.vx, m.vy])].every(Number.isFinite)) w.nan++;
    w.outside = Math.max(w.outside, outside(p));
    w.speed = Math.max(w.speed, Math.hypot(p.vx, p.vy));
    s.mallets.forEach((m, i) => {
      if (s.phase === 'play' || s.phase === 'serve') w.overlap = Math.max(w.overlap, TOUCH - Math.hypot(p.x - m.x, p.y - m.y));
      const y = i === 0 ? m.y : C.H - m.y;
      w.malletOut = Math.max(w.malletOut, C.MALLET_R - m.x, m.x - C.W + C.MALLET_R, y - C.H + C.MALLET_R, C.H / 2 + C.MALLET_R - y);
    });
    if (s.phase !== 'play') { still = noCross = 0; return; }
    still = Math.hypot(p.vx, p.vy) < 45 ? still + dt : 0;
    const h = p.y > C.H / 2 ? 0 : 1;
    noCross = h === half ? noCross + dt : 0;
    half = h;
    w.still = Math.max(w.still, still);
    w.noCross = Math.max(w.noCross, noCross);
  };
  return w;
}

/*
 * A moderate human stand-in: sees the puck 180 ms late, updates at 60 Hz, hand speed limited to
 * 1100 u/s, guards the goal and hits slow or incoming pucks at a randomly wandering aim point.
 */
function scriptedPlayer(random) {
  const seen = [];
  let x = 300, y = 850, aim = 300, swing = 0;
  return (g, dt) => {
    const s = g.state;
    seen.push({ ...s.puck });
    if (seen.length > 11) seen.shift();
    const q = seen[0], lag = 0.15, px = Math.min(Math.max(q.x + q.vx * lag, 26), 574), py = q.y + q.vy * lag;
    let tx = 300 + (px - 300) * 0.45, ty = 860;
    if (s.phase === 'play' && py > 520 && Math.hypot(q.vx, q.vy) < 900) {
      const dx = aim - px, dy = -py, d = Math.hypot(dx, dy), nx = dx / d, ny = dy / d;
      if (y > py + 45) {                                 // behind it: line up, then hit through it
        const bx = px - nx * 90, by = py - ny * 90;
        if (swing <= 0 && Math.hypot(x - bx, y - by) < 25) swing = 0.16;
        if (swing > 0) { tx = px + nx * 40; ty = py + ny * 40; } else { tx = bx; ty = by; }
      } else { tx = px + (x > px ? 95 : -95); ty = Math.min(py + 100, 958); }
    } else if (q.vy > 200 && py < 860) {
      tx = Math.min(Math.max(px + q.vx * (860 - py) / q.vy, 200), 400);
    }
    if (swing > 0 && (swing -= dt) <= 0) aim = 300 + (random() - 0.5) * 420;
    const dx = tx - x, dy = ty - y, d = Math.hypot(dx, dy), go = Math.min(d, 1100 * dt);
    if (d > 0) { x += dx / d * go; y += dy / d * go; }
    g.setTarget(0, x, y);
  };
}

function playMatch(opts, driver, w, dt = 1 / 60, limit = 1200) {
  const g = create(opts);
  g.start();
  const log = { time: 0, own: [0, 0], blunders: [0, 0], nudges: 0, handovers: 0, hits: 0, goals: [] };
  let last = null, threat = false, unlucky = false, phase = 'serve';
  while (g.state.phase !== 'over' && log.time < limit) {
    if (driver) driver(g, dt);
    const before = g.state.puck.vy, fast = Math.hypot(g.state.puck.vx, before) > 900;
    for (const e of g.step(dt)) {
      // An own goal: last touched by the loser when the puck was not already heading for their goal.
      if (e.type === 'mallet') { last = e.player; threat = (e.player === 0 ? before : -before) > 150; unlucky = fast; log.hits++; }
      if (e.type === 'nudge') log.nudges++;
      if (e.type === 'serve' && phase === 'play') log.handovers++;
      if (e.type === 'goal') { log.goals.push(e.speed); if (last === 1 - e.player && !threat) { log.own[last]++; if (!unlucky) log.blunders[last]++; } }
      if (e.type === 'serve') last = null;
    }
    phase = g.state.phase;
    if (w) w.look(g, dt);
    log.time += dt;
  }
  log.score = [...g.state.score];
  log.done = g.state.phase === 'over';
  return log;
}

function invariants(name, w) {
  check(`${name}: no NaN`, w.nan === 0, `${w.frames} frames`);
  check(`${name}: puck stays on the table`, w.outside < 0.5, `worst ${w.outside.toFixed(3)} units`);
  check(`${name}: no mallet overlap`, w.overlap < 2, `worst ${w.overlap.toFixed(3)} units`);
  check(`${name}: mallets in their half`, w.malletOut < 0.01, `worst ${w.malletOut.toFixed(3)}`);
  check(`${name}: speed limit`, w.speed <= C.MAX_SPEED + 1e-6, `top ${w.speed.toFixed(0)}`);
}

// ---- matches against each level
const rate = {};
for (const level of LEVELS) {
  const w = watcher(), sum = { f: 0, a: 0, wins: 0, time: 0, own: 0, blunders: 0, nudges: 0, handovers: 0, hits: 0, done: 0 };
  for (let i = 0; i < GAMES; i++) {
    const r = playMatch({ level, target: 7, seed: 100 + i }, scriptedPlayer(rng(900 + i)), w);
    sum.f += r.score[1]; sum.a += r.score[0]; sum.wins += r.score[1] > r.score[0]; sum.time += r.time;
    sum.own += r.own[1]; sum.blunders += r.blunders[1]; sum.nudges += r.nudges; sum.handovers += r.handovers; sum.hits += r.hits; sum.done += r.done;
  }
  rate[level] = sum.f / (sum.f + sum.a);
  console.log(`\n${level}: computer ${sum.f} - ${sum.a} script, computer won ${sum.wins}/${GAMES}, ` +
    `${(sum.time / GAMES).toFixed(0)} s a match, ${(sum.hits / (sum.f + sum.a)).toFixed(1)} hits a goal, ` +
    `computer own goals ${sum.own}, nudges ${sum.nudges}, handovers ${sum.handovers}`);
  invariants(level, w);
  check(`${level}: every match finishes`, sum.done === GAMES);
  check(`${level}: puck never dead for long`, w.still < 4 && w.noCross < 12.1, `still ${w.still.toFixed(1)} s, one half ${w.noCross.toFixed(1)} s`);
  // Most own goals are fast shots glancing in off a post or wall and then the mallet; a slow one is a blunder.
  check(`${level}: own-goal blunders are rare`, sum.blunders <= 0.06 * (sum.f + sum.a), `${sum.blunders} blunders, ${sum.own} own goals of any kind, in ${sum.f + sum.a} goals`);
}
check('\neasy < medium < hard against the script', rate.easy < rate.medium && rate.medium < rate.hard,
  LEVELS.map(l => (100 * rate[l]).toFixed(0) + '% of goals').join(', '));

// ---- computers against each other
for (const [a, b] of [['easy', 'medium'], ['medium', 'hard'], ['hard', 'hard']]) {
  const w = watcher();
  let sa = 0, sb = 0, own = 0, done = 0, time = 0;
  for (let i = 0; i < GAMES; i++) {
    const r = playMatch({ computers: [a, b], seed: 500 + i }, null, w);
    sa += r.score[0]; sb += r.score[1]; own += r.own[0] + r.own[1]; done += r.done; time += r.time;
  }
  console.log(`\n${a} ${sa} - ${sb} ${b}, own goals ${own}, ${(time / GAMES).toFixed(0)} s a match`);
  if (a !== b) check(`${b} beats ${a}`, sb > sa);
  check(`${a}/${b}: matches finish`, done === GAMES);
  invariants(`${a}/${b}`, w);
}

// ---- wild pointers: random teleports every frame or so, in two-player mode, at mixed frame rates
{
  const w = watcher(), random = rng(7);
  for (let i = 0; i < 12; i++) {
    const wild = g => {
      for (const p of [0, 1]) if (random() < 0.4) {
        const r = random();
        if (r < 0.1) g.setTarget(p, [1e9, -1e9, NaN, Infinity, -Infinity][Math.floor(random() * 5)], (random() - 0.5) * 1e6);
        else if (r < 0.6) g.setTarget(p, g.state.puck.x + (random() - 0.5) * 20, g.state.puck.y + (random() - 0.5) * 20);
        else g.setTarget(p, random() * 600, random() * 1000);
      }
    };
    playMatch({ mode: 'two', target: 7, seed: i }, wild, w, [1 / 480, 1 / 60, 1 / 25][i % 3], 60);
  }
  console.log('');
  invariants('teleporting pointers', w);
}

// ---- slow squeeze: a gentle push into a wall, or between both mallets, must not fire the puck out
{
  let exit = 0, overlap = 0, longest = 0, most = 0;
  for (const [x, y, dx, dy] of [[26, 700, -1, 0], [26, 700, -1, 0.1], [100, 974, 0, 1], [100, 974, 0.1, 1], [36, 964, -0.7, 0.7],
    [574, 800, 1, 0.3], [300, 500, 0, -1], [310, 500, 0, -1]]) {
    const g = create({ mode: 'two', seed: 1 });
    g.start();
    const sx = x - dx * 90, sy = y - dy * 90;
    g.setTarget(0, sx, sy); g.setTarget(1, 300, y === 500 ? 410 : 60);
    while (g.state.phase !== 'play') g.step(1 / 60);
    Object.assign(g.state.puck, { x, y, vx: 0, vy: 0 });
    let held = 0;
    for (let f = 0; f < 120; f++) {
      const push = f * 5;                                 // 300 units a second
      g.setTarget(0, sx + dx * push, sy + dy * push);
      if (y === 500) g.setTarget(1, 300, 410 + push);
      most = Math.max(most, g.step(1 / 60).length);
      const p = g.state.puck, gaps = g.state.mallets.map(m => Math.hypot(p.x - m.x, p.y - m.y));
      if (Math.min(...gaps) < TOUCH + 2) held += 1 / 60;
      overlap = Math.max(overlap, TOUCH - Math.min(...gaps));
      exit = Math.max(exit, Math.hypot(p.vx, p.vy));
    }
    longest = Math.max(longest, held);
  }
  check('\nslow squeeze: no energy blow-up', exit < 720, `top puck speed ${exit.toFixed(0)} from a 300 u/s push`);
  check('slow squeeze: puck escapes, no overlap', longest < 1.2 && overlap < 1, `longest contact ${longest.toFixed(2)} s, overlap ${overlap.toFixed(3)}`);
  check('slow squeeze: no flood of events', most <= 4, `most in a frame ${most}`);
}

// ---- jammed against the side rail or in the corner: no rattle, no long run of events
{
  let turns = 0, walls = 0, hits = 0, overlap = 0;
  for (const y of [600, 850, 940]) for (const off of [-20, 0, 20]) for (const speed of [150, 700, 9999]) for (const stop of [76, 60, 0]) {
    const g = create({ mode: 'two', seed: 1 });
    g.start();
    g.setTarget(0, 250, y + off); g.setTarget(1, 300, 60);
    while (g.state.phase !== 'play') g.step(1 / 60);
    Object.assign(g.state.puck, { x: 40, y, vx: -100, vy: 0 });
    let n = 0, w = 0, h = 0, way = 0, px = 40, py = y;
    for (let f = 0; f < 150 * 8; f++) {
      if (f % 8 === 0) g.setTarget(0, Math.max(250 - speed * f / 480, stop), y + off);
      for (const e of g.step(1 / 480)) { if (e.type === 'wall') w++; if (e.type === 'mallet') h++; }
      const p = g.state.puck, m = g.state.mallets[0], d = Math.hypot(p.x - m.x, p.y - m.y);
      const moved = p.x - px + p.y - py;
      if (Math.abs(moved) > 0.02) { if (d < TOUCH + 7 && moved * way < 0) n++; way = moved; }
      px = p.x; py = p.y;
      if (g.state.phase === 'play') overlap = Math.max(overlap, TOUCH - d);
    }
    turns = Math.max(turns, n); walls = Math.max(walls, w); hits = Math.max(hits, h);
  }
  check('\nrail and corner: no rattle', turns <= 12, `at most ${turns} changes of direction while in contact`);
  check('rail and corner: few events', walls <= 12 && hits <= 6, `at most ${walls} wall and ${hits} mallet events in 2.5 s`);
  check('rail and corner: no overlap', overlap < 1, `worst ${overlap.toFixed(3)}`);
}

// ---- hard squeezing: place the puck near a wall and drive the mallet straight at it
{
  const w = watcher();
  let longest = 0, exit = 0, jitter = 0;
  const spots = [[26, 700], [574, 700], [100, 974], [36, 964], [564, 964], [160, 974], [26, 940], [30, 520]];
  for (const [x, y] of spots) for (const off of [0, 3, -15]) for (const push of [0, 60]) {
    const g = create({ mode: 'two', seed: 1 });
    g.start();
    g.setTarget(0, 300, 760); g.setTarget(1, 300, 100);
    while (g.state.phase !== 'play') g.step(1 / 60);
    Object.assign(g.state.puck, { x, y, vx: 0, vy: 0 });
    let held = 0, prev = null;
    for (let f = 0; f < 120 && g.state.phase === 'play'; f++) {
      g.setTarget(0, x + off + (x < 300 ? -push : push), y + off + (y > 900 ? push : 0));
      g.step(1 / 60);
      w.look(g, 1 / 60);
      const p = g.state.puck, m = g.state.mallets[0];
      if (Math.hypot(p.x - m.x, p.y - m.y) < TOUCH + 2) held += 1 / 60;
      exit = Math.max(exit, Math.hypot(p.vx, p.vy));
      if (prev && f > 60) jitter = Math.max(jitter, Math.hypot(m.x - prev.x, m.y - prev.y));
      prev = { x: m.x, y: m.y };
    }
    longest = Math.max(longest, held);
  }
  console.log('');
  invariants('squeeze', w);
  check('squeeze: puck escapes', longest < 1, `longest contact ${longest.toFixed(2)} s`);
  check('squeeze: mallet settles', jitter < 3, `${jitter.toFixed(2)} units a frame after 1 s`);
}

// ---- same inputs, different frame rates
{
  const run = fps => {
    const g = create({ level: 'hard', seed: 42 });
    g.start();
    for (let f = 0; f < 30 * fps; f++) {
      const t = Math.floor(f * 30 / fps) / 30;            // the pointer changes 30 times a second
      g.setTarget(0, 300 + 200 * Math.sin(t * 3), 780 + 150 * Math.cos(t * 4.1));
      g.step(1 / fps);
    }
    return g.state;
  };
  const ref = run(60);
  for (const fps of [30, 120, 240]) {
    const s = run(fps), d = Math.hypot(s.puck.x - ref.puck.x, s.puck.y - ref.puck.y);
    check(`${fps} fps matches 60 fps after 30 s`, d < 0.01 && s.score.join() === ref.score.join(), `puck differs by ${d.toExponential(1)}, score ${s.score}`);
  }
}

// ---- an absent player, and a puck left on the centre line
{
  const w = watcher(), g = create({ mode: 'two', seed: 3 });
  g.start();
  let nudges = 0;
  for (let f = 0; f < 60 * 120; f++) { nudges += g.step(1 / 60).filter(e => e.type === 'nudge').length; w.look(g, 1 / 60); }
  check('\nnobody playing: puck keeps being moved', w.still < 3.6, `longest still ${w.still.toFixed(1)} s, ${nudges} nudges in 120 s`);
}

// ---- the computer moves smoothly
for (const level of LEVELS) {
  const g = create({ level, seed: 11, target: 99 }), drive = scriptedPlayer(rng(5));
  g.start();
  let flips = 0, frames = 0, pv = null;
  for (let f = 0; f < 60 * 120; f++) {
    drive(g, 1 / 60); g.step(1 / 60);
    const m = g.state.mallets[1], v = { x: m.vx, y: m.vy };
    if (pv && Math.hypot(v.x, v.y) > 60 && Math.hypot(pv.x, pv.y) > 60 && v.x * pv.x + v.y * pv.y < 0) flips++;
    pv = v; frames++;
  }
  check(`${level} computer does not jitter`, flips / frames < 0.01, `${(flips / 120).toFixed(2)} sudden reversals a second`);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exitCode = failures ? 1 : 0;
