# Hub performance profile — 2026-12-05T01:05:18.618Z

- host: node v24.23.0, linux x64 · viewport 1280x800 · 10s per scene
- scenes: idle-spawn, fast-flight, belt, sun-near, menu, overlay, ghosts12, docked, autopilot
- every scene runs a fixed calibration probe (2e7 sqrt ops) before sampling — compare it across passes to prove the CPU throttle was active
- "unaccounted" = frame mean − JS phase means − render mean: compositing, style/layout outside the hub DOM writes, GC drift
- "phaser frames" is update() call count since perfReset — pair it with fps to spot a parked loop (fps ~0 with rAF still firing = Phaser paused)

## Environment

| pass | browser args | cpu throttle | renderer | calibration ms |
|---|---|---|---|---|
| potato  (softwareGL + cpu4x) | --disable-gpu | 4x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 171.5 |
| softwareGL only | --disable-gpu | 1x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 42 |
| cpu4x only | — | 4x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 170.3 |
| baseline | — | 1x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 42.8 |

## potato  (softwareGL + cpu4x)

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 39.6 | 423 | 33.4 | 1.2 | 1.2 | 0.7 | 0.1 | 0.7 | 9.7 | 1.27 | 8.12 | 12.9 |
| fast-flight | 53.5 | 552 | 33.3 | 0.9 | 1 | 0.7 | 0.3 | 0.7 | 5.2 | 1.25 | 3.99 | 12.73 |
| belt | 49.3 | 511 | 33.4 | 0.9 | 1.3 | 0.6 | 0.2 | 0.7 | 5.6 | 1.43 | 4.04 | 13.91 |
| sun-near | 45.8 | 476 | 33.4 | 1.1 | 1.4 | 0.6 | 0.2 | 0.7 | 8.9 | 1.21 | 6.08 | 12.85 |
| menu | 38.4 | 400 | 33.4 | 1.2 | 1.4 | 0.8 | 0.4 | 0.7 | 9 | 1.66 | 7.74 | 14.26 |
| overlay | 57.3 | 0 | 16.8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| ghosts12 | 33 | 344 | 33.4 | 1.9 | 1.8 | 0.8 | 0.3 | 0.8 | 12.4 | 1.91 | 9.98 | 13.38 |
| docked | 40.1 | 420 | 33.4 | 1 | 1.3 | 0.8 | 0.4 | 0.7 | 9.2 | 1.61 | 7.5 | 13.1 |
| autopilot | 34.1 | 358 | 50 | 1.8 | 1.2 | 0.8 | 0.6 | 0.8 | 10.5 | 1.89 | 7.69 | 16.87 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 10.72 | 4.21 | 0.003 | 0.003 | 6 | 10 | 5.5 |
| fast-flight | 10.35 | 3.12 | 0.002 | 0.01 | 2 | 26 | -3.8 |
| belt | 10.37 | 2.99 | 0 | 0.01 | 1 | 21 | 7.4 |
| sun-near | 10.38 | 3.66 | 0 | 0.004 | 1 | 10 | -16.4 |
| menu | 10.44 | 3.92 | 0.093 | 0.023 | 96 | 108 | -22.6 |
| overlay | 5.51 | 0.7 | 0 | 0 | 0 | 0 | -7.2 |
| ghosts12 | 10.49 | 4.32 | 0.002 | 0.001 | 3 | 3 | -0.3 |
| docked | 10.52 | 4.02 | 0.001 | 0.004 | 1 | 9 | 0 |
| autopilot | 10.6 | 3.59 | 0.141 | 0.044 | 240 | 254 | -6.2 |

### CPU profile — category rollup (share of profiled time)

| scene | categories (ms · %) |
|---|---|
| idle-spawn | native 6392.3ms · 60.5%<br>phaser 3212.5ms · 30.4%<br>hub draw (render.ts) 213.4ms · 2%<br>GC 210.6ms · 2%<br>hub scene (hub.ts) 178ms · 1.7%<br>browser 175.8ms · 1.7%<br>hub sim (system.ts) 151.6ms · 1.4%<br>hub glue 0.6ms · 0% |
| fast-flight | native 7096ms · 69.5%<br>phaser 2244.2ms · 22%<br>hub draw (render.ts) 257.5ms · 2.5%<br>browser 208.9ms · 2%<br>hub scene (hub.ts) 189.3ms · 1.9%<br>hub sim (system.ts) 109.2ms · 1.1%<br>GC 58.8ms · 0.6%<br>hub glue 3.7ms · 0% |
| belt | native 7258.4ms · 70.7%<br>phaser 2110.8ms · 20.6%<br>hub draw (render.ts) 262.5ms · 2.6%<br>browser 190.9ms · 1.9%<br>hub scene (hub.ts) 188.8ms · 1.8%<br>hub sim (system.ts) 112ms · 1.1%<br>GC 70.4ms · 0.7%<br>hub glue 5.1ms · 0% |
| sun-near | native 6620.7ms · 64.4%<br>phaser 2832.1ms · 27.5%<br>hub draw (render.ts) 215ms · 2.1%<br>browser 189.3ms · 1.8%<br>hub scene (hub.ts) 172.9ms · 1.7%<br>hub sim (system.ts) 97.3ms · 0.9%<br>GC 97ms · 0.9%<br>hub glue 5.2ms · 0.1% |
| menu | native 6411.7ms · 62.2%<br>phaser 3056.2ms · 29.7%<br>hub draw (render.ts) 244.8ms · 2.4%<br>hub scene (hub.ts) 205ms · 2%<br>browser 175.9ms · 1.7%<br>hub sim (system.ts) 100.2ms · 1%<br>GC 59.8ms · 0.6%<br>hub glue 11ms · 0.1% |
| overlay | native 4603.1ms · 44.1%<br>phaser 512.5ms · 4.9%<br>browser 142.3ms · 1.4%<br>GC 82.9ms · 0.8%<br>other 1.1ms · 0% |
| ghosts12 | native 6045.8ms · 58.7%<br>phaser 3214.2ms · 31.2%<br>hub draw (render.ts) 244.7ms · 2.4%<br>GC 215.8ms · 2.1%<br>browser 210.3ms · 2%<br>hub scene (hub.ts) 186.8ms · 1.8%<br>hub sim (system.ts) 155.8ms · 1.5%<br>hub glue 3.7ms · 0% |
| docked | native 6367.7ms · 61.6%<br>phaser 3085.1ms · 29.9%<br>hub draw (render.ts) 264.6ms · 2.6%<br>hub scene (hub.ts) 190.8ms · 1.8%<br>browser 187.5ms · 1.8%<br>GC 114.4ms · 1.1%<br>hub sim (system.ts) 96.4ms · 0.9%<br>hub glue 9.7ms · 0.1% |
| autopilot | native 6807ms · 65.7%<br>phaser 2665.7ms · 25.7%<br>hub scene (hub.ts) 250.3ms · 2.4%<br>hub draw (render.ts) 222.3ms · 2.1%<br>browser 174ms · 1.7%<br>hub sim (system.ts) 106.5ms · 1%<br>GC 101ms · 1%<br>hub glue 7.2ms · 0.1% |

### CPU profile — hot functions (self time, top 10 per scene)

| scene | function | where | ms | % |
|---|---|---|---|---|
| idle-spawn | `(program)` | :0 | 6392.3 | 60.5 |
| idle-spawn | `t.exports` | hub/phaser4.min.js:1 | 1614.5 | 15.3 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 417.1 | 3.9 |
| idle-spawn | `batch` | hub/phaser4.min.js:1 | 281.5 | 2.7 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 245.1 | 2.3 |
| idle-spawn | `(garbage collector)` | :0 | 210.6 | 2 |
| idle-spawn | `drawBeltSprites` | hub/render.js:715 | 104.4 | 1 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 91.1 | 0.9 |
| idle-spawn | `buildEphem` | hub/system.js:225 | 74.1 | 0.7 |
| idle-spawn | `render` | hub/hub.js:1482 | 65.3 | 0.6 |
| fast-flight | `(program)` | :0 | 7096 | 69.5 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 714.7 | 7 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 256.8 | 2.5 |
| fast-flight | `batch` | hub/phaser4.min.js:1 | 178.4 | 1.7 |
| fast-flight | `drawBeltSprites` | hub/render.js:715 | 142.8 | 1.4 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 142.6 | 1.4 |
| fast-flight | `t.exports` | hub/phaser4.min.js:1 | 114.3 | 1.1 |
| fast-flight | `render` | hub/hub.js:1482 | 62.8 | 0.6 |
| fast-flight | `set` | hub/phaser4.min.js:1 | 62.3 | 0.6 |
| fast-flight | `update` | hub/hub.js:1159 | 59 | 0.6 |
| belt | `(program)` | :0 | 7258.4 | 70.7 |
| belt | `run` | hub/phaser4.min.js:1 | 668.8 | 6.5 |
| belt | `run` | hub/phaser4.min.js:1 | 263.6 | 2.6 |
| belt | `drawBeltSprites` | hub/render.js:715 | 160.7 | 1.6 |
| belt | `batch` | hub/phaser4.min.js:1 | 148.3 | 1.4 |
| belt | `t.exports` | hub/phaser4.min.js:1 | 134.5 | 1.3 |
| belt | `run` | hub/phaser4.min.js:1 | 126.2 | 1.2 |
| belt | `set` | hub/phaser4.min.js:1 | 92.5 | 0.9 |
| belt | `render` | hub/hub.js:1482 | 73.8 | 0.7 |
| belt | `(garbage collector)` | :0 | 70.4 | 0.7 |
| sun-near | `(program)` | :0 | 6620.7 | 64.4 |
| sun-near | `run` | hub/phaser4.min.js:1 | 1083.7 | 10.5 |
| sun-near | `run` | hub/phaser4.min.js:1 | 466.7 | 4.5 |
| sun-near | `batch` | hub/phaser4.min.js:1 | 334.7 | 3.3 |
| sun-near | `run` | hub/phaser4.min.js:1 | 275.9 | 2.7 |
| sun-near | `t.exports` | hub/phaser4.min.js:1 | 161.5 | 1.6 |
| sun-near | `drawBeltSprites` | hub/render.js:715 | 108.4 | 1.1 |
| sun-near | `(garbage collector)` | :0 | 97 | 0.9 |
| sun-near | `render` | hub/hub.js:1482 | 62.6 | 0.6 |
| sun-near | `bufferSubData` | :0 | 61.1 | 0.6 |
| menu | `(program)` | :0 | 6411.7 | 62.2 |
| menu | `run` | hub/phaser4.min.js:1 | 1373.7 | 13.3 |
| menu | `run` | hub/phaser4.min.js:1 | 367.7 | 3.6 |
| menu | `batch` | hub/phaser4.min.js:1 | 283.4 | 2.8 |
| menu | `run` | hub/phaser4.min.js:1 | 218 | 2.1 |
| menu | `t.exports` | hub/phaser4.min.js:1 | 193.4 | 1.9 |
| menu | `drawBeltSprites` | hub/render.js:715 | 129.4 | 1.3 |
| menu | `e` | hub/phaser4.min.js:1 | 90.8 | 0.9 |
| menu | `update` | hub/hub.js:1159 | 63.9 | 0.6 |
| menu | `(garbage collector)` | :0 | 59.8 | 0.6 |
| overlay | `(program)` | :0 | 4603.1 | 44.1 |
| overlay | `(garbage collector)` | :0 | 82.9 | 0.8 |
| overlay | `clear` | :0 | 27.5 | 0.3 |
| overlay | `bufferSubData` | :0 | 24.3 | 0.2 |
| overlay | `requestAnimationFrame` | :0 | 18.9 | 0.2 |
| overlay | `update` | phix/phaser4.min.js:1 | 17.8 | 0.2 |
| overlay | `run` | phix/phaser4.min.js:1 | 16.9 | 0.2 |
| overlay | `preRender` | phix/phaser4.min.js:1 | 15.7 | 0.2 |
| overlay | `t.exports` | phix/phaser4.min.js:1 | 15.4 | 0.1 |
| overlay | `preUpdate` | phix/phaser4.min.js:1 | 14 | 0.1 |
| ghosts12 | `(program)` | :0 | 6045.8 | 58.7 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 1510.9 | 14.7 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 424 | 4.1 |
| ghosts12 | `batch` | hub/phaser4.min.js:1 | 316.1 | 3.1 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 229.2 | 2.2 |
| ghosts12 | `(garbage collector)` | :0 | 215.8 | 2.1 |
| ghosts12 | `t.exports` | hub/phaser4.min.js:1 | 180.1 | 1.7 |
| ghosts12 | `drawBeltSprites` | hub/render.js:715 | 104.8 | 1 |
| ghosts12 | `update` | hub/hub.js:1159 | 72.3 | 0.7 |
| ghosts12 | `render` | hub/hub.js:1482 | 64.8 | 0.6 |
| docked | `(program)` | :0 | 6367.7 | 61.6 |
| docked | `run` | hub/phaser4.min.js:1 | 1288.9 | 12.5 |
| docked | `run` | hub/phaser4.min.js:1 | 400.5 | 3.9 |
| docked | `batch` | hub/phaser4.min.js:1 | 289.9 | 2.8 |
| docked | `run` | hub/phaser4.min.js:1 | 240 | 2.3 |
| docked | `t.exports` | hub/phaser4.min.js:1 | 199.9 | 1.9 |
| docked | `drawBeltSprites` | hub/render.js:715 | 145.9 | 1.4 |
| docked | `(garbage collector)` | :0 | 114.4 | 1.1 |
| docked | `update` | hub/hub.js:1159 | 72.3 | 0.7 |
| docked | `set` | hub/phaser4.min.js:1 | 69.3 | 0.7 |
| autopilot | `(program)` | :0 | 6807 | 65.7 |
| autopilot | `run` | hub/phaser4.min.js:1 | 1109.5 | 10.7 |
| autopilot | `run` | hub/phaser4.min.js:1 | 359 | 3.5 |
| autopilot | `batch` | hub/phaser4.min.js:1 | 256.4 | 2.5 |
| autopilot | `run` | hub/phaser4.min.js:1 | 204 | 2 |
| autopilot | `t.exports` | hub/phaser4.min.js:1 | 181.5 | 1.8 |
| autopilot | `render` | hub/hub.js:1482 | 107.5 | 1 |
| autopilot | `(garbage collector)` | :0 | 101 | 1 |
| autopilot | `drawBeltSprites` | hub/render.js:715 | 100.4 | 1 |
| autopilot | `update` | hub/hub.js:1159 | 66.5 | 0.6 |

## softwareGL only

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 59.9 | 601 | 16.7 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 2.4 | 0.35 | 1.95 | 14.36 |
| fast-flight | 59.2 | 594 | 16.8 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 1.6 | 0.4 | 1.29 | 15.08 |
| belt | 59.9 | 601 | 16.7 | 0.2 | 0.3 | 0.1 | 0.1 | 0.1 | 1.3 | 0.33 | 1.02 | 15.31 |
| sun-near | 60 | 602 | 16.8 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 1.9 | 0.41 | 1.51 | 14.74 |
| menu | 60 | 601 | 16.7 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 2.3 | 0.36 | 1.8 | 14.51 |
| overlay | 60 | 0 | 16.7 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| ghosts12 | 59.9 | 601 | 16.7 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 2.3 | 0.38 | 1.89 | 14.39 |
| docked | 59.9 | 601 | 16.8 | 0.2 | 0.3 | 0.1 | 0.1 | 0.1 | 2.2 | 0.33 | 1.79 | 14.57 |
| autopilot | 52.6 | 527 | 33.3 | 0.2 | 0.3 | 0.1 | 0.1 | 0.2 | 2.2 | 0.4 | 1.67 | 16.93 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 6.93 | 1.46 | 0.001 | 0.003 | 6 | 32 | -2.1 |
| fast-flight | 5.89 | 1.05 | 0 | 0.002 | 2 | 27 | 7.3 |
| belt | 6.1 | 0.86 | 0 | 0.003 | 2 | 28 | -3.9 |
| sun-near | 5.8 | 1.21 | 0 | 0.003 | 2 | 28 | -11.4 |
| menu | 6.52 | 1.34 | 0.023 | 0.006 | 95 | 119 | -23.3 |
| overlay | 2.36 | 0.15 | 0 | 0 | 0 | 0 | -22.7 |
| ghosts12 | 6.64 | 1.42 | 0.001 | 0.002 | 6 | 31 | 9.4 |
| docked | 6.5 | 1.33 | 0 | 0.003 | 1 | 27 | 8.1 |
| autopilot | 7.61 | 1.13 | 0.063 | 0.019 | 461 | 467 | 3.7 |

## cpu4x only

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 42.3 | 424 | 33.4 | 1.1 | 1.4 | 0.7 | 0.2 | 0.7 | 10.2 | 1.25 | 8.12 | 12.47 |
| fast-flight | 57.5 | 577 | 16.8 | 0.9 | 1.2 | 0.6 | 0.2 | 0.6 | 4.7 | 1.08 | 3.63 | 12.57 |
| belt | 55.4 | 556 | 33.3 | 0.9 | 1.2 | 0.7 | 0.2 | 0.7 | 4.9 | 1.46 | 3.81 | 12.54 |
| sun-near | 59.7 | 598 | 16.8 | 1 | 1.2 | 0.7 | 0.1 | 0.7 | 5.1 | 1.1 | 3.57 | 12.08 |
| menu | 43.6 | 438 | 33.4 | 1.1 | 1 | 0.7 | 0.1 | 0.7 | 8.6 | 1.39 | 7.22 | 13.32 |
| overlay | 60.1 | 0 | 16.8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| ghosts12 | 45.6 | 457 | 33.4 | 1.1 | 1.1 | 0.7 | 0.3 | 0.7 | 9.2 | 1.61 | 7.31 | 11.3 |
| docked | 40 | 402 | 33.4 | 1.2 | 1.1 | 0.8 | 0.1 | 0.7 | 10.6 | 1.7 | 9.07 | 12.79 |
| autopilot | 37.8 | 380 | 50 | 1.3 | 1.3 | 0.8 | 0.2 | 0.8 | 9.1 | 1.71 | 6.96 | 15.66 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 10.09 | 4.2 | 0.002 | 0 | 4 | 4 | 0.6 |
| fast-flight | 9.79 | 2.9 | 0.001 | 0.01 | 2 | 27 | 3.9 |
| belt | 10.04 | 3.1 | 0 | 0.009 | 1 | 25 | 0.4 |
| sun-near | 9.58 | 2.92 | 0 | 0.007 | 1 | 26 | 18.6 |
| menu | 10.11 | 3.93 | 0.078 | 0.025 | 92 | 107 | -11.2 |
| overlay | 4.16 | 0.51 | 0 | 0 | 0 | 0 | -10.4 |
| ghosts12 | 10.08 | 4.23 | 0.001 | 0 | 2 | 2 | 10.2 |
| docked | 10.09 | 4.49 | 0.001 | 0.005 | 1 | 18 | 5.8 |
| autopilot | 10.15 | 3.43 | 0.117 | 0.037 | 258 | 276 | -11.5 |

## baseline

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 59.3 | 604 | 16.7 | 0.3 | 0.4 | 0.1 | 0.1 | 0.1 | 2.6 | 0.33 | 2.02 | 14.31 |
| fast-flight | 59.1 | 597 | 16.8 | 0.3 | 0.2 | 0.1 | 0.1 | 0.1 | 1.6 | 0.37 | 1.31 | 15.09 |
| belt | 59.4 | 604 | 16.7 | 0.2 | 0.3 | 0.1 | 0.1 | 0.1 | 1.3 | 0.31 | 1 | 15.35 |
| sun-near | 59.5 | 603 | 16.7 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 1.1 | 0.31 | 0.91 | 15.44 |
| menu | 59.7 | 605 | 16.7 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 2.4 | 0.44 | 1.97 | 14.25 |
| overlay | 59.4 | 0 | 16.7 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| ghosts12 | 59.6 | 605 | 16.7 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 2.6 | 0.45 | 2.11 | 14.1 |
| docked | 59.5 | 603 | 16.7 | 0.3 | 0.3 | 0.1 | 0.1 | 0.1 | 2.7 | 0.35 | 2.28 | 14.06 |
| autopilot | 52.5 | 535 | 33.3 | 0.4 | 0.4 | 0.1 | 0.1 | 0.1 | 2.5 | 0.43 | 1.8 | 16.56 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 7.18 | 1.49 | 0 | 0.003 | 3 | 28 | 0 |
| fast-flight | 6.08 | 1.06 | 0 | 0.003 | 2 | 28 | -9.3 |
| belt | 5.83 | 0.85 | 0 | 0.003 | 2 | 27 | 3 |
| sun-near | 5.22 | 0.79 | 0 | 0.003 | 2 | 28 | -5.4 |
| menu | 7.39 | 1.51 | 0.028 | 0.009 | 95 | 119 | -22.2 |
| overlay | 2.75 | 0.17 | 0 | 0 | 0 | 0 | -26.3 |
| ghosts12 | 7.61 | 1.62 | 0.001 | 0.003 | 4 | 30 | 11.8 |
| docked | 7.25 | 1.65 | 0 | 0.003 | 1 | 27 | -10.4 |
| autopilot | 8.13 | 1.25 | 0.054 | 0.017 | 395 | 418 | 4.3 |

### CPU profile — category rollup (share of profiled time)

| scene | categories (ms · %) |
|---|---|
| idle-spawn | native 5609.3ms · 55.4%<br>phaser 1168.8ms · 11.5%<br>hub draw (render.ts) 86.8ms · 0.9%<br>GC 76ms · 0.7%<br>hub scene (hub.ts) 63.1ms · 0.6%<br>browser 55.1ms · 0.5%<br>hub sim (system.ts) 40.6ms · 0.4%<br>hub glue 1.1ms · 0% |
| fast-flight | native 4914.8ms · 48.9%<br>phaser 765ms · 7.6%<br>hub draw (render.ts) 94.7ms · 0.9%<br>browser 73.6ms · 0.7%<br>hub scene (hub.ts) 62.5ms · 0.6%<br>GC 43.7ms · 0.4%<br>hub sim (system.ts) 30.8ms · 0.3%<br>hub glue 1.1ms · 0% |
| belt | native 4866.1ms · 48.2%<br>phaser 596.5ms · 5.9%<br>hub draw (render.ts) 83.2ms · 0.8%<br>browser 66.7ms · 0.7%<br>hub scene (hub.ts) 48ms · 0.5%<br>hub sim (system.ts) 31.9ms · 0.3%<br>GC 12.4ms · 0.1%<br>hub glue 2.3ms · 0% |
| sun-near | native 4363.9ms · 43.2%<br>phaser 548.5ms · 5.4%<br>hub draw (render.ts) 89.3ms · 0.9%<br>hub scene (hub.ts) 54.9ms · 0.5%<br>browser 44.7ms · 0.4%<br>hub sim (system.ts) 26.5ms · 0.3%<br>GC 14.1ms · 0.1%<br>hub glue 1.7ms · 0% |
| menu | native 5796.6ms · 57.5%<br>phaser 1171.2ms · 11.6%<br>hub draw (render.ts) 132.8ms · 1.3%<br>browser 72.2ms · 0.7%<br>hub scene (hub.ts) 62.6ms · 0.6%<br>hub sim (system.ts) 34.5ms · 0.3%<br>GC 24.7ms · 0.2%<br>hub glue 2.8ms · 0% |
| overlay | native 2521.3ms · 24.9%<br>phaser 121ms · 1.2%<br>browser 37.4ms · 0.4%<br>GC 28.8ms · 0.3%<br>other 0.6ms · 0% |
| ghosts12 | native 5881.2ms · 58.3%<br>phaser 1230.9ms · 12.2%<br>hub draw (render.ts) 107.5ms · 1.1%<br>GC 83.9ms · 0.8%<br>hub scene (hub.ts) 80.3ms · 0.8%<br>browser 73.5ms · 0.7%<br>hub sim (system.ts) 62.8ms · 0.6%<br>hub glue 0.6ms · 0% |
| docked | native 5499.5ms · 54.5%<br>phaser 1358.1ms · 13.5%<br>hub draw (render.ts) 93.3ms · 0.9%<br>browser 75.3ms · 0.7%<br>hub scene (hub.ts) 63.6ms · 0.6%<br>GC 56.3ms · 0.6%<br>hub sim (system.ts) 30.4ms · 0.3%<br>hub glue 1.7ms · 0% |
| autopilot | native 6735.2ms · 66.5%<br>phaser 947.9ms · 9.4%<br>hub scene (hub.ts) 97.2ms · 1%<br>hub draw (render.ts) 74.5ms · 0.7%<br>browser 58.9ms · 0.6%<br>hub sim (system.ts) 34.8ms · 0.3%<br>GC 29.4ms · 0.3% |

### CPU profile — hot functions (self time, top 10 per scene)

| scene | function | where | ms | % |
|---|---|---|---|---|
| idle-spawn | `(program)` | :0 | 5609.3 | 55.4 |
| idle-spawn | `t.exports` | hub/phaser4.min.js:1 | 593.7 | 5.9 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 159.8 | 1.6 |
| idle-spawn | `batch` | hub/phaser4.min.js:1 | 95.9 | 0.9 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 90.3 | 0.9 |
| idle-spawn | `(garbage collector)` | :0 | 76 | 0.7 |
| idle-spawn | `drawBeltSprites` | hub/render.js:715 | 44.2 | 0.4 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 31 | 0.3 |
| idle-spawn | `render` | hub/hub.js:1482 | 23.9 | 0.2 |
| idle-spawn | `buildEphem` | hub/system.js:225 | 19.2 | 0.2 |
| fast-flight | `(program)` | :0 | 4914.8 | 48.9 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 357.3 | 3.6 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 88.2 | 0.9 |
| fast-flight | `batch` | hub/phaser4.min.js:1 | 59.2 | 0.6 |
| fast-flight | `t.exports` | hub/phaser4.min.js:1 | 47.4 | 0.5 |
| fast-flight | `(garbage collector)` | :0 | 43.7 | 0.4 |
| fast-flight | `drawBeltSprites` | hub/render.js:715 | 40 | 0.4 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 39.1 | 0.4 |
| fast-flight | `render` | hub/hub.js:1482 | 21.1 | 0.2 |
| fast-flight | `hash` | hub/render.js:9 | 20 | 0.2 |
| belt | `(program)` | :0 | 4866.1 | 48.2 |
| belt | `run` | hub/phaser4.min.js:1 | 188.8 | 1.9 |
| belt | `run` | hub/phaser4.min.js:1 | 79.1 | 0.8 |
| belt | `drawBeltSprites` | hub/render.js:715 | 49.7 | 0.5 |
| belt | `batch` | hub/phaser4.min.js:1 | 49.6 | 0.5 |
| belt | `run` | hub/phaser4.min.js:1 | 46.5 | 0.5 |
| belt | `t.exports` | hub/phaser4.min.js:1 | 39.4 | 0.4 |
| belt | `set` | hub/phaser4.min.js:1 | 20.9 | 0.2 |
| belt | `render` | hub/hub.js:1482 | 17.8 | 0.2 |
| belt | `update` | hub/hub.js:1159 | 16.4 | 0.2 |
| sun-near | `(program)` | :0 | 4363.9 | 43.2 |
| sun-near | `run` | hub/phaser4.min.js:1 | 204.9 | 2 |
| sun-near | `run` | hub/phaser4.min.js:1 | 72.6 | 0.7 |
| sun-near | `drawBeltSprites` | hub/render.js:715 | 54.9 | 0.5 |
| sun-near | `batch` | hub/phaser4.min.js:1 | 49 | 0.5 |
| sun-near | `run` | hub/phaser4.min.js:1 | 42.1 | 0.4 |
| sun-near | `t.exports` | hub/phaser4.min.js:1 | 39 | 0.4 |
| sun-near | `update` | hub/hub.js:1159 | 17.6 | 0.2 |
| sun-near | `render` | hub/hub.js:1482 | 14.7 | 0.1 |
| sun-near | `(garbage collector)` | :0 | 14.1 | 0.1 |
| menu | `(program)` | :0 | 5796.6 | 57.5 |
| menu | `run` | hub/phaser4.min.js:1 | 517.9 | 5.1 |
| menu | `run` | hub/phaser4.min.js:1 | 162.4 | 1.6 |
| menu | `batch` | hub/phaser4.min.js:1 | 107.1 | 1.1 |
| menu | `run` | hub/phaser4.min.js:1 | 106.3 | 1.1 |
| menu | `drawBeltSprites` | hub/render.js:715 | 89.5 | 0.9 |
| menu | `t.exports` | hub/phaser4.min.js:1 | 60 | 0.6 |
| menu | `(garbage collector)` | :0 | 24.7 | 0.2 |
| menu | `render` | hub/phaser4.min.js:1 | 23 | 0.2 |
| menu | `e` | hub/phaser4.min.js:1 | 23 | 0.2 |
| overlay | `(program)` | :0 | 2521.3 | 24.9 |
| overlay | `(garbage collector)` | :0 | 28.8 | 0.3 |
| overlay | `clear` | :0 | 10.7 | 0.1 |
| overlay | `loop` | :3 | 6.7 | 0.1 |
| overlay | `easeValueUpdate` | phix/phaser4.min.js:1 | 5.6 | 0.1 |
| overlay | `batch` | phix/phaser4.min.js:1 | 4.6 | 0 |
| overlay | `requestAnimationFrame` | :0 | 4.5 | 0 |
| overlay | `run` | phix/phaser4.min.js:1 | 3.9 | 0 |
| overlay | `bufferSubData` | :0 | 3.4 | 0 |
| overlay | `bindVertexArrayOES` | :0 | 3.3 | 0 |
| ghosts12 | `(program)` | :0 | 5881.2 | 58.3 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 523.8 | 5.2 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 180.5 | 1.8 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 109.2 | 1.1 |
| ghosts12 | `batch` | hub/phaser4.min.js:1 | 107.2 | 1.1 |
| ghosts12 | `(garbage collector)` | :0 | 83.9 | 0.8 |
| ghosts12 | `t.exports` | hub/phaser4.min.js:1 | 81 | 0.8 |
| ghosts12 | `drawBeltSprites` | hub/render.js:715 | 44.5 | 0.4 |
| ghosts12 | `e` | hub/phaser4.min.js:1 | 36.7 | 0.4 |
| ghosts12 | `update` | hub/hub.js:1159 | 31.2 | 0.3 |
| docked | `(program)` | :0 | 5499.5 | 54.5 |
| docked | `run` | hub/phaser4.min.js:1 | 668.4 | 6.6 |
| docked | `run` | hub/phaser4.min.js:1 | 162.7 | 1.6 |
| docked | `batch` | hub/phaser4.min.js:1 | 120 | 1.2 |
| docked | `run` | hub/phaser4.min.js:1 | 93.6 | 0.9 |
| docked | `t.exports` | hub/phaser4.min.js:1 | 84.4 | 0.8 |
| docked | `drawBeltSprites` | hub/render.js:715 | 60 | 0.6 |
| docked | `(garbage collector)` | :0 | 56.3 | 0.6 |
| docked | `e` | hub/phaser4.min.js:1 | 34.1 | 0.3 |
| docked | `render` | hub/hub.js:1482 | 23 | 0.2 |
| autopilot | `(program)` | :0 | 6735.2 | 66.5 |
| autopilot | `run` | hub/phaser4.min.js:1 | 412.6 | 4.1 |
| autopilot | `run` | hub/phaser4.min.js:1 | 127.9 | 1.3 |
| autopilot | `batch` | hub/phaser4.min.js:1 | 105.1 | 1 |
| autopilot | `run` | hub/phaser4.min.js:1 | 80.8 | 0.8 |
| autopilot | `t.exports` | hub/phaser4.min.js:1 | 57.5 | 0.6 |
| autopilot | `drawBeltSprites` | hub/render.js:715 | 39.1 | 0.4 |
| autopilot | `update` | hub/hub.js:1159 | 29.8 | 0.3 |
| autopilot | `(garbage collector)` | :0 | 29.4 | 0.3 |
| autopilot | `render` | hub/hub.js:1482 | 28.8 | 0.3 |

Open any `results/profiles/*.cpuprofile` in Chrome DevTools → Performance → Load profile for the full flame chart.
