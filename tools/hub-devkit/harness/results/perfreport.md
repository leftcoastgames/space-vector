# Hub performance profile — 2026-12-04T23:31:15.241Z

- host: node v24.23.0, linux x64 · viewport 1280x800 · 10s per scene
- scenes: idle-spawn, fast-flight, belt, sun-near, menu, overlay, ghosts12, docked, autopilot
- every scene runs a fixed calibration probe (2e7 sqrt ops) before sampling — compare it across passes to prove the CPU throttle was active
- "unaccounted" = frame mean − JS phase means − render mean: compositing, style/layout outside the hub DOM writes, GC drift
- "phaser frames" is update() call count since perfReset — pair it with fps to spot a parked loop (fps ~0 with rAF still firing = Phaser paused)

## Environment

| pass | browser args | cpu throttle | renderer | calibration ms |
|---|---|---|---|---|
| potato  (softwareGL + cpu4x) | --disable-gpu | 4x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 171.1 |
| softwareGL only | --disable-gpu | 1x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 42.7 |
| cpu4x only | — | 4x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 169.7 |
| baseline | — | 1x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 43.1 |

## potato  (softwareGL + cpu4x)

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 22.6 | 241 | 50.1 | 2.9 | 4 | 1.1 | 2.3 | 0.8 | 24.1 | 5.08 | 22.7 | 3.87 |
| fast-flight | 25.6 | 268 | 50.1 | 18.9 | 19.4 | 0.8 | 2.2 | 0.8 | 21 | 7.76 | 19.97 | 3.12 |
| belt | 24.6 | 257 | 66.7 | 18.8 | 19.8 | 0.9 | 2.1 | 0.8 | 21.5 | 8.07 | 19.98 | 3.9 |
| sun-near | 24.7 | 258 | 66.6 | 19.2 | 19.6 | 1.1 | 2 | 0.8 | 21.9 | 8.15 | 20.71 | 2.55 |
| menu | 23.2 | 239 | 50.1 | 3.6 | 3.4 | 1 | 1.9 | 0.8 | 24.1 | 5.36 | 22.86 | 4.86 |
| overlay | 20.8 | 220 | 50.1 | 2.7 | 2.8 | 1 | 2 | 0.9 | 24.3 | 4.7 | 22.77 | -10.8 |
| ghosts12 | 23 | 243 | 50.1 | 3.5 | 3.6 | 1.1 | 2 | 0.9 | 24.7 | 5.43 | 23.37 | 3.02 |
| docked | 23.7 | 247 | 50.1 | 3.2 | 3.4 | 1 | 1.9 | 0.9 | 24.2 | 5 | 22.76 | 4.53 |
| autopilot | 19.5 | 204 | 83.4 | 16 | 19.4 | 7.3 | 2.2 | 0.9 | 48.9 | 8.77 | 28.25 | 1.59 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 10.78 | 6.5 | 0.099 | 0.021 | 244 | 244 | 0.3 |
| fast-flight | 10.57 | 7.21 | 0.085 | 0.021 | 271 | 271 | -0.5 |
| belt | 10.54 | 6.98 | 0.111 | 0.032 | 260 | 260 | -25.7 |
| sun-near | 10.53 | 7.24 | 0.076 | 0.019 | 261 | 261 | -4.3 |
| menu | 10.44 | 6.55 | 0.203 | 0.039 | 242 | 242 | 12.2 |
| overlay | 10.67 | 6.1 | 0.077 | 0.021 | 223 | 223 | -15 |
| ghosts12 | 10.68 | 6.81 | 0.097 | 0.025 | 246 | 246 | -27 |
| docked | 10.53 | 6.66 | 0.097 | 0.027 | 250 | 250 | -19.1 |
| autopilot | 10.57 | 7.39 | 0.077 | 0.02 | 207 | 209 | 0.5 |

### CPU profile — category rollup (share of profiled time)

| scene | categories (ms · %) |
|---|---|
| idle-spawn | phaser 5322.6ms · 50.6%<br>native 4168.9ms · 39.7%<br>hub draw (render.ts) 400ms · 3.8%<br>hub sim (system.ts) 210.2ms · 2%<br>GC 151ms · 1.4%<br>browser 125.2ms · 1.2%<br>hub scene (hub.ts) 116.3ms · 1.1%<br>hub glue 2ms · 0% |
| fast-flight | phaser 5276ms · 51.1%<br>native 3269.5ms · 31.7%<br>hub sim (system.ts) 957.6ms · 9.3%<br>hub draw (render.ts) 440.1ms · 4.3%<br>hub scene (hub.ts) 153.3ms · 1.5%<br>browser 119.2ms · 1.2%<br>GC 93.3ms · 0.9%<br>hub glue 1.5ms · 0% |
| belt | phaser 5021.9ms · 48.8%<br>native 3457.5ms · 33.6%<br>hub sim (system.ts) 936.9ms · 9.1%<br>hub draw (render.ts) 459.9ms · 4.5%<br>hub scene (hub.ts) 154.5ms · 1.5%<br>browser 134.5ms · 1.3%<br>GC 106.5ms · 1%<br>hub glue 2ms · 0% |
| sun-near | phaser 5240ms · 50.9%<br>native 3196.8ms · 31.1%<br>hub sim (system.ts) 955.1ms · 9.3%<br>hub draw (render.ts) 439.6ms · 4.3%<br>hub scene (hub.ts) 202.3ms · 2%<br>browser 127.7ms · 1.2%<br>GC 107.9ms · 1%<br>hub glue 1.5ms · 0% |
| menu | phaser 5342.8ms · 52.5%<br>native 3769.9ms · 37.1%<br>hub draw (render.ts) 401ms · 3.9%<br>hub scene (hub.ts) 233.8ms · 2.3%<br>hub sim (system.ts) 170.6ms · 1.7%<br>browser 135.9ms · 1.3%<br>GC 99.9ms · 1%<br>hub glue 5.6ms · 0.1% |
| overlay | phaser 5065.8ms · 48.8%<br>native 4432ms · 42.7%<br>hub draw (render.ts) 377.7ms · 3.6%<br>browser 148.5ms · 1.4%<br>hub scene (hub.ts) 144.5ms · 1.4%<br>GC 102.8ms · 1%<br>hub sim (system.ts) 91.9ms · 0.9%<br>hub glue 5.4ms · 0.1%<br>other 2.2ms · 0% |
| ghosts12 | phaser 5539.1ms · 53.3%<br>native 3736.6ms · 36%<br>hub draw (render.ts) 444.2ms · 4.3%<br>hub sim (system.ts) 215.9ms · 2.1%<br>hub scene (hub.ts) 209.1ms · 2%<br>browser 120.9ms · 1.2%<br>GC 106.3ms · 1%<br>hub glue 1.9ms · 0% |
| docked | phaser 5465.8ms · 53.3%<br>native 3756.1ms · 36.6%<br>hub draw (render.ts) 426.5ms · 4.2%<br>hub scene (hub.ts) 193ms · 1.9%<br>hub sim (system.ts) 169.4ms · 1.7%<br>browser 127.6ms · 1.2%<br>GC 108.6ms · 1.1%<br>hub glue 4.4ms · 0% |
| autopilot | phaser 5650.7ms · 54.9%<br>native 3077.3ms · 29.9%<br>hub sim (system.ts) 702.8ms · 6.8%<br>hub draw (render.ts) 378.1ms · 3.7%<br>hub scene (hub.ts) 242.7ms · 2.4%<br>browser 118.2ms · 1.1%<br>GC 113.7ms · 1.1%<br>hub glue 3.2ms · 0% |

### CPU profile — hot functions (self time, top 10 per scene)

| scene | function | where | ms | % |
|---|---|---|---|---|
| idle-spawn | `(program)` | :0 | 4168.9 | 39.7 |
| idle-spawn | `t.exports` | hub/phaser4.min.js:1 | 2743.9 | 26.1 |
| idle-spawn | `batch` | hub/phaser4.min.js:1 | 463.4 | 4.4 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 453.7 | 4.3 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 344.3 | 3.3 |
| idle-spawn | `batch` | hub/phaser4.min.js:1 | 233.2 | 2.2 |
| idle-spawn | `s` | hub/phaser4.min.js:1 | 230.4 | 2.2 |
| idle-spawn | `a` | hub/phaser4.min.js:1 | 195.6 | 1.9 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 186.1 | 1.8 |
| idle-spawn | `(garbage collector)` | :0 | 151 | 1.4 |
| fast-flight | `(program)` | :0 | 3269.5 | 31.7 |
| fast-flight | `t.exports` | hub/phaser4.min.js:1 | 2671.9 | 25.9 |
| fast-flight | `batch` | hub/phaser4.min.js:1 | 443.5 | 4.3 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 385.8 | 3.7 |
| fast-flight | `bodyPos` | hub/system.js:218 | 353.7 | 3.4 |
| fast-flight | `batch` | hub/phaser4.min.js:1 | 272.3 | 2.6 |
| fast-flight | `a` | hub/phaser4.min.js:1 | 258.4 | 2.5 |
| fast-flight | `(anonymous)` | hub/phaser4.min.js:1 | 236.7 | 2.3 |
| fast-flight | `soiAt` | hub/system.js:248 | 173.4 | 1.7 |
| fast-flight | `e` | hub/phaser4.min.js:1 | 161.6 | 1.6 |
| belt | `(program)` | :0 | 3457.5 | 33.6 |
| belt | `t.exports` | hub/phaser4.min.js:1 | 2561.9 | 24.9 |
| belt | `gravAt` | hub/system.js:475 | 495.1 | 4.8 |
| belt | `batch` | hub/phaser4.min.js:1 | 413.4 | 4 |
| belt | `run` | hub/phaser4.min.js:1 | 401.7 | 3.9 |
| belt | `s` | hub/phaser4.min.js:1 | 271 | 2.6 |
| belt | `batch` | hub/phaser4.min.js:1 | 260.1 | 2.5 |
| belt | `a` | hub/phaser4.min.js:1 | 227.3 | 2.2 |
| belt | `bodyPos` | hub/system.js:218 | 184 | 1.8 |
| belt | `e` | hub/phaser4.min.js:1 | 179 | 1.7 |
| sun-near | `(program)` | :0 | 3196.8 | 31.1 |
| sun-near | `t.exports` | hub/phaser4.min.js:1 | 2740.5 | 26.6 |
| sun-near | `stepShip` | hub/system.js:441 | 528.7 | 5.1 |
| sun-near | `batch` | hub/phaser4.min.js:1 | 399.1 | 3.9 |
| sun-near | `run` | hub/phaser4.min.js:1 | 359.5 | 3.5 |
| sun-near | `batch` | hub/phaser4.min.js:1 | 279.8 | 2.7 |
| sun-near | `s` | hub/phaser4.min.js:1 | 279.4 | 2.7 |
| sun-near | `a` | hub/phaser4.min.js:1 | 219.3 | 2.1 |
| sun-near | `e` | hub/phaser4.min.js:1 | 203.7 | 2 |
| sun-near | `bodyPos` | hub/system.js:218 | 183.8 | 1.8 |
| menu | `(program)` | :0 | 3769.9 | 37.1 |
| menu | `t.exports` | hub/phaser4.min.js:1 | 2778.3 | 27.3 |
| menu | `batch` | hub/phaser4.min.js:1 | 507.7 | 5 |
| menu | `run` | hub/phaser4.min.js:1 | 414.8 | 4.1 |
| menu | `batch` | hub/phaser4.min.js:1 | 263.1 | 2.6 |
| menu | `s` | hub/phaser4.min.js:1 | 262.4 | 2.6 |
| menu | `a` | hub/phaser4.min.js:1 | 222.3 | 2.2 |
| menu | `e` | hub/phaser4.min.js:1 | 189.3 | 1.9 |
| menu | `run` | hub/phaser4.min.js:1 | 187.5 | 1.8 |
| menu | `edgeY` | hub/render.js:172 | 113.2 | 1.1 |
| overlay | `(program)` | :0 | 4432 | 42.7 |
| overlay | `t.exports` | hub/phaser4.min.js:1 | 2519.6 | 24.3 |
| overlay | `batch` | hub/phaser4.min.js:1 | 433.6 | 4.2 |
| overlay | `run` | hub/phaser4.min.js:1 | 376.8 | 3.6 |
| overlay | `s` | hub/phaser4.min.js:1 | 251.1 | 2.4 |
| overlay | `batch` | hub/phaser4.min.js:1 | 217 | 2.1 |
| overlay | `a` | hub/phaser4.min.js:1 | 186.7 | 1.8 |
| overlay | `run` | hub/phaser4.min.js:1 | 176.9 | 1.7 |
| overlay | `drawGas` | hub/render.js:161 | 175.7 | 1.7 |
| overlay | `e` | hub/phaser4.min.js:1 | 163.5 | 1.6 |
| ghosts12 | `(program)` | :0 | 3736.6 | 36 |
| ghosts12 | `t.exports` | hub/phaser4.min.js:1 | 2919.2 | 28.1 |
| ghosts12 | `batch` | hub/phaser4.min.js:1 | 513.3 | 4.9 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 453.3 | 4.4 |
| ghosts12 | `s` | hub/phaser4.min.js:1 | 259.1 | 2.5 |
| ghosts12 | `batch` | hub/phaser4.min.js:1 | 255.4 | 2.5 |
| ghosts12 | `e` | hub/phaser4.min.js:1 | 253.2 | 2.4 |
| ghosts12 | `a` | hub/phaser4.min.js:1 | 200.4 | 1.9 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 199.4 | 1.9 |
| ghosts12 | `edgeY` | hub/render.js:172 | 124.8 | 1.2 |
| docked | `(program)` | :0 | 3756.1 | 36.6 |
| docked | `t.exports` | hub/phaser4.min.js:1 | 2858.8 | 27.9 |
| docked | `batch` | hub/phaser4.min.js:1 | 471.4 | 4.6 |
| docked | `run` | hub/phaser4.min.js:1 | 421 | 4.1 |
| docked | `s` | hub/phaser4.min.js:1 | 277.4 | 2.7 |
| docked | `batch` | hub/phaser4.min.js:1 | 258.2 | 2.5 |
| docked | `run` | hub/phaser4.min.js:1 | 226.2 | 2.2 |
| docked | `a` | hub/phaser4.min.js:1 | 213 | 2.1 |
| docked | `e` | hub/phaser4.min.js:1 | 189.6 | 1.8 |
| docked | `edgeY` | hub/render.js:172 | 131.7 | 1.3 |
| autopilot | `t.exports` | hub/phaser4.min.js:1 | 3365 | 32.7 |
| autopilot | `(program)` | :0 | 3077.3 | 29.9 |
| autopilot | `batch` | hub/phaser4.min.js:1 | 389.2 | 3.8 |
| autopilot | `run` | hub/phaser4.min.js:1 | 343.5 | 3.3 |
| autopilot | `e` | hub/phaser4.min.js:1 | 256.7 | 2.5 |
| autopilot | `batch` | hub/phaser4.min.js:1 | 236.2 | 2.3 |
| autopilot | `s` | hub/phaser4.min.js:1 | 234.3 | 2.3 |
| autopilot | `bodyPos` | hub/system.js:218 | 224.5 | 2.2 |
| autopilot | `a` | hub/phaser4.min.js:1 | 182.3 | 1.8 |
| autopilot | `run` | hub/phaser4.min.js:1 | 153.4 | 1.5 |

## softwareGL only

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 60 | 601 | 16.8 | 0.7 | 0.8 | 0.2 | 0.4 | 0.2 | 5.9 | 1.11 | 5.59 | 9.96 |
| fast-flight | 59.3 | 595 | 16.8 | 0.8 | 1 | 0.4 | 0.5 | 0.1 | 4.8 | 1.38 | 4.43 | 11.02 |
| belt | 60 | 601 | 16.8 | 4.4 | 4.5 | 0.2 | 0.4 | 0.1 | 4.9 | 1.43 | 4.78 | 10.45 |
| sun-near | 60 | 602 | 16.7 | 4.4 | 4.6 | 0.2 | 0.4 | 0.1 | 5.1 | 1.5 | 4.9 | 10.26 |
| menu | 59.9 | 601 | 16.8 | 0.8 | 0.8 | 0.2 | 0.4 | 0.1 | 5.7 | 1.17 | 5.34 | 10.16 |
| overlay | 58.5 | 587 | 16.8 | 0.6 | 0.7 | 0.2 | 0.4 | 0.2 | 5.6 | 1.13 | 5.33 | 10.19 |
| ghosts12 | 60 | 601 | 16.8 | 0.8 | 0.9 | 0.2 | 0.4 | 0.2 | 6.1 | 1.21 | 5.81 | 9.64 |
| docked | 59.8 | 600 | 16.7 | 0.7 | 0.9 | 0.2 | 0.4 | 0.2 | 6 | 1.12 | 5.6 | 9.97 |
| autopilot | 48.6 | 488 | 33.4 | 1.9 | 4.6 | 1.7 | 0.5 | 0.2 | 11.6 | 2 | 6.84 | 11.61 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 8.87 | 3.88 | 0.059 | 0.016 | 604 | 605 | 12.3 |
| fast-flight | 7.09 | 3.28 | 0.041 | 0.012 | 596 | 597 | 2 |
| belt | 7.45 | 3.57 | 0.055 | 0.015 | 602 | 603 | -7.1 |
| sun-near | 7.54 | 3.69 | 0.043 | 0.012 | 603 | 604 | 7.4 |
| menu | 8.97 | 3.76 | 0.139 | 0.025 | 604 | 605 | 15.4 |
| overlay | 10.08 | 3.74 | 0.049 | 0.013 | 590 | 591 | -9.6 |
| ghosts12 | 9.25 | 4.06 | 0.059 | 0.017 | 603 | 604 | 23.1 |
| docked | 8.99 | 3.88 | 0.058 | 0.016 | 602 | 603 | -20.7 |
| autopilot | 9.56 | 4.19 | 0.042 | 0.013 | 491 | 495 | 4.7 |

## cpu4x only

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 25 | 252 | 50 | 3.1 | 3.4 | 1 | 2 | 0.8 | 23.7 | 4.99 | 22.36 | 3.44 |
| fast-flight | 27.6 | 278 | 50 | 18 | 18.2 | 0.8 | 1.8 | 0.8 | 20.1 | 7.12 | 19.23 | 3.42 |
| belt | 27.3 | 275 | 50 | 17.8 | 18.4 | 0.8 | 1.8 | 0.9 | 20.4 | 7.23 | 19.38 | 3.35 |
| sun-near | 26.5 | 267 | 50.1 | 18 | 18.5 | 1.1 | 1.8 | 0.8 | 20.9 | 7.77 | 19.97 | 2.85 |
| menu | 24.2 | 244 | 50.1 | 3.3 | 3.5 | 1 | 1.9 | 0.8 | 23.5 | 5.16 | 22.31 | 4.77 |
| overlay | 23.1 | 233 | 50.1 | 2.6 | 3 | 1 | 1.8 | 0.8 | 22.7 | 4.39 | 21.55 | -9.28 |
| ghosts12 | 24.8 | 249 | 50.1 | 3.4 | 3.6 | 1 | 1.8 | 0.9 | 23.7 | 5.22 | 22.7 | 3.28 |
| docked | 24.8 | 249 | 50.1 | 3.1 | 3.6 | 1 | 1.8 | 0.8 | 24.8 | 5 | 22.57 | 4.02 |
| autopilot | 18.9 | 191 | 83.4 | 17.9 | 19.5 | 7.3 | 2 | 0.8 | 47.9 | 9.53 | 31.12 | -3.5 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 10.2 | 6.67 | 0.11 | 0.016 | 255 | 255 | 4.6 |
| fast-flight | 10.17 | 7.11 | 0.088 | 0.027 | 281 | 281 | 7.7 |
| belt | 10.16 | 7.09 | 0.122 | 0.029 | 278 | 278 | -5.5 |
| sun-near | 10.17 | 7.2 | 0.087 | 0.015 | 270 | 270 | 12.5 |
| menu | 10.19 | 6.51 | 0.226 | 0.036 | 247 | 247 | 13.1 |
| overlay | 10.2 | 6.1 | 0.079 | 0.017 | 236 | 236 | -3.2 |
| ghosts12 | 10.18 | 6.77 | 0.102 | 0.024 | 252 | 252 | -10.5 |
| docked | 10.16 | 6.66 | 0.094 | 0.029 | 252 | 252 | -1.3 |
| autopilot | 10.2 | 7.62 | 0.073 | 0.017 | 194 | 196 | 7.3 |

## baseline

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| idle-spawn | 58.7 | 597 | 16.8 | 0.7 | 0.8 | 0.2 | 0.4 | 0.2 | 6.2 | 1.14 | 5.76 | 9.93 |
| fast-flight | 59 | 597 | 16.8 | 0.8 | 1 | 0.4 | 0.5 | 0.2 | 4.9 | 1.39 | 4.44 | 10.97 |
| belt | 59.6 | 603 | 16.7 | 4.4 | 4.5 | 0.2 | 0.4 | 0.1 | 4.9 | 1.42 | 4.7 | 10.54 |
| sun-near | 59.6 | 604 | 16.8 | 4.4 | 4.5 | 0.2 | 0.4 | 0.1 | 5.3 | 1.48 | 5 | 10.18 |
| menu | 59.5 | 604 | 16.7 | 0.8 | 0.8 | 0.2 | 0.4 | 0.1 | 5.8 | 1.16 | 5.44 | 10.06 |
| overlay | 54.8 | 556 | 33.3 | 0.6 | 0.7 | 0.2 | 0.5 | 0.2 | 6.1 | 1.17 | 5.61 | 9.87 |
| ghosts12 | 59 | 597 | 16.8 | 0.8 | 0.8 | 0.2 | 0.4 | 0.2 | 6.3 | 1.27 | 5.82 | 9.77 |
| docked | 59.3 | 602 | 16.7 | 0.7 | 0.8 | 0.2 | 0.4 | 0.2 | 6.1 | 1.18 | 5.67 | 9.85 |
| autopilot | 43.6 | 442 | 33.4 | 2.3 | 4.8 | 1.8 | 0.5 | 0.2 | 12.2 | 2.26 | 7.61 | 12.76 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| idle-spawn | 9.43 | 3.98 | 0.062 | 0.017 | 600 | 601 | 10.2 |
| fast-flight | 7.36 | 3.3 | 0.044 | 0.013 | 598 | 599 | -5.3 |
| belt | 7.45 | 3.53 | 0.052 | 0.015 | 604 | 605 | 8.9 |
| sun-near | 7.59 | 3.76 | 0.041 | 0.011 | 606 | 607 | -3.4 |
| menu | 9.27 | 3.84 | 0.142 | 0.026 | 607 | 608 | 15 |
| overlay | 10.2 | 3.73 | 0.047 | 0.013 | 559 | 560 | -23.7 |
| ghosts12 | 9.87 | 4.08 | 0.063 | 0.018 | 600 | 601 | 28.4 |
| docked | 9.98 | 3.98 | 0.065 | 0.019 | 605 | 606 | 29.8 |
| autopilot | 10.02 | 4.25 | 0.047 | 0.015 | 445 | 450 | 43.5 |

### CPU profile — category rollup (share of profiled time)

| scene | categories (ms · %) |
|---|---|
| idle-spawn | native 5359.6ms · 52.9%<br>phaser 3371.7ms · 33.3%<br>hub draw (render.ts) 254.9ms · 2.5%<br>hub scene (hub.ts) 98ms · 1%<br>GC 97.6ms · 1%<br>browser 83.4ms · 0.8%<br>hub sim (system.ts) 53.1ms · 0.5%<br>hub glue 1.1ms · 0% |
| fast-flight | native 3979.3ms · 39.5%<br>phaser 2641.2ms · 26.2%<br>hub draw (render.ts) 273.1ms · 2.7%<br>hub scene (hub.ts) 125.2ms · 1.2%<br>hub sim (system.ts) 118.4ms · 1.2%<br>GC 97.2ms · 1%<br>browser 72.7ms · 0.7%<br>hub glue 1.1ms · 0% |
| belt | native 3835.7ms · 38.1%<br>phaser 2837.8ms · 28.2%<br>hub sim (system.ts) 284.2ms · 2.8%<br>hub draw (render.ts) 229.5ms · 2.3%<br>hub scene (hub.ts) 76.1ms · 0.8%<br>browser 73.3ms · 0.7%<br>GC 73.1ms · 0.7% |
| sun-near | native 3730.3ms · 37%<br>phaser 2994ms · 29.7%<br>hub sim (system.ts) 296.1ms · 2.9%<br>hub draw (render.ts) 249.9ms · 2.5%<br>hub scene (hub.ts) 99.9ms · 1%<br>GC 74.9ms · 0.7%<br>browser 53.4ms · 0.5%<br>hub glue 1.1ms · 0% |
| menu | native 5303.8ms · 52.5%<br>phaser 3264ms · 32.3%<br>hub draw (render.ts) 237.8ms · 2.4%<br>hub scene (hub.ts) 126.2ms · 1.3%<br>GC 86.5ms · 0.9%<br>browser 80.9ms · 0.8%<br>hub sim (system.ts) 68.7ms · 0.7%<br>hub glue 3.9ms · 0% |
| overlay | native 6379.5ms · 63.2%<br>phaser 3124.9ms · 31%<br>hub draw (render.ts) 227.1ms · 2.3%<br>hub scene (hub.ts) 115.3ms · 1.1%<br>browser 106.1ms · 1.1%<br>GC 71.9ms · 0.7%<br>hub sim (system.ts) 55.5ms · 0.6%<br>hub glue 5.7ms · 0.1%<br>other 0.6ms · 0% |
| ghosts12 | native 5706.4ms · 56.7%<br>phaser 3372.3ms · 33.5%<br>hub draw (render.ts) 270.5ms · 2.7%<br>hub sim (system.ts) 109.4ms · 1.1%<br>GC 105.9ms · 1.1%<br>hub scene (hub.ts) 94.2ms · 0.9%<br>browser 85.4ms · 0.8%<br>hub glue 4.6ms · 0% |
| docked | native 5905.3ms · 58.5%<br>phaser 3375.1ms · 33.4%<br>hub draw (render.ts) 225.3ms · 2.2%<br>hub scene (hub.ts) 108.6ms · 1.1%<br>browser 95.2ms · 0.9%<br>GC 79.6ms · 0.8%<br>hub sim (system.ts) 73.3ms · 0.7%<br>hub glue 3.4ms · 0% |
| autopilot | native 5678ms · 56.4%<br>phaser 3286.7ms · 32.7%<br>hub sim (system.ts) 373.5ms · 3.7%<br>hub draw (render.ts) 201ms · 2%<br>GC 140.6ms · 1.4%<br>hub scene (hub.ts) 133.1ms · 1.3%<br>browser 85.6ms · 0.9%<br>hub glue 1.1ms · 0% |

### CPU profile — hot functions (self time, top 10 per scene)

| scene | function | where | ms | % |
|---|---|---|---|---|
| idle-spawn | `(program)` | :0 | 5359.6 | 52.9 |
| idle-spawn | `t.exports` | hub/phaser4.min.js:1 | 1518.7 | 15 |
| idle-spawn | `batch` | hub/phaser4.min.js:1 | 274.4 | 2.7 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 250.4 | 2.5 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 198.6 | 2 |
| idle-spawn | `batch` | hub/phaser4.min.js:1 | 155.3 | 1.5 |
| idle-spawn | `s` | hub/phaser4.min.js:1 | 152.1 | 1.5 |
| idle-spawn | `run` | hub/phaser4.min.js:1 | 123.2 | 1.2 |
| idle-spawn | `renderWebGLStep` | hub/phaser4.min.js:1 | 119.7 | 1.2 |
| idle-spawn | `a` | hub/phaser4.min.js:1 | 117 | 1.2 |
| fast-flight | `(program)` | :0 | 3979.3 | 39.5 |
| fast-flight | `t.exports` | hub/phaser4.min.js:1 | 1309.2 | 13 |
| fast-flight | `batch` | hub/phaser4.min.js:1 | 174 | 1.7 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 158.3 | 1.6 |
| fast-flight | `drawGas` | hub/render.js:161 | 110.7 | 1.1 |
| fast-flight | `a` | hub/phaser4.min.js:1 | 105.7 | 1 |
| fast-flight | `s` | hub/phaser4.min.js:1 | 104.2 | 1 |
| fast-flight | `run` | hub/phaser4.min.js:1 | 102.3 | 1 |
| fast-flight | `e` | hub/phaser4.min.js:1 | 101.4 | 1 |
| fast-flight | `batch` | hub/phaser4.min.js:1 | 100 | 1 |
| belt | `(program)` | :0 | 3835.7 | 38.1 |
| belt | `t.exports` | hub/phaser4.min.js:1 | 1439 | 14.3 |
| belt | `batch` | hub/phaser4.min.js:1 | 257.1 | 2.6 |
| belt | `run` | hub/phaser4.min.js:1 | 195 | 1.9 |
| belt | `batch` | hub/phaser4.min.js:1 | 159.2 | 1.6 |
| belt | `s` | hub/phaser4.min.js:1 | 152.7 | 1.5 |
| belt | `gravAt` | hub/system.js:475 | 137.3 | 1.4 |
| belt | `a` | hub/phaser4.min.js:1 | 125.5 | 1.2 |
| belt | `e` | hub/phaser4.min.js:1 | 109.2 | 1.1 |
| belt | `drawGas` | hub/render.js:161 | 101.4 | 1 |
| sun-near | `(program)` | :0 | 3730.3 | 37 |
| sun-near | `t.exports` | hub/phaser4.min.js:1 | 1393.2 | 13.8 |
| sun-near | `batch` | hub/phaser4.min.js:1 | 201.3 | 2 |
| sun-near | `run` | hub/phaser4.min.js:1 | 186.6 | 1.9 |
| sun-near | `batch` | hub/phaser4.min.js:1 | 153.2 | 1.5 |
| sun-near | `gravAt` | hub/system.js:475 | 147.5 | 1.5 |
| sun-near | `a` | hub/phaser4.min.js:1 | 133.2 | 1.3 |
| sun-near | `drawGas` | hub/render.js:161 | 115.5 | 1.1 |
| sun-near | `run` | hub/phaser4.min.js:1 | 110.8 | 1.1 |
| sun-near | `e` | hub/phaser4.min.js:1 | 102 | 1 |
| menu | `(program)` | :0 | 5303.8 | 52.5 |
| menu | `t.exports` | hub/phaser4.min.js:1 | 1540.1 | 15.3 |
| menu | `batch` | hub/phaser4.min.js:1 | 266.9 | 2.6 |
| menu | `run` | hub/phaser4.min.js:1 | 248.9 | 2.5 |
| menu | `s` | hub/phaser4.min.js:1 | 188.8 | 1.9 |
| menu | `batch` | hub/phaser4.min.js:1 | 166.7 | 1.7 |
| menu | `a` | hub/phaser4.min.js:1 | 124.8 | 1.2 |
| menu | `run` | hub/phaser4.min.js:1 | 117.6 | 1.2 |
| menu | `e` | hub/phaser4.min.js:1 | 113 | 1.1 |
| menu | `drawGas` | hub/render.js:161 | 103.2 | 1 |
| overlay | `(program)` | :0 | 6379.5 | 63.2 |
| overlay | `t.exports` | hub/phaser4.min.js:1 | 1563 | 15.5 |
| overlay | `batch` | hub/phaser4.min.js:1 | 276.7 | 2.7 |
| overlay | `run` | hub/phaser4.min.js:1 | 251.5 | 2.5 |
| overlay | `batch` | hub/phaser4.min.js:1 | 162.2 | 1.6 |
| overlay | `i` | hub/phaser4.min.js:1 | 141 | 1.4 |
| overlay | `(anonymous)` | hub/phaser4.min.js:1 | 117.5 | 1.2 |
| overlay | `a` | hub/phaser4.min.js:1 | 113.2 | 1.1 |
| overlay | `drawGas` | hub/render.js:161 | 89.6 | 0.9 |
| overlay | `run` | hub/phaser4.min.js:1 | 88.8 | 0.9 |
| ghosts12 | `(program)` | :0 | 5706.4 | 56.7 |
| ghosts12 | `t.exports` | hub/phaser4.min.js:1 | 1776.1 | 17.7 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 313.3 | 3.1 |
| ghosts12 | `batch` | hub/phaser4.min.js:1 | 261.4 | 2.6 |
| ghosts12 | `e` | hub/phaser4.min.js:1 | 174.1 | 1.7 |
| ghosts12 | `batch` | hub/phaser4.min.js:1 | 150.2 | 1.5 |
| ghosts12 | `run` | hub/phaser4.min.js:1 | 128.8 | 1.3 |
| ghosts12 | `(anonymous)` | hub/phaser4.min.js:1 | 122.9 | 1.2 |
| ghosts12 | `a` | hub/phaser4.min.js:1 | 122.2 | 1.2 |
| ghosts12 | `drawGas` | hub/render.js:161 | 109.1 | 1.1 |
| docked | `(program)` | :0 | 5905.3 | 58.5 |
| docked | `t.exports` | hub/phaser4.min.js:1 | 1714.4 | 17 |
| docked | `run` | hub/phaser4.min.js:1 | 299.6 | 3 |
| docked | `batch` | hub/phaser4.min.js:1 | 296 | 2.9 |
| docked | `batch` | hub/phaser4.min.js:1 | 172.7 | 1.7 |
| docked | `s` | hub/phaser4.min.js:1 | 155.4 | 1.5 |
| docked | `a` | hub/phaser4.min.js:1 | 135.7 | 1.3 |
| docked | `run` | hub/phaser4.min.js:1 | 125.2 | 1.2 |
| docked | `drawGas` | hub/render.js:161 | 115.8 | 1.1 |
| docked | `e` | hub/phaser4.min.js:1 | 109.4 | 1.1 |
| autopilot | `(program)` | :0 | 5678 | 56.4 |
| autopilot | `t.exports` | hub/phaser4.min.js:1 | 2075 | 20.6 |
| autopilot | `batch` | hub/phaser4.min.js:1 | 224.1 | 2.2 |
| autopilot | `run` | hub/phaser4.min.js:1 | 199.9 | 2 |
| autopilot | `bodyPos` | hub/system.js:218 | 170.1 | 1.7 |
| autopilot | `(garbage collector)` | :0 | 140.6 | 1.4 |
| autopilot | `e` | hub/phaser4.min.js:1 | 130.8 | 1.3 |
| autopilot | `batch` | hub/phaser4.min.js:1 | 108.8 | 1.1 |
| autopilot | `s` | hub/phaser4.min.js:1 | 105.7 | 1.1 |
| autopilot | `run` | hub/phaser4.min.js:1 | 82.8 | 0.8 |

Open any `results/profiles/*.cpuprofile` in Chrome DevTools → Performance → Load profile for the full flame chart.
