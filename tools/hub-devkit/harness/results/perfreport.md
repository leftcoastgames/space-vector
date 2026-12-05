# Hub performance profile — 2026-12-05T02:56:50.604Z

- host: node v24.23.0, linux x64 · viewport 1280x800 · 10s per scene
- scenes: idle-spawn, fast-flight, belt, sun-near, menu, overlay, ghosts12, docked, autopilot
- every scene runs a fixed calibration probe (2e7 sqrt ops) before sampling — compare it across passes to prove the CPU throttle was active
- "unaccounted" = frame mean − JS phase means − render mean: compositing, style/layout outside the hub DOM writes, GC drift
- "phaser frames" is update() call count since perfReset — pair it with fps to spot a parked loop (fps ~0 with rAF still firing = Phaser paused)

## Environment

| pass | browser args | cpu throttle | renderer | calibration ms |
|---|---|---|---|---|
| potato  (softwareGL + cpu4x) | --disable-gpu | 4x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 170.2 |
| softwareGL only | --disable-gpu | 1x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 42.5 |
| cpu4x only | — | 4x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 175.7 |
| baseline | — | 1x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 42 |

## potato  (softwareGL + cpu4x)

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 35.6 | 382 | 33.4 | 1.2 | 1.5 | 0.8 | 0.1 | 0.8 | 10.7 | 1.42 | 8.74 | 13.39 |
| fast-flight | 47.9 | 492 | 33.4 | 1.1 | 1.8 | 0.7 | 0.3 | 0.7 | 5.7 | 1.5 | 4.36 | 13.79 |
| belt | 56 | 582 | 16.8 | 0.8 | 1 | 0.5 | 0.1 | 0.6 | 4.7 | 1.34 | 3.35 | 12.22 |
| sun-near | 49.1 | 507 | 33.4 | 1 | 1.2 | 0.6 | 0.2 | 0.7 | 8 | 1.26 | 6.08 | 12.45 |
| menu | 35.9 | 376 | 33.4 | 1.5 | 1.3 | 0.8 | 0.3 | 0.8 | 10.4 | 2.01 | 8.38 | 14.25 |
| overlay | 57.2 | 0 | 16.8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| ghosts12 | 36 | 376 | 33.4 | 1.6 | 1.5 | 0.8 | 0.4 | 0.9 | 10.8 | 2.25 | 8.68 | 13.31 |
| docked | 33.8 | 356 | 33.4 | 1.5 | 1.4 | 0.8 | 0.4 | 0.8 | 11.7 | 2.22 | 9.35 | 13.84 |
| autopilot | 35.2 | 375 | 33.4 | 2 | 1.6 | 0.8 | 0.4 | 0.8 | 11.2 | 2.21 | 8.49 | 13.46 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 10.78 | 4.13 | 0.002 | 0 | 2 | 2 | 1.6 |
| fast-flight | 10.32 | 3.12 | 0.002 | 0.005 | 2 | 14 | -9 |
| belt | 9.75 | 2.86 | 0 | 0.008 | 1 | 26 | -2.8 |
| sun-near | 10.33 | 3.89 | 0.001 | 0.007 | 1 | 21 | -4.8 |
| menu | 10.56 | 4.1 | 0.002 | 0.003 | 4 | 9 | -13.3 |
| overlay | 5.52 | 0.7 | 0 | 0 | 0 | 0 | -10.4 |
| ghosts12 | 10.52 | 4.28 | 0.002 | 0.001 | 4 | 4 | -19.8 |
| docked | 10.58 | 4.28 | 0 | 0 | 0 | 0 | 7.9 |
| autopilot | 10.69 | 4.2 | 0.147 | 0.041 | 284 | 288 | 1 |

### CPU profile — category rollup (share of profiled time)

| scene | categories (ms · %) |
|---|---|
| idle-spawn | native 6515.9ms · 61.4%<br>phaser 3140ms · 29.6%<br>GC 223.5ms · 2.1%<br>hub draw (render.ts) 201.2ms · 1.9%<br>browser 196.4ms · 1.9%<br>hub scene (hub.ts) 171.6ms · 1.6%<br>hub sim (system.ts) 125.9ms · 1.2%<br>hub glue 0.7ms · 0% |
| fast-flight | native 7080.5ms · 69.6%<br>phaser 2195.5ms · 21.6%<br>hub draw (render.ts) 282.3ms · 2.8%<br>hub scene (hub.ts) 202.8ms · 2%<br>browser 201.5ms · 2%<br>hub sim (system.ts) 111.1ms · 1.1%<br>GC 62.5ms · 0.6%<br>hub glue 1.4ms · 0% |
| belt | native 6768.5ms · 65.7%<br>phaser 1978.7ms · 19.2%<br>hub draw (render.ts) 357.3ms · 3.5%<br>hub scene (hub.ts) 177.6ms · 1.7%<br>browser 162.3ms · 1.6%<br>hub sim (system.ts) 82.3ms · 0.8%<br>GC 60.8ms · 0.6%<br>hub glue 6.2ms · 0.1% |
| sun-near | native 6332.9ms · 61.9%<br>phaser 2943.4ms · 28.8%<br>hub draw (render.ts) 304.4ms · 3%<br>browser 191.7ms · 1.9%<br>hub scene (hub.ts) 182.4ms · 1.8%<br>GC 110.1ms · 1.1%<br>hub sim (system.ts) 92.1ms · 0.9%<br>hub glue 4.4ms · 0% |
| menu | native 6312ms · 60.9%<br>phaser 3176.5ms · 30.7%<br>hub draw (render.ts) 275.6ms · 2.7%<br>hub scene (hub.ts) 213.7ms · 2.1%<br>browser 194.8ms · 1.9%<br>hub sim (system.ts) 95.2ms · 0.9%<br>GC 61.2ms · 0.6%<br>hub glue 9.5ms · 0.1% |
| overlay | native 4693.8ms · 44.8%<br>phaser 534ms · 5.1%<br>browser 121.8ms · 1.2%<br>GC 20ms · 0.2%<br>other 0.9ms · 0% |
| ghosts12 | native 6096.1ms · 59.1%<br>phaser 3233.1ms · 31.3%<br>hub draw (render.ts) 340.9ms · 3.3%<br>hub scene (hub.ts) 230.1ms · 2.2%<br>browser 192.9ms · 1.9%<br>hub sim (system.ts) 134.3ms · 1.3%<br>GC 61.2ms · 0.6%<br>hub glue 6.2ms · 0.1% |
| docked | native 6152.4ms · 59.3%<br>phaser 3346.2ms · 32.2%<br>hub draw (render.ts) 332.1ms · 3.2%<br>hub scene (hub.ts) 202.3ms · 1.9%<br>browser 155.6ms · 1.5%<br>hub sim (system.ts) 91.7ms · 0.9%<br>GC 67ms · 0.6%<br>hub glue 12.5ms · 0.1% |
| autopilot | native 6346.2ms · 60.3%<br>phaser 3175ms · 30.2%<br>hub scene (hub.ts) 292.3ms · 2.8%<br>hub draw (render.ts) 288.5ms · 2.7%<br>browser 191.1ms · 1.8%<br>hub sim (system.ts) 100.4ms · 1%<br>GC 93.4ms · 0.9%<br>hub glue 2.3ms · 0% |

### CPU profile — hot functions (self time, top 10 per scene)

| scene | function | where | ms | % |
|---|---|---|---|---|
| idle-spawn | `(program)` | :0 | 6515.9 | 61.4 |
| idle-spawn | `t.exports` | hub/phaser4.min.js:1 | 1523 | 14.4 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 412.3 | 3.9 |
| idle-spawn | `batch` | hub/phaser4.min.js:1 | 289.7 | 2.7 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 233.8 | 2.2 |
| idle-spawn | `(garbage collector)` | :0 | 223.5 | 2.1 |
| idle-spawn | `drawBeltSprites` | hub/render.js:746 | 95.8 | 0.9 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 83.2 | 0.8 |
| idle-spawn | `update` | hub/hub.js:1242 | 63.5 | 0.6 |
| idle-spawn | `render` | hub/hub.js:1565 | 56.2 | 0.5 |
| fast-flight | `(program)` | :0 | 7080.5 | 69.6 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 673.2 | 6.6 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 258.5 | 2.5 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 174.3 | 1.7 |
| fast-flight | `drawBeltSprites` | hub/render.js:746 | 170.6 | 1.7 |
| fast-flight | `batch` | hub/phaser4.min.js:1 | 154.9 | 1.5 |
| fast-flight | `t.exports` | hub/phaser4.min.js:1 | 125.4 | 1.2 |
| fast-flight | `update` | hub/hub.js:1242 | 64.1 | 0.6 |
| fast-flight | `(garbage collector)` | :0 | 62.5 | 0.6 |
| fast-flight | `render` | hub/hub.js:1565 | 61.9 | 0.6 |
| belt | `(program)` | :0 | 6768.5 | 65.7 |
| belt | `run` | hub/phaser4.min.js:1 | 703.3 | 6.8 |
| belt | `drawBeltSprites` | hub/render.js:746 | 270.2 | 2.6 |
| belt | `run` | hub/phaser4.min.js:1 | 214.5 | 2.1 |
| belt | `batch` | hub/phaser4.min.js:1 | 181.2 | 1.8 |
| belt | `run` | hub/phaser4.min.js:1 | 138.5 | 1.3 |
| belt | `t.exports` | hub/phaser4.min.js:1 | 122.1 | 1.2 |
| belt | `render` | hub/hub.js:1565 | 73.6 | 0.7 |
| belt | `(garbage collector)` | :0 | 60.8 | 0.6 |
| belt | `set` | hub/phaser4.min.js:1 | 60.5 | 0.6 |
| sun-near | `(program)` | :0 | 6332.9 | 61.9 |
| sun-near | `run` | hub/phaser4.min.js:1 | 1072.3 | 10.5 |
| sun-near | `run` | hub/phaser4.min.js:1 | 497.5 | 4.9 |
| sun-near | `batch` | hub/phaser4.min.js:1 | 321.6 | 3.1 |
| sun-near | `run` | hub/phaser4.min.js:1 | 316.8 | 3.1 |
| sun-near | `drawBeltSprites` | hub/render.js:746 | 199.8 | 2 |
| sun-near | `t.exports` | hub/phaser4.min.js:1 | 184.1 | 1.8 |
| sun-near | `(garbage collector)` | :0 | 110.1 | 1.1 |
| sun-near | `render` | hub/hub.js:1565 | 62.2 | 0.6 |
| sun-near | `update` | hub/hub.js:1242 | 56.7 | 0.6 |
| menu | `(program)` | :0 | 6312 | 60.9 |
| menu | `run` | hub/phaser4.min.js:1 | 1363.8 | 13.2 |
| menu | `run` | hub/phaser4.min.js:1 | 448 | 4.3 |
| menu | `run` | hub/phaser4.min.js:1 | 279.3 | 2.7 |
| menu | `batch` | hub/phaser4.min.js:1 | 243 | 2.3 |
| menu | `t.exports` | hub/phaser4.min.js:1 | 183.5 | 1.8 |
| menu | `drawBeltSprites` | hub/render.js:746 | 148.7 | 1.4 |
| menu | `set` | hub/phaser4.min.js:1 | 84.9 | 0.8 |
| menu | `render` | hub/hub.js:1565 | 71.7 | 0.7 |
| menu | `update` | hub/hub.js:1242 | 63.3 | 0.6 |
| overlay | `(program)` | :0 | 4693.8 | 44.8 |
| overlay | `clear` | :0 | 31.3 | 0.3 |
| overlay | `run` | phix/phaser4.min.js:1 | 28.1 | 0.3 |
| overlay | `bufferSubData` | :0 | 23.6 | 0.2 |
| overlay | `(garbage collector)` | :0 | 20 | 0.2 |
| overlay | `preUpdate` | phix/phaser4.min.js:1 | 19.8 | 0.2 |
| overlay | `run` | phix/phaser4.min.js:1 | 17.6 | 0.2 |
| overlay | `t.exports` | phix/phaser4.min.js:1 | 15.7 | 0.2 |
| overlay | `update` | phix/phaser4.min.js:1 | 15.4 | 0.1 |
| overlay | `(anonymous)` | phix/phaser4.min.js:1 | 15.4 | 0.1 |
| ghosts12 | `(program)` | :0 | 6096.1 | 59.1 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 1402 | 13.6 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 432.5 | 4.2 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 290.6 | 2.8 |
| ghosts12 | `batch` | hub/phaser4.min.js:1 | 287.3 | 2.8 |
| ghosts12 | `t.exports` | hub/phaser4.min.js:1 | 193.9 | 1.9 |
| ghosts12 | `drawBeltSprites` | hub/render.js:746 | 178.8 | 1.7 |
| ghosts12 | `update` | hub/hub.js:1242 | 92.7 | 0.9 |
| ghosts12 | `render` | hub/hub.js:1565 | 82.3 | 0.8 |
| ghosts12 | `e` | hub/phaser4.min.js:1 | 61.3 | 0.6 |
| docked | `(program)` | :0 | 6152.4 | 59.3 |
| docked | `run` | hub/phaser4.min.js:1 | 1487.9 | 14.3 |
| docked | `run` | hub/phaser4.min.js:1 | 426.3 | 4.1 |
| docked | `batch` | hub/phaser4.min.js:1 | 324.8 | 3.1 |
| docked | `run` | hub/phaser4.min.js:1 | 257 | 2.5 |
| docked | `drawBeltSprites` | hub/render.js:746 | 216 | 2.1 |
| docked | `t.exports` | hub/phaser4.min.js:1 | 174.4 | 1.7 |
| docked | `e` | hub/phaser4.min.js:1 | 77.2 | 0.7 |
| docked | `render` | hub/hub.js:1565 | 72.9 | 0.7 |
| docked | `update` | hub/hub.js:1242 | 72.2 | 0.7 |
| autopilot | `(program)` | :0 | 6346.2 | 60.3 |
| autopilot | `run` | hub/phaser4.min.js:1 | 1429.8 | 13.6 |
| autopilot | `run` | hub/phaser4.min.js:1 | 402 | 3.8 |
| autopilot | `batch` | hub/phaser4.min.js:1 | 316.3 | 3 |
| autopilot | `run` | hub/phaser4.min.js:1 | 273.9 | 2.6 |
| autopilot | `t.exports` | hub/phaser4.min.js:1 | 170.7 | 1.6 |
| autopilot | `drawBeltSprites` | hub/render.js:746 | 154.3 | 1.5 |
| autopilot | `render` | hub/hub.js:1565 | 104.7 | 1 |
| autopilot | `(garbage collector)` | :0 | 93.4 | 0.9 |
| autopilot | `update` | hub/hub.js:1242 | 79.8 | 0.8 |

## softwareGL only

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 60 | 601 | 16.8 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 2.7 | 0.39 | 2.15 | 14.12 |
| fast-flight | 59.2 | 593 | 16.8 | 0.4 | 0.4 | 0.2 | 0.1 | 0.1 | 2.2 | 0.42 | 1.59 | 14.82 |
| belt | 59.9 | 601 | 16.8 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 1.3 | 0.37 | 1.08 | 15.22 |
| sun-near | 59.9 | 600 | 16.8 | 0.3 | 0.4 | 0.1 | 0.1 | 0.1 | 2 | 0.42 | 1.62 | 14.62 |
| menu | 60 | 601 | 16.8 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 2.5 | 0.43 | 1.92 | 14.31 |
| overlay | 60 | 0 | 16.7 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| ghosts12 | 59.9 | 601 | 16.8 | 0.3 | 0.4 | 0.1 | 0.1 | 0.1 | 2.6 | 0.43 | 2 | 14.23 |
| docked | 59.8 | 600 | 16.8 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 2.4 | 0.41 | 1.91 | 14.4 |
| autopilot | 59.7 | 598 | 16.8 | 0.3 | 0.4 | 0.1 | 0.1 | 0.1 | 2.6 | 0.4 | 2 | 14.35 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 7.75 | 1.61 | 0.001 | 0.003 | 5 | 30 | 4.1 |
| fast-flight | 6.83 | 1.25 | 0.003 | 0.004 | 18 | 43 | 7.7 |
| belt | 6.7 | 0.93 | 0 | 0.003 | 1 | 27 | 3.5 |
| sun-near | 6.26 | 1.28 | 0 | 0.003 | 2 | 28 | -16.1 |
| menu | 7.15 | 1.47 | 0 | 0.003 | 3 | 31 | -12.4 |
| overlay | 2.65 | 0.17 | 0 | 0 | 0 | 0 | -20.4 |
| ghosts12 | 7.36 | 1.53 | 0.001 | 0.003 | 4 | 29 | 4.3 |
| docked | 7.21 | 1.45 | 0 | 0.003 | 1 | 27 | 7.9 |
| autopilot | 6.87 | 1.48 | 0.063 | 0.021 | 449 | 475 | 16.7 |

## cpu4x only

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 38.1 | 382 | 33.4 | 1.3 | 1.4 | 0.7 | 0.3 | 0.8 | 10.6 | 1.41 | 8.68 | 13.69 |
| fast-flight | 53.3 | 535 | 33.3 | 1 | 1.2 | 0.6 | 0.2 | 0.7 | 5.2 | 1.3 | 3.87 | 13.28 |
| belt | 52.6 | 528 | 33.4 | 0.9 | 1.2 | 0.6 | 0.1 | 0.7 | 5.2 | 1.42 | 3.86 | 13.14 |
| sun-near | 49.1 | 493 | 33.4 | 1.1 | 1.2 | 0.6 | 0.2 | 0.7 | 8.1 | 1.28 | 5.99 | 12.48 |
| menu | 40.4 | 405 | 33.4 | 1.1 | 1.3 | 0.7 | 0.3 | 0.8 | 9.3 | 1.67 | 7.72 | 13.9 |
| overlay | 59.8 | 0 | 16.8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| ghosts12 | 40.2 | 404 | 33.4 | 1.4 | 1.4 | 0.7 | 0.2 | 0.8 | 10.1 | 1.8 | 8.1 | 13.44 |
| docked | 39.9 | 401 | 33.4 | 1.2 | 1.2 | 0.7 | 0.1 | 0.8 | 10.4 | 1.35 | 8.23 | 14.04 |
| autopilot | 42.2 | 424 | 33.4 | 1.3 | 1.7 | 0.7 | 0.3 | 0.8 | 10.1 | 1.46 | 7.82 | 12.79 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 10.09 | 4.06 | 0.001 | 0 | 3 | 3 | -2.3 |
| fast-flight | 9.96 | 2.96 | 0.001 | 0.011 | 2 | 25 | -7.2 |
| belt | 9.97 | 2.96 | 0 | 0.01 | 1 | 21 | -2.4 |
| sun-near | 10.07 | 3.77 | 0.001 | 0.008 | 1 | 18 | 12.9 |
| menu | 10.09 | 3.98 | 0.003 | 0.004 | 5 | 17 | -1.7 |
| overlay | 4.82 | 0.65 | 0 | 0 | 0 | 0 | -5.1 |
| ghosts12 | 10.11 | 4.19 | 0.002 | 0.001 | 3 | 6 | 4.8 |
| docked | 10.1 | 4.03 | 0.001 | 0.005 | 1 | 17 | -2.3 |
| autopilot | 10.07 | 4.1 | 0.135 | 0.048 | 289 | 306 | 12.8 |

## baseline

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 59.1 | 601 | 16.7 | 0.2 | 0.3 | 0.1 | 0.1 | 0.1 | 2.3 | 0.27 | 1.79 | 14.65 |
| fast-flight | 59.1 | 598 | 16.8 | 0.3 | 0.2 | 0.1 | 0.1 | 0.1 | 2.3 | 0.27 | 1.61 | 14.93 |
| belt | 59.6 | 604 | 16.8 | 0.2 | 0.2 | 0.1 | 0.1 | 0.1 | 1.1 | 0.26 | 0.84 | 15.57 |
| sun-near | 59.7 | 604 | 16.8 | 0.2 | 0.3 | 0.1 | 0.1 | 0.1 | 1.5 | 0.23 | 1.25 | 15.18 |
| menu | 59.6 | 604 | 16.7 | 0.2 | 0.2 | 0.1 | 0.1 | 0.1 | 1.9 | 0.29 | 1.67 | 14.71 |
| overlay | 59.4 | 0 | 16.7 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| ghosts12 | 59.7 | 604 | 16.7 | 0.2 | 0.2 | 0.1 | 0.1 | 0.1 | 2.1 | 0.3 | 1.75 | 14.61 |
| docked | 59.5 | 603 | 16.7 | 0.2 | 0.2 | 0.1 | 0.1 | 0.1 | 2.3 | 0.3 | 1.99 | 14.4 |
| autopilot | 59.3 | 603 | 16.8 | 0.2 | 0.2 | 0.1 | 0.1 | 0.1 | 2.1 | 0.27 | 1.73 | 14.69 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 6.33 | 1.3 | 0 | 0.003 | 3 | 28 | 8 |
| fast-flight | 5.46 | 1.17 | 0.001 | 0.003 | 10 | 35 | 11.2 |
| belt | 4.78 | 0.7 | 0 | 0.002 | 2 | 28 | -0.2 |
| sun-near | 4.54 | 0.94 | 0 | 0.002 | 2 | 28 | -12.3 |
| menu | 5.85 | 1.23 | 0.001 | 0.002 | 5 | 34 | 2 |
| overlay | 2.2 | 0.13 | 0 | 0 | 0 | 0 | -32.6 |
| ghosts12 | 5.99 | 1.29 | 0 | 0.002 | 4 | 29 | 5.4 |
| docked | 6.3 | 1.43 | 0 | 0.002 | 1 | 26 | -0.8 |
| autopilot | 5.54 | 1.25 | 0.046 | 0.014 | 460 | 483 | 0.3 |

### CPU profile — category rollup (share of profiled time)

| scene | categories (ms · %) |
|---|---|
| idle-spawn | native 4978.4ms · 49.2%<br>phaser 1045.4ms · 10.3%<br>hub draw (render.ts) 61.6ms · 0.6%<br>GC 58ms · 0.6%<br>browser 51.9ms · 0.5%<br>hub scene (hub.ts) 44.4ms · 0.4%<br>hub sim (system.ts) 34.1ms · 0.3%<br>hub glue 1.7ms · 0% |
| fast-flight | native 4214.8ms · 41.9%<br>phaser 947.6ms · 9.4%<br>browser 64.9ms · 0.6%<br>hub scene (hub.ts) 55.3ms · 0.6%<br>hub draw (render.ts) 52.8ms · 0.5%<br>GC 39.4ms · 0.4%<br>hub sim (system.ts) 29.4ms · 0.3%<br>hub glue 0.6ms · 0% |
| belt | native 4022.1ms · 40%<br>phaser 516.9ms · 5.1%<br>hub draw (render.ts) 54.8ms · 0.5%<br>browser 45.3ms · 0.4%<br>hub scene (hub.ts) 43.5ms · 0.4%<br>hub sim (system.ts) 22.2ms · 0.2%<br>GC 11.2ms · 0.1%<br>hub glue 1.7ms · 0% |
| sun-near | native 3569.2ms · 35.4%<br>phaser 765.4ms · 7.6%<br>hub draw (render.ts) 53.1ms · 0.5%<br>browser 39ms · 0.4%<br>hub scene (hub.ts) 35.6ms · 0.4%<br>hub sim (system.ts) 18.5ms · 0.2%<br>GC 15.1ms · 0.2%<br>hub glue 0.6ms · 0% |
| menu | native 4599.2ms · 45.6%<br>phaser 972.8ms · 9.7%<br>hub draw (render.ts) 77.2ms · 0.8%<br>browser 61.5ms · 0.6%<br>hub scene (hub.ts) 51.1ms · 0.5%<br>hub sim (system.ts) 28.5ms · 0.3%<br>GC 19.1ms · 0.2%<br>hub glue 1.7ms · 0% |
| overlay | native 2025.5ms · 20%<br>phaser 96.8ms · 1%<br>browser 30ms · 0.3%<br>GC 29.8ms · 0.3%<br>other 0.6ms · 0% |
| ghosts12 | native 4649ms · 46.2%<br>phaser 1039.2ms · 10.3%<br>hub draw (render.ts) 69.4ms · 0.7%<br>GC 54.4ms · 0.5%<br>browser 49.7ms · 0.5%<br>hub scene (hub.ts) 46.7ms · 0.5%<br>hub sim (system.ts) 38.9ms · 0.4% |
| docked | native 4802.9ms · 47.6%<br>phaser 1178.2ms · 11.7%<br>hub draw (render.ts) 74.1ms · 0.7%<br>browser 66.6ms · 0.7%<br>hub scene (hub.ts) 52.2ms · 0.5%<br>GC 48.2ms · 0.5%<br>hub sim (system.ts) 33ms · 0.3%<br>hub glue 4.5ms · 0% |
| autopilot | native 4225ms · 41.8%<br>phaser 1027ms · 10.2%<br>hub scene (hub.ts) 63.5ms · 0.6%<br>hub draw (render.ts) 57.8ms · 0.6%<br>browser 54.6ms · 0.5%<br>GC 28.4ms · 0.3%<br>hub sim (system.ts) 25.9ms · 0.3%<br>hub glue 2.8ms · 0% |

### CPU profile — hot functions (self time, top 10 per scene)

| scene | function | where | ms | % |
|---|---|---|---|---|
| idle-spawn | `(program)` | :0 | 4978.4 | 49.2 |
| idle-spawn | `t.exports` | hub/phaser4.min.js:1 | 565.1 | 5.6 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 129.9 | 1.3 |
| idle-spawn | `batch` | hub/phaser4.min.js:1 | 94.1 | 0.9 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 61.2 | 0.6 |
| idle-spawn | `(garbage collector)` | :0 | 58 | 0.6 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 25.6 | 0.3 |
| idle-spawn | `drawBeltSprites` | hub/render.js:746 | 24.5 | 0.2 |
| idle-spawn | `update` | hub/hub.js:1242 | 15.5 | 0.2 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 14.9 | 0.1 |
| fast-flight | `(program)` | :0 | 4214.8 | 41.9 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 473.6 | 4.7 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 107 | 1.1 |
| fast-flight | `batch` | hub/phaser4.min.js:1 | 96.4 | 1 |
| fast-flight | `t.exports` | hub/phaser4.min.js:1 | 51 | 0.5 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 46.1 | 0.5 |
| fast-flight | `(garbage collector)` | :0 | 39.4 | 0.4 |
| fast-flight | `drawBeltSprites` | hub/render.js:746 | 25.3 | 0.3 |
| fast-flight | `render` | hub/hub.js:1565 | 18.5 | 0.2 |
| fast-flight | `update` | hub/hub.js:1242 | 16.4 | 0.2 |
| belt | `(program)` | :0 | 4022.1 | 40 |
| belt | `run` | hub/phaser4.min.js:1 | 178.7 | 1.8 |
| belt | `run` | hub/phaser4.min.js:1 | 64.7 | 0.6 |
| belt | `batch` | hub/phaser4.min.js:1 | 53.3 | 0.5 |
| belt | `run` | hub/phaser4.min.js:1 | 39 | 0.4 |
| belt | `drawBeltSprites` | hub/render.js:746 | 34.6 | 0.3 |
| belt | `t.exports` | hub/phaser4.min.js:1 | 25.7 | 0.3 |
| belt | `render` | hub/hub.js:1565 | 16.6 | 0.2 |
| belt | `e` | hub/phaser4.min.js:1 | 14.1 | 0.1 |
| belt | `update` | hub/hub.js:1242 | 11.3 | 0.1 |
| sun-near | `(program)` | :0 | 3569.2 | 35.4 |
| sun-near | `run` | hub/phaser4.min.js:1 | 295.3 | 2.9 |
| sun-near | `run` | hub/phaser4.min.js:1 | 130.8 | 1.3 |
| sun-near | `batch` | hub/phaser4.min.js:1 | 88.9 | 0.9 |
| sun-near | `run` | hub/phaser4.min.js:1 | 75.6 | 0.8 |
| sun-near | `t.exports` | hub/phaser4.min.js:1 | 39 | 0.4 |
| sun-near | `drawBeltSprites` | hub/render.js:746 | 24.6 | 0.2 |
| sun-near | `bufferSubData` | :0 | 18.4 | 0.2 |
| sun-near | `(garbage collector)` | :0 | 15.1 | 0.2 |
| sun-near | `e` | hub/phaser4.min.js:1 | 14 | 0.1 |
| menu | `(program)` | :0 | 4599.2 | 45.6 |
| menu | `run` | hub/phaser4.min.js:1 | 491 | 4.9 |
| menu | `run` | hub/phaser4.min.js:1 | 121.5 | 1.2 |
| menu | `batch` | hub/phaser4.min.js:1 | 93.2 | 0.9 |
| menu | `run` | hub/phaser4.min.js:1 | 67.1 | 0.7 |
| menu | `drawBeltSprites` | hub/render.js:746 | 54.9 | 0.5 |
| menu | `t.exports` | hub/phaser4.min.js:1 | 50.7 | 0.5 |
| menu | `renderWebGLStep` | hub/phaser4.min.js:1 | 19.6 | 0.2 |
| menu | `(garbage collector)` | :0 | 19.1 | 0.2 |
| menu | `render` | hub/hub.js:1565 | 18.6 | 0.2 |
| overlay | `(program)` | :0 | 2025.5 | 20 |
| overlay | `(garbage collector)` | :0 | 29.8 | 0.3 |
| overlay | `clear` | :0 | 8.4 | 0.1 |
| overlay | `easeValueUpdate` | phix/phaser4.min.js:1 | 7.9 | 0.1 |
| overlay | `loop` | :3 | 6.1 | 0.1 |
| overlay | `requestAnimationFrame` | :0 | 5 | 0 |
| overlay | `bufferSubData` | :0 | 4.5 | 0 |
| overlay | `run` | phix/phaser4.min.js:1 | 4.5 | 0 |
| overlay | `t.exports` | phix/phaser4.min.js:1 | 3.4 | 0 |
| overlay | `batch` | phix/phaser4.min.js:1 | 2.8 | 0 |
| ghosts12 | `(program)` | :0 | 4649 | 46.2 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 474.1 | 4.7 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 124.8 | 1.2 |
| ghosts12 | `batch` | hub/phaser4.min.js:1 | 101.7 | 1 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 80.6 | 0.8 |
| ghosts12 | `t.exports` | hub/phaser4.min.js:1 | 59.3 | 0.6 |
| ghosts12 | `(garbage collector)` | :0 | 54.4 | 0.5 |
| ghosts12 | `e` | hub/phaser4.min.js:1 | 33.5 | 0.3 |
| ghosts12 | `drawBeltSprites` | hub/render.js:746 | 28.4 | 0.3 |
| ghosts12 | `render` | hub/hub.js:1565 | 20.7 | 0.2 |
| docked | `(program)` | :0 | 4802.9 | 47.6 |
| docked | `run` | hub/phaser4.min.js:1 | 613.6 | 6.1 |
| docked | `run` | hub/phaser4.min.js:1 | 136.2 | 1.4 |
| docked | `batch` | hub/phaser4.min.js:1 | 103.2 | 1 |
| docked | `run` | hub/phaser4.min.js:1 | 68.5 | 0.7 |
| docked | `t.exports` | hub/phaser4.min.js:1 | 64.9 | 0.6 |
| docked | `(garbage collector)` | :0 | 48.2 | 0.5 |
| docked | `drawBeltSprites` | hub/render.js:746 | 43.3 | 0.4 |
| docked | `e` | hub/phaser4.min.js:1 | 33.9 | 0.3 |
| docked | `render` | hub/hub.js:1565 | 19 | 0.2 |
| autopilot | `(program)` | :0 | 4225 | 41.8 |
| autopilot | `run` | hub/phaser4.min.js:1 | 530.8 | 5.2 |
| autopilot | `run` | hub/phaser4.min.js:1 | 126.6 | 1.3 |
| autopilot | `batch` | hub/phaser4.min.js:1 | 88.5 | 0.9 |
| autopilot | `run` | hub/phaser4.min.js:1 | 62.4 | 0.6 |
| autopilot | `t.exports` | hub/phaser4.min.js:1 | 52.3 | 0.5 |
| autopilot | `(garbage collector)` | :0 | 28.4 | 0.3 |
| autopilot | `render` | hub/hub.js:1565 | 27.7 | 0.3 |
| autopilot | `drawBeltSprites` | hub/render.js:746 | 27 | 0.3 |
| autopilot | `update` | hub/hub.js:1242 | 15.7 | 0.2 |

Open any `results/profiles/*.cpuprofile` in Chrome DevTools → Performance → Load profile for the full flame chart.
