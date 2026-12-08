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
    { dir: 'phix',         remote: 'phix',         container: 'phix-web',         url: 'https://phix.dunaway.io', entry: 'phix.js' },
    { dir: 'pointdefense', remote: 'pointdefense', container: 'pointdefense-web', url: 'https://pdef.dunaway.io', entry: 'pointdefense.js' },
    { dir: 'perilune',     remote: 'lunarpatrol',  container: 'lunp-web',         url: 'https://lunp.dunaway.io', entry: 'perilune.js' },
    { dir: 'platinumbelt', remote: 'platinumbelt', container: 'cola-web',         url: 'https://cola.dunaway.io', entry: 'collisteroids.js' },
    { dir: 'regolith',     remote: 'regolith',     container: 'rego-web',         url: 'https://rego.dunaway.io', entry: 'regolith.js' },
    { dir: 'hivestrike',   remote: 'hivestrike',   container: 'hist-web',         url: 'https://hist.dunaway.io', entry: 'hivestrike.js' },
    { dir: 'hub',          remote: 'hub',          container: 'hub-web',          url: 'https://dunaway.io', entry: 'hub.js' },
];

/** Where a standalone game's QUIT (pause menu) returns to — the hub front door. */
export const HUB_URL = 'https://dunaway.io/';

/** The server folder name (and deploy/ subfolder) for a game's source dir. */
export function remoteOf(game) {
    const g = GAMES.find((x) => x.dir === game);
    if (!g) throw new Error(`games: unknown game dir: ${game}`);
    return g.remote;
}

// `node tools/games.mjs --tsv`: the table as pipe-separated rows for the bash
// consumers (deploy.sh GAMES, serve.sh's URL list). The hub ships separately
// (its own container + the dunaway.io front door), so it is not in the TSV.
if (process.argv[2] === '--tsv') {
    for (const g of GAMES) {
        if (g.dir === 'hub') continue;
        console.log([g.dir, g.remote, g.container, g.url].join('|'));
    }
}
