/**
 * games — the ONE table of the arcade's games and where each one ships.
 * Produces: the GAMES rows (dir/remote/container/url/entry) and the helpers every consumer reads — deploy.sh, serve.sh, build.mjs, release_ship.mjs, the devserver's route aliases.
 * Consumes: nothing (pure data + lookups); a new game is ONE row here.
 */
// games.mjs — the one table of the arcade's games and where each one ships.
// deploy.sh and serve.sh read it (`--tsv`), so a new game is ONE row here.
//
//   dir      the game's source folder in this repo (<dir>/*.ts + page.html)
//   remote   the folder it lives in on server:~/opt/web/ — deploy/<remote>/ is
//            staged by tools/build.mjs as an exact mirror of that folder.
//            perilune keeps its original server identity, `lunarpatrol`.
//   container/url  the nginx container and public URL (informational to the
//            build; deploy.sh uses them to rsync and name containers)
//   entry    the compiled module the rendered index.html loads
//            (tools/page.mjs)

export const GAMES = [
    {
        dir: 'games/phix', name: 'Phix', remote: 'phix', container: 'phix-web', url: 'https://dunaway.io/phix', entry: 'phix.js',
        description: 'Clear stage after stage in a neon vector arcade — Phix, a free browser game. No ads, no accounts.',
    },
    {
        dir: 'games/pointdefense', name: 'Point Defense', remote: 'pointdefense', container: 'pointdefense-web', url: 'https://dunaway.io/pointdefense', entry: 'pointdefense.js',
        description: 'One turret, endless waves — hold the line in Point Defense, a free browser arcade shooter. No ads, no accounts.',
    },
    {
        dir: 'games/perilune', name: 'PeriLune', remote: 'lunarpatrol', container: 'lunp-web', url: 'https://dunaway.io/perilune', entry: 'perilune.js',
        description: 'Pilot a lunar lander across the ridges of PeriLune — haul pods, dodge the flock, survive the waves. A free browser arcade game.',
    },
    {
        dir: 'games/platinumbelt', name: 'Platinum Belt', remote: 'platinumbelt', container: 'cola-web', url: 'https://dunaway.io/platinumbelt', entry: 'collisteroids.js',
        description: 'Mine a spinning asteroid belt — rotate, thrust, grapple the platinum ore and dodge the rocks in Platinum Belt, a free browser arcade game.',
    },
    {
        dir: 'games/regolith', name: 'Regolith', remote: 'regolith', container: 'rego-web', url: 'https://dunaway.io/regolith', entry: 'regolith.js',
        description: 'Touch down, drill the regolith and haul the ore home in Regolith, a free browser arcade lander. No ads, no accounts.',
    },
    {
        dir: 'games/hivestrike', name: 'Hive Strike', remote: 'hivestrike', container: 'hist-web', url: 'https://dunaway.io/hivestrike', entry: 'hivestrike.js',
        description: 'Strike the hive and find the weak points in Hive Strike, a free browser arcade shooter. No ads, no accounts.',
    },
    {
        dir: 'games/hub', name: 'Left Coast Games — Solar System', remote: 'hub', container: 'hub-web', url: 'https://dunaway.io', entry: 'hub.js',
        description: 'Fly a ship through a living solar system of arcade cabinets — the Left Coast Games hub. Free browser arcade games.',
    },
    {
        dir: 'games/encabulator', name: 'Encabulator Emulator', remote: 'encabulator', container: 'encabulator-web', url: 'https://dunaway.io/encabulator', entry: 'encabulator.js', soon: true,
        description: 'Tune a living neural lattice onto the target fold at Encabulator Station.',
    },
    {
        dir: 'games/schuss', name: 'Schuss', remote: 'schuss', container: 'schuss-web', url: 'https://dunaway.io/schuss', entry: 'schuss.js', soon: true,
        description: 'Take a break from flying through space to enjoy skiing at a high end planetside resort.',
    },
    {
        dir: 'games/rig', name: 'RIG', remote: 'rig', container: 'rig-web', url: 'https://dunaway.io/rig', entry: 'rig.js', soon: true,
        description: "Set a track record or crash and burn in the solar system's most dangerous sport!",
    },
];

/** Where a standalone game's QUIT (pause menu) returns to — the hub front door. */
export const HUB_URL = 'https://dunaway.io/';

/** Where every game's source lives — the pause menus and the hub link it (the GitHub loop, #22). */
export const REPO_URL = 'https://github.com/leftcoastgames/space-vector';

/** The server folder name (and deploy/ subfolder) for a game's source dir
 *  — the hub's BODIES carry the short dir ('pointdefense'), the table the
 *  games/-prefixed one; both forms resolve. */
/** The deploy folder for a game's source dir — the hub's short dirs ('pointdefense') and the table's games/-prefixed ones both resolve. */
export function remoteOf(game) {
    const g = GAMES.find((x) => x.dir === game || x.dir === `games/${game}`);
    if (!g) throw new Error(`games: unknown game dir: ${game}`);
    return g.remote;
}

// `node tools/games.mjs --tsv`: the table as pipe-separated rows for the bash
// consumers (deploy.sh GAMES, serve.sh's URL list). The hub ships separately
// (its own container + the dunaway.io front door), so it is not in the TSV.
if (process.argv[2] === '--tsv') {
    for (const g of GAMES) {
        if (g.dir === 'games/hub') continue;
        console.log([g.dir, g.remote, g.container, g.url].join('|'));
    }
}
