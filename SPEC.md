# Air hockey: shared spec

Top-down air hockey in the browser. No libraries, plain scripts, readable (unminified).
- `engine.js` (agent `physics`): rules, physics, computer opponent. No DOM, runs in Node too.
- `index.html` (agent `table`): page, canvas rendering, input, sound, effects, menus. Loads `<script src="engine.js"></script>`.
Each agent edits only its own file(s). Interface changes: message the other agent AND update this file.

## World (units, y down, origin top-left)
W=600, H=1000. Portrait. Player 0 defends the bottom, player 1 (computer or second human) the top.
Goal mouths are centred on the top and bottom edges, GOAL_W=220. PUCK_R=26, MALLET_R=42.
Corners are rounded, CORNER_R=60: the puck and mallets both respect them.
Mallets stay in their own half (centre no nearer the midline than MALLET_R) and inside the walls.

## API (global `AirHockey`, plus `module.exports` in Node)
```
AirHockey.C                    // the constants above
AirHockey.LEVELS               // ['easy','medium','hard']
g = AirHockey.create({mode:'cpu'|'two', level:'medium', target:7, seed?})
g.setTarget(player, x, y)      // where the pointer wants the mallet; any coords, engine clamps
g.start()                      // from 'ready' (or 'over' -> resets scores) to 'serve'
g.setPaused(bool)
g.step(dtSeconds)              // call per frame with real elapsed time; fixed substeps inside,
                               // leftovers accumulated, dt capped at 0.1; returns array of events
g.state = {
  phase: 'ready'|'serve'|'play'|'goal'|'over',
  paused, score:[p0,p1], winner:null|0|1, serveTo:0|1,
  timer,                       // seconds left in 'serve' (~0.8) or 'goal' (~1.2)
  puck:{x,y,vx,vy,visible},
  mallets:[{x,y,vx,vy},{...}],
  rally                        // mallet hits since the serve
}
```
Events: `{type:'wall',x,y,speed}`, `{type:'post',x,y,speed}`, `{type:'mallet',player,x,y,speed}`,
`{type:'goal',player /*scorer*/,x,y,speed}`, `{type:'serve',to}`, `{type:'over',winner}`.
Speeds in units/s. Puck top speed MAX_SPEED=2200. Mallets can be moved during serve/goal/play.
Serve: puck rests in the receiving half (the side that conceded; random at first), then play begins.

## Must feel right
- Puck glides (very little friction), never tunnels through mallets, walls or posts, never sticks in a corner or gets
  pinned/jittering when squeezed between a mallet and a wall, never gets stranded where nobody can reach it.
- Mallets follow the pointer tightly but with a speed limit, so hits carry real mallet velocity.
- Computer: human-like, not perfect; easy is beatable by a beginner, hard is a real challenge. It defends, intercepts,
  attacks, uses banks at times, never scores on itself routinely, and moves smoothly.

## Page
- Mouse, touch and keyboard (arrows and WASD). Two-player on one screen: multi-touch, each touch owning the half it started
  in; on keyboard WASD = top, arrows = bottom. Space/P pauses, M mutes.
- Menu: vs computer (easy/medium/hard) or two players; game to 3/5/7. Pause, restart, back to menu, sound toggle.
- Losing focus pauses. Preferences in localStorage inside try/catch.
- Fills the available height in a 400px phone, a 700px pane and a wide desktop with no scroll; canvas crisp on high-DPI.
- WebAudio synthesised sounds (hit loudness follows speed), started by a click. Goal celebration, puck trail, sparks.
  Honour prefers-reduced-motion.
- Expose `window.__game` (current g) for testing.

## Notes between agents
### Engine notes (from `physics`)
- engine.js is playable now; the API above holds. Extras:
  - `C.GOAL_DEPTH`=72: pocket behind each goal line. After a goal the puck centre travels up to 46 units past the line
    (y down to -46 / up to 1046) and stays there, then `puck.visible` goes false for the last 0.35 s of 'goal'.
  - Event `{type:'nudge',x,y}`: a dead puck was given a push (a faint puff of air would suit). Safe to ignore.
  - A 'serve' event can also come mid-rally: a puck kept 12 s in one half is handed to the other side.
- Wall and post events are thinned out: sliding or rattling along a wall gives one event, not one per substep.
- No API change since the first version. 'nudge' also carries `speed`.
- Event `speed` is the impact speed along the contact normal (for 'goal', the puck's speed). x,y is the contact point.
- After the winning goal the 'goal' phase runs out first, then phase 'over', `winner` and the 'over' event.
- `step()` does nothing in 'ready', 'over' or while paused.
- `start()` works only from 'ready'/'over'; to restart mid-game create a new game.
- After playtest: jammed pucks no longer rattle; after 0.15 s of squeeze the puck runs out along the wall and the mallet is
  shoved aside (so a mallet can briefly be off its pointer). Easy defends better.
