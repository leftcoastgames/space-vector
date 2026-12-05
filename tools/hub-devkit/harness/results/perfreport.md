# Hub performance profile — 2026-12-05T02:44:28.568Z

- host: node v24.23.0, linux x64 · viewport 1280x800 · 8s per scene
- scenes: belt, docked
- every scene runs a fixed calibration probe (2e7 sqrt ops) before sampling — compare it across passes to prove the CPU throttle was active
- "unaccounted" = frame mean − JS phase means − render mean: compositing, style/layout outside the hub DOM writes, GC drift
- "phaser frames" is update() call count since perfReset — pair it with fps to spot a parked loop (fps ~0 with rAF still firing = Phaser paused)

## Environment

| pass | browser args | cpu throttle | renderer | calibration ms |
|---|---|---|---|---|
| potato  (softwareGL + cpu4x) | --disable-gpu | 4x | WEBGL/ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | 173 |

## potato  (softwareGL + cpu4x)

| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| belt | 43.2 | 348 | 33.4 | 1.4 | 1.6 | 0.7 | 0.3 | 0.7 | 6.5 | 1.68 | 4.78 | 14.98 |
| docked | 33.4 | 269 | 33.4 | 1.6 | 1.3 | 0.8 | 0.4 | 0.9 | 11.6 | 2.14 | 9.15 | 14.49 |

### CDP performance (sample-window deltas)

| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |
|---|---|---|---|---|---|---|---|
| belt | 8.1 | 2.45 | 0 | 0 | 0 | 0 | 1.8 |
| docked | 8.13 | 3.24 | 0 | 0 | 0 | 0 | 2.4 |
