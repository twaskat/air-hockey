/*
 * Air hockey engine: rules, physics and computer player. No DOM; runs in the browser and in Node.
 * The interface is described in SPEC.md. Units: table units, seconds; y points down.
 */
(function (root) {
  'use strict';

  const C = {
    W: 600, H: 1000,
    GOAL_W: 220,
    GOAL_DEPTH: 72,        // how deep the pocket behind each goal line is
    PUCK_R: 26, MALLET_R: 42,
    CORNER_R: 60,
    MAX_SPEED: 2200,       // puck
    MALLET_MAX_SPEED: 2600,
    SERVE_TIME: 0.8, GOAL_TIME: 1.2,
  };
  const LEVELS = ['easy', 'medium', 'hard'];

  const DT = 1 / 480;                 // fixed substep: nothing moves more than ~6 units in one
  const MAX_FRAME = 0.1;
  const TOUCH = C.PUCK_R + C.MALLET_R; // centre distance at contact
  const POST_L = (C.W - C.GOAL_W) / 2;
  const POST_R = (C.W + C.GOAL_W) / 2;
  const MID = C.H / 2;

  const DRAG = 0.16;                  // fraction of puck speed lost per second, roughly
  const WALL_BOUNCE = 0.9;
  const POST_BOUNCE = 0.8;
  const MALLET_BOUNCE = 0.78;
  const FOLLOW = 45;                  // 1/s: how tightly a mallet follows the pointer
  const VEL_SMOOTH = 1 - Math.exp(-DT / 0.012); // smoothing of measured mallet velocity
  const GOAL_LINE_PAST = 14;          // puck centre this far over the line is a goal
  const SQUEEZE_WINDOW = 0.06;        // wall and mallet contacts this close together = squeezed
  const SQUEEZE_MAX_EXIT = 700;       // fastest a puck may squirt out of a squeeze
  const SLIP_SPEED = 240;
  const JAM_TIME = 0.15;              // squeezed this long, the puck shoves the mallet aside
  const ESCAPE_TIME = 0.5, ESCAPE_SPEED = 420;

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  function makeRandom(seed) {         // mulberry32
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------------------------------------------------------------- walls

  /* Moves point p (with radius r) inside the rounded-corner table. */
  function keepInside(p, r) {
    const k = C.CORNER_R;
    p.x = clamp(p.x, r, C.W - r);
    p.y = clamp(p.y, r, C.H - r);
    const cx = p.x < k ? k : p.x > C.W - k ? C.W - k : p.x;
    const cy = p.y < k ? k : p.y > C.H - k ? C.H - k : p.y;
    if (cx !== p.x && cy !== p.y) {
      const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy), max = k - r;
      if (d > max) { p.x = cx + dx / d * max; p.y = cy + dy / d * max; }
    }
  }

  function keepMalletInHalf(m, player) {
    keepInside(m, C.MALLET_R);
    if (player === 0) m.y = Math.max(m.y, MID + C.MALLET_R);
    else m.y = Math.min(m.y, MID - C.MALLET_R);
  }

  /* Pushes the puck out along the inward normal (nx, ny) and reflects it. Returns impact speed. */
  function bounce(p, nx, ny, depth, e) {
    p.x += nx * depth;
    p.y += ny * depth;
    const vn = p.vx * nx + p.vy * ny;
    if (vn >= 0) return 0;
    p.vx -= (1 + e) * vn * nx;
    p.vy -= (1 + e) * vn * ny;
    return -vn;
  }

  /*
   * Puck against walls, corners, posts and goal pockets.
   * Calls onHit(type, contactX, contactY, impactSpeed, nx, ny) for each contact.
   */
  function collideWalls(p, soft, onHit) {
    const r = C.PUCK_R, k = C.CORNER_R;
    const eWall = soft ? 0 : WALL_BOUNCE, ePost = soft ? 0 : POST_BOUNCE;
    const top = p.y < MID;
    const past = top ? -p.y : p.y - C.H;        // how far the centre is over the goal line
    const lineY = top ? 0 : C.H, inY = top ? 1 : -1;
    const hit = (type, x, y, nx, ny, depth, e) => {
      const s = bounce(p, nx, ny, depth, e);
      if (onHit) onHit(type, x, y, s, nx, ny);
    };

    if (p.x > POST_L && p.x < POST_R) {
      if (past > 0) {                           // inside the pocket
        if (p.x < POST_L + r) hit('post', POST_L, p.y, 1, 0, POST_L + r - p.x, ePost);
        if (p.x > POST_R - r) hit('post', POST_R, p.y, -1, 0, p.x - POST_R + r, ePost);
        const deep = past - (C.GOAL_DEPTH - r);
        if (deep > 0) hit('back', p.x, lineY, 0, inY, deep, 0.2);
      } else if (past > -r) {                   // in the mouth: the posts are points
        for (const px of [POST_L, POST_R]) {
          const dx = p.x - px, dy = p.y - lineY, d = Math.hypot(dx, dy);
          if (d < r && d > 1e-9) hit('post', px, lineY, dx / d, dy / d, r - d, ePost);
        }
      }
      return;
    }
    const cx = p.x < k ? k : p.x > C.W - k ? C.W - k : p.x;
    const cy = p.y < k ? k : p.y > C.H - k ? C.H - k : p.y;
    if (cx !== p.x && cy !== p.y) {             // rounded corner
      const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy);
      if (d > k - r) {
        const ux = dx / d, uy = dy / d;
        hit('wall', cx + ux * k, cy + uy * k, -ux, -uy, d - (k - r), eWall);
      }
      return;
    }
    if (p.x < r) hit('wall', 0, p.y, 1, 0, r - p.x, eWall);
    else if (p.x > C.W - r) hit('wall', C.W, p.y, -1, 0, p.x - C.W + r, eWall);
    if (past > -r) hit('wall', p.x, lineY, 0, inY, past + r, eWall);
  }

  // ---------------------------------------------------------------- computer player

  /*
   * The computer sees the puck `delay` seconds late and extrapolates from there, so it is only
   * fooled when the puck changes direction. `readErr` is how badly it misjudges the angle of each
   * new trajectory (rad), `aimErr` how badly it aims its own shots.
   */
  const SKILL = {
    easy:   { delay: 0.23, speed: 800,  accel: 6500,  strike: 520,  aimErr: 0.20, readErr: 0.08,
              canHit: 900,  guardY: 80, bank: 0.10, think: 0.45, awareness: 0 },
    medium: { delay: 0.17, speed: 1050, accel: 8500,  strike: 900,  aimErr: 0.10, readErr: 0.06,
              canHit: 1100, guardY: 80, bank: 0.12, think: 0.22, awareness: 0.5 },
    hard:   { delay: 0.10, speed: 1650, accel: 15000, strike: 1350, aimErr: 0.045, readErr: 0.025,
              canHit: 1700, guardY: 80, bank: 0.14, think: 0.08, awareness: 1 },
  };
  const THINK_STEPS = 8;              // decides 60 times a second
  const LOOK = 1 / 120;               // time between predicted points
  const LOOK_AHEAD = 1.5;

  /*
   * All of the computer's reasoning is in its "own frame": its goal is at y = 0 and it attacks
   * towards y = H, whichever end it plays.
   */
  function makeComputer(player, level, random) {
    const skill = SKILL[level] || SKILL.medium;
    const flip = y => (player === 1 ? y : C.H - y);
    const sign = player === 1 ? 1 : -1;
    const gauss = () => (random() + random() + random() + random() - 2) * 1.73; // sd ~1

    let history, plan, rest, readErr, lastSeen, want, detour, clock;

    function reset() {
      history = [];
      plan = null;
      rest = skill.think * (0.6 + 0.8 * random());
      readErr = 0;
      lastSeen = null;
      detour = 0;
      want = null;
    }
    clock = 0;
    reset();

    /* Predicted puck positions from now on, LOOK apart, in own frame. */
    function predict(seen, age) {
      const c = Math.cos(readErr), s = Math.sin(readErr);
      const p = { x: seen.x, y: seen.y, vx: seen.vx * c - seen.vy * s, vy: seen.vx * s + seen.vy * c };
      const skip = Math.round(age / LOOK), n = skip + Math.round(LOOK_AHEAD / LOOK);
      const keep = 1 - DRAG * LOOK, pts = [];
      for (let i = 0; i <= n; i++) {
        if (pts.length && (p.y < 0 || p.y > C.H)) break;   // it goes in: nothing to plan after that
        if (i >= skip) pts.push({ x: p.x, y: flip(p.y), vx: p.vx, vy: p.vy * sign });
        p.x += p.vx * LOOK; p.y += p.vy * LOOK;
        p.vx *= keep; p.vy *= keep;
        collideWalls(p, false, null);
      }
      return pts;
    }

    const travelTime = (m, x, y) => Math.hypot(x - m.x, y - m.y) / (skill.speed * 0.85) + skill.speed / skill.accel * 0.6;

    /* Contact normal and mallet position that send the puck, now at P, along the wanted shot. */
    function aim(shot, P) {
      const inX = x => x >= C.MALLET_R && x <= C.W - C.MALLET_R;
      let nx, ny;
      if (shot.clear) {                         // no room behind the puck: shove it wide of the goal
        ny = clamp((P.y - C.MALLET_R) / TOUCH, 0.05, 0.9);
        nx = shot.side * Math.sqrt(1 - ny * ny);
        const cx = clamp(P.x - nx * TOUCH, C.MALLET_R, C.W - C.MALLET_R);
        const cy = clamp(P.y - ny * TOUCH, C.MALLET_R, MID - C.MALLET_R);
        return { nx, ny, cx, cy, ok: true };
      }
      const want = Math.atan2(C.H - P.y, shot.x - P.x) + shot.err;
      let a = want;
      for (let i = 0; i < 4; i++) {             // allow for the speed the puck already has
        nx = Math.cos(a); ny = Math.sin(a);
        const vn = P.vx * nx + P.vy * ny;
        const push = (1 + MALLET_BOUNCE) * (shot.speed - vn);
        a = clamp(a + (want - Math.atan2(P.vy + push * ny, P.vx + push * nx)), want - 0.7, want + 0.7);
      }
      nx = Math.cos(a); ny = Math.sin(a);
      const cx = P.x - nx * TOUCH, cy = P.y - ny * TOUCH;
      return { nx, ny, cx, cy, ok: ny > 0.15 && inX(cx) && cy >= C.MALLET_R && cy <= MID - C.MALLET_R };
    }

    /* How far a shot passes from the opposing mallet, following one bank if there is one. */
    function clearance(P, aimX, foe) {
      const left = C.PUCK_R, width = C.W - 2 * left;
      const t = (foe.y - P.y) / (C.H - P.y);
      let x = (P.x + (aimX - P.x) * t - left) / width;
      x = Math.abs(((x + 1) % 2 + 2) % 2 - 1);  // unfold the reflections
      return Math.abs(left + x * width - foe.x);
    }

    function chooseShot(P, me, foe) {
      const speed = skill.strike * (0.72 + 0.28 * random());
      const err = gauss() * skill.aimErr;
      const spot = () => C.W / 2 + (random() * 2 - 1) * 78;
      const options = [];
      for (let i = 0; i < 5; i++) {
        const bank = random() < skill.bank;
        let x = spot();
        if (bank) x = random() < 0.5 ? 2 * C.PUCK_R - x : 2 * (C.W - C.PUCK_R) - x;
        const shot = { x, err, speed, bank };
        if (aim(shot, P).ok) options.push([shot, random() * 60 + skill.awareness * clearance(P, x, foe)]);
      }
      if (options.length) return options.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
      const off = P.x - C.W / 2;                // clear outwards, away from the goal mouth
      const side = Math.abs(off) > 40 ? Math.sign(off) : (P.x >= me.x ? 1 : -1);
      return { clear: true, side, speed: speed * 0.7 };
    }

    /* Finds the earliest moment the puck can be struck properly. */
    function makePlan(pts, me, foe) {
      const first = pts[0];
      if (first.vy > 200 && first.y > 330) return null;   // already leaving
      for (let i = 6; i < pts.length; i += 6) {
        const P = pts[i];
        if (P.y > 470 || P.y < C.PUCK_R || Math.hypot(P.vx, P.vy) > skill.canHit) continue;
        if (P.y < 80 && P.vy < -100) continue;            // about to bounce or go in; not a chance
        const t = i * LOOK;
        const swing = 1.2 * skill.strike / skill.accel + 0.03;
        const behind = Math.max(C.MALLET_R, P.y - TOUCH - 25);
        const around = me.y > P.y - 30 ? 0.12 : 0;
        if (travelTime(me, P.x, behind) + swing + around > t) continue;
        const shot = chooseShot(P, me, foe);
        return { shot, at: clock + t };
      }
      return null;
    }

    /* Where to be right now, and how fast to be moving, to carry out the plan. */
    function followPlan(pts) {
      const left = plan.at - clock;
      const at = Math.max(0, Math.round(left / LOOK));
      if (at >= pts.length) return null;
      const P = pts[at];
      const s = plan.shot;
      if (left > 0.05) {
        if (P.y > 500 || Math.hypot(P.vx, P.vy) > skill.canHit * 1.15) return null;
        const a = aim(s, P);
        if (!a.ok) return null;
        plan.a = a;
      } else if (!plan.a) return null;
      const { nx, ny, cx, cy } = plan.a;
      const run = 0.6 * s.speed * s.speed / skill.accel + 6;
      const T = 2 * run / s.speed;              // time the swing takes from a standing start
      let back, v;
      if (left >= T) { back = run; v = 0; }
      else if (left > 0) { const u = (T - left) / T; back = run * (1 - u * u); v = s.speed * u; }
      else { back = s.speed * left; v = s.speed; }
      return { x: cx - nx * back, y: cy - ny * back, vx: nx * v, vy: ny * v, swing: left < T };
    }

    /*
     * If the puck is on the goal side of the mallet, going straight for the target could knock it
     * in. Go round it on whichever side is roomier.
     */
    function goRound(w, me, puck) {
      const inWay = puck.y < me.y + 25 && w.y < me.y + 5;
      const dx = w.x - me.x, dy = w.y - me.y, len2 = dx * dx + dy * dy || 1;
      const t = clamp(((puck.x - me.x) * dx + (puck.y - me.y) * dy) / len2, 0, 1);
      const gap = Math.hypot(me.x + dx * t - puck.x, me.y + dy * t - puck.y);
      if (!inWay || gap > TOUCH + 10) { detour = 0; return w; }
      if (!detour) {
        detour = me.x >= puck.x ? 1 : -1;
        const room = detour > 0 ? C.W - puck.x : puck.x;
        if (room < TOUCH + C.MALLET_R + 5) detour = -detour;
      }
      const side = puck.x + detour * (TOUCH + 20);
      const beside = (me.x - puck.x) * detour > TOUCH;
      return { x: side, y: beside ? Math.max(C.MALLET_R, puck.y - 30) : Math.max(me.y, puck.y + 20), vx: 0, vy: 0 };
    }

    function decide(game) {
      const st = game.state, mine = st.mallets[player], other = st.mallets[1 - player];
      const me = { x: mine.x, y: flip(mine.y) }, foe = { x: other.x, y: flip(other.y) };
      const guard = { x: C.W / 2, y: skill.guardY, vx: 0, vy: 0 };
      if (st.phase !== 'play') { plan = null; want = guard; return; }

      history.push({ t: clock, x: st.puck.x, y: st.puck.y, vx: st.puck.vx, vy: st.puck.vy });
      while (history.length > 1 && history[1].t <= clock - skill.delay + 1e-6) history.shift();
      const seen = history[0], age = clock - seen.t;

      if (lastSeen) {                           // a new trajectory gets a fresh misjudgement
        const jump = Math.hypot(seen.vx - lastSeen.vx, seen.vy - lastSeen.vy);
        if (jump > 25 + 0.03 * Math.hypot(seen.vx, seen.vy)) readErr = gauss() * skill.readErr;
      }
      lastSeen = seen;

      const pts = predict(seen, age), puck = pts[0];
      rest -= THINK_STEPS * DT;

      if (plan && clock > plan.at + 0.05) {     // finished the swing: ignore the puck for a moment
        plan = null;
        rest = skill.delay + 0.06;
      }
      if (!plan && rest <= 0) plan = makePlan(pts, me, foe);
      if (plan) {
        const w = followPlan(pts);
        if (w) { want = w.swing ? w : goRound(w, me, puck); return; }
        plan = null;
      }

      // Guard: shade towards the puck; if it is coming, stand where it will cross the guard line.
      guard.x += clamp((puck.x - C.W / 2) * 0.4, -95, 95);
      if (puck.vy < -60 && puck.y > skill.guardY) {
        const cross = pts.find(p => p.y <= skill.guardY + 20);
        if (cross) guard.x = clamp(cross.x, POST_L - 45, POST_R + 45);
      } else if (puck.y < skill.guardY + 40) {
        guard.y = clamp(puck.y - 50, 60, skill.guardY);
      }
      want = dodge(pts, me) || goRound(guard, me, puck);
    }

    /* A puck rebounding from behind must not hit the back of the mallet: step out of its way. */
    function dodge(pts, me) {
      for (let i = 0; i < pts.length && i < 0.5 / LOOK; i += 2) {
        const p = pts[i];
        if (Math.hypot(p.x - me.x, p.y - me.y) > TOUCH + 6) continue;
        if (p.y > me.y - 8 || p.vy < 0) return null;   // in front, or still coming: block it
        const v = Math.hypot(p.vx, p.vy);
        if (v < 60) return null;                // slow: goRound copes
        const ux = p.vx / v, uy = p.vy / v;
        const across = (me.x - p.x) * -uy + (me.y - p.y) * ux;  // which side of its path am I on?
        const side = across >= 0 ? 1 : -1, go = TOUCH + 25 - Math.abs(across);
        return { x: me.x - uy * side * go, y: me.y + ux * side * go, vx: 0, vy: 0 };
      }
      return null;
    }

    /* Moves the mallet towards `want` with limited speed and acceleration, so it looks smooth. */
    function move(m) {
      if (!want) return;
      const dx = want.x - m.x, dy = want.y - flip(m.y), d = Math.hypot(dx, dy);
      const pull = d > 0.01 ? Math.min(d * 16, Math.sqrt(1.4 * skill.accel * d)) / d : 0;
      let vx = want.vx + dx * pull, vy = want.vy + dy * pull;
      const v = Math.hypot(vx, vy);
      if (v > skill.speed) { vx *= skill.speed / v; vy *= skill.speed / v; }
      let ax = vx - m.cx, ay = vy * sign - m.cy;
      const a = Math.hypot(ax, ay), max = skill.accel * DT;
      if (a > max) { ax *= max / a; ay *= max / a; }
      m.cx += ax; m.cy += ay;
      m.x += m.cx * DT; m.y += m.cy * DT;
    }

    return {
      reset,
      step(game, m, stepCount) {
        clock += DT;
        if (stepCount % THINK_STEPS === 0) decide(game);
        move(m);
      },
    };
  }

  // ---------------------------------------------------------------- game

  function create(options) {
    const opt = Object.assign({ mode: 'cpu', level: 'medium', target: 7 }, options);
    const random = makeRandom(opt.seed == null ? Math.floor(Math.random() * 4294967296) : opt.seed);
    // opt.computers = [level|null, level|null] overrides mode; used by the tests.
    const levels = opt.computers || [null, opt.mode === 'cpu' ? opt.level : null];
    const computers = levels.map((lv, i) => (lv ? makeComputer(i, lv, random) : null));

    const mallet = y => ({ x: C.W / 2, y, vx: 0, vy: 0 });
    const state = {
      phase: 'ready', paused: false, score: [0, 0], winner: null,
      serveTo: random() < 0.5 ? 0 : 1, timer: 0, rally: 0,
      puck: { x: C.W / 2, y: MID, vx: 0, vy: 0, visible: true },
      mallets: [mallet(C.H - 130), mallet(130)],
    };
    const puck = state.puck, mallets = state.mallets;
    // Private per-mallet data: pointer target, commanded velocity (computer only), last hit time.
    const bodies = mallets.map(m => ({ x: m.x, y: m.y, cx: 0, cy: 0, tx: m.x, ty: m.y, hitAt: -9 }));

    let now = 0, steps = 0, spare = 0;
    let events = [];
    let wallAt = -9, wallNx = 0, wallNy = 0, wallEventAt = -9, wallEventSpeed = 0;
    let slipSide = 0, slipAt = -9, jam = 0, escape = 0;
    let idle = 0, sameHalf = 0, half = 0;

    function setTarget(player, x, y) {
      const b = bodies[player];
      if (!b || Number.isNaN(+x) || Number.isNaN(+y)) return;
      const t = { x: +x, y: +y };
      keepMalletInHalf(t, player);
      b.tx = t.x; b.ty = t.y;
    }

    function start() {
      if (state.phase !== 'ready' && state.phase !== 'over') return;
      if (state.phase === 'over') state.serveTo = random() < 0.5 ? 0 : 1;
      state.score[0] = state.score[1] = 0;
      state.winner = null;
      serve(state.serveTo);
    }

    function serve(to) {
      state.phase = 'serve';
      state.serveTo = to;
      state.timer = C.SERVE_TIME;
      state.rally = 0;
      const y = to === 0 ? MID + 150 : MID - 150;
      // Put it in the middle unless a mallet is there already.
      const free = x => Math.hypot(bodies[to].x - x, bodies[to].y - y) > TOUCH + 4;
      const x = [C.W / 2, C.W / 2 - 140, C.W / 2 + 140].find(free);
      Object.assign(puck, { x, y, vx: 0, vy: 0, visible: true });
      idle = sameHalf = jam = escape = 0;
      half = to;
      computers.forEach(c => c && c.reset());
      events.push({ type: 'serve', to });
    }

    function moveMallets() {
      for (let i = 0; i < 2; i++) {
        const b = bodies[i];
        if (computers[i]) computers[i].step(game, b, steps);
        else {
          const dx = b.tx - b.x, dy = b.ty - b.y, d = Math.hypot(dx, dy);
          const go = Math.min(d * (1 - Math.exp(-FOLLOW * DT)), C.MALLET_MAX_SPEED * DT);
          if (d > 1e-6) { b.x += dx / d * go; b.y += dy / d * go; }
        }
        keepMalletInHalf(b, i);
      }
    }

    /* Publishes positions and measures real velocity, after any blocking by the puck. */
    function finishMallets() {
      for (let i = 0; i < 2; i++) {
        const b = bodies[i], m = mallets[i];
        const vx = (b.x - m.x) / DT, vy = (b.y - m.y) / DT;
        m.vx += (vx - m.vx) * VEL_SMOOTH;
        m.vy += (vy - m.vy) * VEL_SMOOTH;
        const v = Math.hypot(m.vx, m.vy);
        if (v > C.MALLET_MAX_SPEED) { m.vx *= C.MALLET_MAX_SPEED / v; m.vy *= C.MALLET_MAX_SPEED / v; }
        m.x = b.x; m.y = b.y;
      }
    }

    function onWall(type, x, y, speed, nx, ny) {
      if (type === 'back') return;
      wallAt = now; wallNx = nx; wallNy = ny;
            // A puck sliding or rattling along a wall makes one event, not hundreds.
      if (speed > 40 && (now - wallEventAt > 0.06 || speed > 2 * wallEventSpeed)) {
        events.push({ type, x, y, speed });
        wallEventAt = now; wallEventSpeed = speed;
      }
    }

    /* Puck against mallet i. The mallet is not slowed by the puck. Returns true on contact. */
    function hitMallet(i) {
      const b = bodies[i], m = mallets[i];
      let nx = puck.x - b.x, ny = puck.y - b.y, d = Math.hypot(nx, ny);
      if (d >= TOUCH) return false;
      if (d < 1e-6) { nx = 0; ny = i === 0 ? -1 : 1; d = 1; } else { nx /= d; ny /= d; }
      puck.x = b.x + nx * TOUCH;
      puck.y = b.y + ny * TOUCH;

      const vn = (puck.vx - m.vx) * nx + (puck.vy - m.vy) * ny;
      if (vn < 0) {
        const squeezed = now - wallAt < SQUEEZE_WINDOW && nx * wallNx + ny * wallNy < -0.2;
        // Gentle contacts do not bounce, so a puck can be trapped and pushed.
        const e = squeezed ? 0 : MALLET_BOUNCE * clamp((-vn - 30) / 120, 0, 1);
        puck.vx -= (1 + e) * vn * nx;
        puck.vy -= (1 + e) * vn * ny;
        if (-vn > 30 && now - bodies[i].hitAt > 0.08) {
          state.rally++;
          events.push({ type: 'mallet', player: i, x: b.x + nx * C.MALLET_R, y: b.y + ny * C.MALLET_R, speed: -vn });
        }
      }
      b.hitAt = now;
      return true;
    }

    /*
     * The puck is caught between mallet b and a wall, or between both mallets. Mallets cannot pass
     * through it, so they are held off, and the puck is let slip out sideways at a modest speed.
     * (nx, ny) is the direction of the squeeze.
     */
    function slipOut(b, nx, ny, speedBefore) {
      const tx = -ny, ty = nx;
      let side = (puck.x - b.x) * tx + (puck.y - b.y) * ty;
      if (Math.abs(side) < 1) side = (C.W / 2 - puck.x) * tx + (MID - puck.y) * ty || 1;
      // Keep to one side during a squeeze; changing its mind every step would make it shiver.
      if (now - slipAt > SQUEEZE_WINDOW) slipSide = Math.sign(side);
      slipAt = now;
      side = slipSide;
      const along = (puck.vx * tx + puck.vy * ty) * side;
      const add = Math.max(0, SLIP_SPEED - along);
      puck.vx += tx * side * add;
      puck.vy += ty * side * add;
      limitSpeed(Math.max(SQUEEZE_MAX_EXIT, speedBefore));
    }

    /*
     * A puck wedged in a corner may have no free way out. After JAM_TIME it runs along the wall,
     * towards the middle of the table or away from the goal mouth, and mallets give way to it.
     */
    function runFree() {
      escape -= DT;
      let tx = -wallNy, ty = wallNx;
      const dir = Math.abs(ty) > 0.3 ? ty * (MID - puck.y) : tx * (puck.x - C.W / 2);
      if (dir < 0) { tx = -tx; ty = -ty; }
      puck.vx = tx * ESCAPE_SPEED - wallNx * 30;  // lean on the wall, to follow a corner round
      puck.vy = ty * ESCAPE_SPEED - wallNy * 30;
      puck.x += puck.vx * DT; puck.y += puck.vy * DT;
      collideWalls(puck, true, onWall);
      const clear = bodies.every(b => Math.hypot(b.x - puck.x, b.y - puck.y) > TOUCH + 4);
      if (clear) escape = 0;
      bodies.forEach(giveWay);
    }

    /* Moves mallet i off the puck if they overlap. */
    function giveWay(b, i) {
      for (let pass = 0; pass < 12; pass++) {   // the walls may push it back, so try a few times
        const dx = b.x - puck.x, dy = b.y - puck.y, d = Math.hypot(dx, dy);
        if (d >= TOUCH - 0.01) return;
        if (d > 1e-6) { b.x = puck.x + dx / d * TOUCH; b.y = puck.y + dy / d * TOUCH; }
        else b.y += i === 0 ? -TOUCH : TOUCH;
        keepMalletInHalf(b, i);
      }
    }

    function limitSpeed(max) {
      const v = Math.hypot(puck.vx, puck.vy);
      if (v > max) { puck.vx *= max / v; puck.vy *= max / v; }
    }

    function playStep() {
      if (escape > 0) return runFree();
      const keep = Math.exp(-DRAG * DT);
      const speedBefore = Math.hypot(puck.vx, puck.vy);
      puck.vx *= keep; puck.vy *= keep;
      puck.x += puck.vx * DT; puck.y += puck.vy * DT;

      // Settle against everything in turn. Usually one pass finds nothing.
      let touched = false;
      for (let pass = 0; pass < 6; pass++) {
        const a = hitMallet(0), b = hitMallet(1);
        const x = puck.x, y = puck.y;
        const recentHit = now - Math.max(bodies[0].hitAt, bodies[1].hitAt) < SQUEEZE_WINDOW;
        collideWalls(puck, recentHit && now - wallAt < SQUEEZE_WINDOW, onWall);
        if (a || b) touched = true;
        if (!a && !b && x === puck.x && y === puck.y) break;
      }

      if (touched) {
        // The puck is now legally placed. Any mallet still overlapping it gives way.
        for (let i = 0; i < 2; i++) {
          const b = bodies[i];
          giveWay(b, i);
          if (now - b.hitAt < DT && now - wallAt < DT &&
              (puck.x - b.x) * wallNx + (puck.y - b.y) * wallNy < -0.5 * TOUCH) slipOut(b, wallNx, wallNy, speedBefore);
        }
        const [p, q] = bodies;
        if (now - p.hitAt < SQUEEZE_WINDOW && now - q.hitAt < SQUEEZE_WINDOW) {
          const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || 1;
          const between = ((puck.x - p.x) * dx + (puck.y - p.y) * dy) / d;
          if (between > 0.5 * TOUCH && d - between > 0.5 * TOUCH) slipOut(p, dx / d, dy / d, speedBefore);
        }
      }
      limitSpeed(C.MAX_SPEED);

      const lastHit = Math.max(bodies[0].hitAt, bodies[1].hitAt);
      const jammed = now - lastHit < SQUEEZE_WINDOW / 2 && now - wallAt < SQUEEZE_WINDOW / 2;
      jam = jammed ? jam + DT : 0;
      if (jam > JAM_TIME) { jam = 0; escape = ESCAPE_TIME; }

      const over = Math.max(-puck.y, puck.y - C.H);
      if (over > GOAL_LINE_PAST) return goal(puck.y < MID ? 0 : 1);
      antiStall(over);
    }

    function goal(scorer) {
      state.score[scorer]++;
      state.phase = 'goal';
      state.timer = C.GOAL_TIME;
      state.serveTo = 1 - scorer;
      events.push({ type: 'goal', player: scorer, x: puck.x, y: puck.y, speed: Math.hypot(puck.vx, puck.vy) });
    }

    /* Keeps the game moving when the puck has gone dead. */
    function antiStall(over) {
      const speed = Math.hypot(puck.vx, puck.vy);
      const inMouth = puck.x > POST_L && puck.x < POST_R;
      if (inMouth && over > -4 && speed < 150) {  // teetering on the goal line: it drops in
        puck.vy += (puck.y < MID ? -1 : 1) * 500 * DT;
        return;
      }
      const h = puck.y > MID ? 0 : 1;
      if (h !== half) { half = h; sameHalf = 0; } else sameHalf += DT;
      idle = speed < 45 ? idle + DT : 0;

      const onCentreLine = Math.abs(puck.y - MID) < 30;
      if (idle > (onCentreLine ? 1.2 : 3.5)) {
        // Off the centre line into a random half; otherwise back towards the middle.
        const a = onCentreLine ? (random() < 0.5 ? 1 : -1) * (Math.PI / 2 + (random() - 0.5) * 0.8)
          : Math.atan2(MID - puck.y, C.W / 2 - puck.x) + (random() - 0.5) * 0.5;
        nudge(Math.cos(a) * 330, Math.sin(a) * 330);
      } else if (sameHalf > 12) serve(1 - half);  // held in one half too long: the other side gets it
    }

    function nudge(vx, vy) {
      puck.vx = vx; puck.vy = vy;
      idle = 0;
      events.push({ type: 'nudge', x: puck.x, y: puck.y, speed: Math.hypot(vx, vy) });
    }

    function substep() {
      now += DT; steps++;
      moveMallets();
      if (state.phase === 'play') playStep();
      else {
        state.timer -= DT;
        if (state.phase === 'serve') {            // the puck stands still and mallets go round it
          bodies.forEach(giveWay);
          if (state.timer <= 0) { state.phase = 'play'; state.timer = 0; }
        } else if (state.phase === 'goal') {
          puck.vx *= 1 - 3 * DT;
          puck.vy += (puck.y < MID ? -1 : 1) * 900 * DT;   // carry on into the pocket and stay there
          puck.x += puck.vx * DT; puck.y += puck.vy * DT;
          limitSpeed(C.MAX_SPEED);
          collideWalls(puck, false, null);
          if (state.timer < 0.35) puck.visible = false;
          if (state.timer <= 0) afterGoal();
        }
      }
      finishMallets();
    }

    function afterGoal() {
      state.timer = 0;
      const leader = state.score[0] >= opt.target ? 0 : state.score[1] >= opt.target ? 1 : null;
      if (leader === null) return serve(state.serveTo);
      state.phase = 'over';
      state.winner = leader;
      puck.vx = puck.vy = 0;
      events.push({ type: 'over', winner: leader });
    }

    const game = {
      state,
      setTarget,
      start,
      setPaused(p) { state.paused = !!p; },
      step(dt) {
        if (!state.paused && dt > 0 && state.phase !== 'ready' && state.phase !== 'over') {
          spare += Math.min(dt, MAX_FRAME);
          while (spare >= DT - 1e-9) {
            spare -= DT;
            substep();
            if (state.phase === 'over') { spare = 0; break; }
          }
        }
        const out = events;
        events = [];
        return out;
      },
    };
    return game;
  }

  const AirHockey = { C, LEVELS, create };
  root.AirHockey = AirHockey;
  if (typeof module !== 'undefined' && module.exports) module.exports = AirHockey;
})(typeof globalThis !== 'undefined' ? globalThis : this);
