# space-vector

A website and a collection of free games made in Phaser.

**Play:** <https://dunaway.io>

![The SOLAR SYSTEM hub](docs/assets/hero.png)

[![Documentation Status](https://readthedocs.org/projects/space-vector/badge/?version=latest)](https://space-vector.readthedocs.io/en/latest/)

Status: shipped

## CI/CD

<!-- Put the exact commands to CI/CD the repo here. -->

    npm ci
    npm ci --prefix tools
    npx --prefix tools playwright install chromium
    npx --prefix tools playwright install-deps chromium
    npm run check

## Usage

### The games

| Folder | Game | Local (after `./serve.sh`) | Public |
|---|---|---|---|
| `games/phix/` | Phix | http://localhost:8000/phix/ | https://dunaway.io/phix |
| `games/pointdefense/` | Point Defense | http://localhost:8000/pointdefense/ | https://dunaway.io/pointdefense |
| `games/perilune/` | PeriLune | http://localhost:8000/perilune/ (ships as `lunarpatrol`) | https://dunaway.io/perilune (live) |
| `games/platinumbelt/` | Platinum Belt | http://localhost:8000/platinumbelt/ | https://dunaway.io/platinumbelt (live) |
| `games/regolith/` | Regolith | http://localhost:8000/regolith/ | https://dunaway.io/regolith (coming soon) |
| `games/hivestrike/` | Hive Strike | http://localhost:8000/hivestrike/ | https://dunaway.io/hivestrike (coming soon) |
| `site/` | HTML Game List | http://localhost:8000/ | https://dunaway.io |
| `games/hub/` | **Left Coast Games Solar System** | http://localhost:8000/hub/ | https://dunaway.io (deploy: `./deploy.sh hub`; the list site serves as `/list/`) |
| `games/encabulator/` | Encabulator Emulator | http://localhost:8000/encabulator/ | https://dunaway.io/encabulator (first draft, coming soon) |
| `games/schuss/` | Schuss | http://localhost:8000/schuss/ | https://dunaway.io/schuss (first draft, coming soon) |
| `games/rig/` | RIG | http://localhost:8000/rig/ | https://dunaway.io/rig (first draft, coming soon) |

### Screenshots

| The hub | Phix | Point Defense |
|:---|:---|:---|
| ![The hub](docs/assets/screens/hub.png) | ![Phix](docs/assets/screens/phix.png) | ![Point Defense](docs/assets/screens/pointdefense.png) |

| PeriLune | Platinum Belt | Numero |
|:---|:---|:---|
| ![PeriLune](docs/assets/screens/perilune.png) | ![Platinum Belt](docs/assets/screens/platinumbelt.png) | ![Numero](docs/assets/screens/numero.png) |

### Local development

```sh
npm ci && npm run build # install toolchain, stage deploy/ (the build output)
./serve.sh              # build + serve deploy/ on :8000 (URLs match production)
./deploy.sh list        # show the deployment map
./deploy.sh <game>      # build, then publish deploy/<dir> to the home lab
./deploy.sh site        # publish the landing page + recreate its container
./deploy.sh --dry-run <target>   # preview an rsync without changing anything
```

## Credits

- PeriLune music: ["Lunar Joyride (8-Bit), v0.8"](https://opengameart.org/content/lunar-joyride-8-bit) by FoxSynergy, licensed [CC-BY 3.0](https://creativecommons.org/licenses/by/3.0/). (re-encoded for a web-friendly filesize)

AI tooling: [GLM](https://z.ai) by z-ai: code and tooling assistance throughout.

Special thanks to the originals this fleet re-imagines: Qix (Taito, 1981), Missile Command (Atari, 1980), Asteroids (Atari, 1979), Moon Patrol (Irem, 1982), Lunar Lander (Atari, 1979), and the Star Wars arcade cabinet (Atari, 1983).

## Licenses

All code is GPL-3.0-or-later.  All creative work made by LCG is CC-BY-SA-4.0.
