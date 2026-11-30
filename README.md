# MCLA ModTool 3

Midnight Club: Los Angeles save editor for **PS3 and Xbox 360** — same look
as ModTool 2, fixed, with new mods added.

## What was wrong with ModTool 2 (why it "did work but didn't")

1. **preload.js was missing from the packaged exe.** `main.js` loads
   `preload.js` (it exposes `window.mclaPS3` — the PS3 decrypt/encrypt
   bridge), but `package.json` only packaged `["main.js", "index.html"]`.
   The exe ran with no preload, so every PS3 button silently did nothing.
   **Fixed:** `package.json` now packages
   `["main.js", "preload.js", "index.html", "vendor/**/*"]`.
2. **pfdtool was missing from both zips.** The PS3 decrypt/encrypt flow
   needs `pfdtool.exe` + `games.conf` + `global.conf` in `vendor/pfdtool/`.
   Neither zip had them. **Fixed (packaging):** the folder exists in this
   bundle with a README telling you exactly what to drop in. Without it,
   use the DECRYPT.bat / ENCRYPT.bat kit externally (the tool tells you so
   on its first card) — browser mode works fine that way.
3. **Blank page.** If `index.html` wasn't sitting at the repo root next to
   `main.js`, `win.loadFile(index.html)` fails and the window opens white.
   This bundle keeps all four files at the top level, exactly as the
   original `ADD_THESE_FILES.txt` instructed. (The page itself was also
   render-tested in a browser engine: title + Step 1 card render.)

## Build the exe

Push this folder to a GitHub repo (top level, next to nothing else) — the
included `.github/workflows/build-exe.yml` builds `MCLA_ModTool_3.exe`
(portable) on every push and attaches it as the `MCLA_ModTool_3` artifact.
Or locally: `npm install && npm run dist`.

## What's new in ModTool 3

### Card 0 — PS3 setup
Plain-English PS3 flow (decrypt → edit → encrypt → verify) and the blank-page
explanation, right at the top.

### Card 5 — Performance, the 13-byte line
Every car's hidden performance line lives at **record + 63** (13 bytes):
`[Engine0, Engine1, Engine2, Trans0, Trans1, Susp0, Susp1, Brake, Tire,
Engine3, Engine4, Engine5, Engine6]`. Stock is all 2s. The card shows all
13 named states, a live hex readout, and one-click presets:
- **Speed 299** — `[127,127,127,127,127,3,212,3,3,3,3,3,3]`
- **Speed 280 (Riviera set)** — `[205,241,127,205,2,2,212,61,2,2,2,2,2]`
- **DRIFT MOD** — `[2,2,223,3,2,2,212,2,2,0,0,10,0]` (the community drift
  code, verified byte-for-byte inside your own `My v8.sav` on the '08 CLK63)
- **Drag** — `[161,161,127,205,2,2,212,61,2,2,2,2,2]`
- **DB9 Brick** — `[159,143,127,111,95,79,63,47,31,5,5,5,5]`
- **Stock** — all 2s

Plus a dropdown with **64 named HB speed sets** from your
`MCLA_HB_SPEED_MODS.txt` (Corvette Z06 290 MPH, Challenger, Camaro Concept
286, 65 Malibu, Riviera +280, Chrome Camaro, …) and 3 LSPD drift sets.

### Card 6 — Grip Bite Drift Physics (Midnight Club 3 style)
MC3 lets you dial cornering bite in its pause menu (Drift Factor,
Traction, Friction Bias). MCLA has no such menu — so this card builds the
same feel from the two things the save *does* control:

- **Drift Factor slider → Engine state 2** (223 = the drift state).
- **Traction slider → Tire state** (higher = more bite).
- **Friction Bias slider → Brake state** (10 = drift brake bite).
- **Suspension sliders → Susp states 0/1.**
- **Wheel block written together with the perf line:** tire width, rim
  size, tire profile, ride height (the MC3 wheel/tire sizing rule).

Presets (all verified against your save data):
- **MC3 Grip Bite** — drift engine + bite suspension/brakes/tires, 116-wide
  tires, 28" rims, 0 profile, ride 11. Slides the tail out, then catches.
- **Balanced Drift & Grip** — same drift engine, softer bite, 92-wide, 24"
  rims. Easy to hold a slide.
- **Max Grip** — speed engine + full bite, 116-wide, 28" rims. Planted.

RPM / wheel power note: the save can't raise the engine's real redline —
the perf line is a state table, not horsepower. The 212 in Engine state 6
is what every 280–299 mph mod uses, and the drift state 223 is what makes
the back end step out. If you want true RPM/power changes, that's game-data
modding (see the PCK card), not save editing.

### Card 7 — PCK Physics (game data, .pck)
Opens a **Midnight Club 3 Remix** `.pck` file and edits the real physics
numbers the Performance Editor works with — 34 fields with the exact
offsets from that editor: DriftCG, FrictionHandlingStandard, Static /
Sliding Friction and Optimum Slip % (front + rear), MaxHorsePower,
Idle / Opt / Max / Engage RPM, BoostHP, VehGyro Drift / Turn / Yaw /
TurnLimit, Aero Down / Drag, and more. The **Grip Bite** button scales the
file's *own* values (DriftCG ×1.5, StaticFric ×1.15, SlidingFric ×0.9,
OptimumSlip ×1.3, MaxHP ×1.15, VehGyro Drift ×1.5, …) and downloads it as
`*_grip.pck`.

⚠️ **This card edits GAME DATA, not your save — and the layout is the MC3
Remix format. Test on a backup copy first.** MCLA on PS3 keeps its physics
inside RPF game data, not in .pck files, so treat this as an MC3 Remix
tool. The save-level grip mod (Card 6) is the verified PS3 path.

## PS3 flow (the short version)

1. Copy your MCLA save folder off the PS3 (or use the DECRYPT.bat kit).
2. Decrypt → open the decrypted `RAGE.SAV` in the tool (or open the save
   folder directly in the exe once `vendor/pfdtool` is filled in).
3. Pick a car, apply a preset or the Grip Bite mod, save.
4. Copy the file back over `RAGE.SAV`, run ENCRYPT.bat, put it back on
   the PS3. The tool verifies the encrypt by re-decrypting and comparing.
5. Xbox 360: open `mc4.sav` directly; after downloading, rehash + resign
   in Modio before copying it back.

## Files in this bundle

- `index.html` — the whole tool (same ModTool 2 look, new cards added)
- `main.js` — Electron main (IPC: open/write save, pfdtool decrypt/encrypt,
  R35 `carchive_cache2.rpf` installer)
- `preload.js` — exposes `window.mclaPS3` to the page
- `package.json` — fixed file list (preload + vendor included)
- `.github/workflows/build-exe.yml` — GitHub Actions Windows build
- `vendor/pfdtool/` — drop `pfdtool.exe` + `games.conf` + `global.conf` here
