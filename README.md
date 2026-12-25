# Air hockey

Top-down air hockey in the browser. Play the computer (easy, medium, hard) or a friend on the same screen, first to 3, 5 or 7.

Open `index.html` in a browser. There is nothing to install or build.

## Controls

- Mouse, finger or arrow keys: red mallet (bottom)
- WASD, or a second finger on the top half: blue mallet in two-player games
- P or Space: pause
- M: mute

## Files

- `index.html`: page, drawing, input, sound and menus
- `engine.js`: rules, physics and computer opponent (no DOM)
- `test-engine.js`: engine checks, run with `node test-engine.js 6`
- `SPEC.md`: the interface between the page and the engine
