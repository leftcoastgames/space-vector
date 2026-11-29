// games.mjs — the one table of the arcade's games and where each one ships.
//
//   dir      the game's source folder in this repo (<dir>/*.ts + assets)
//   remote   the folder it lives in on server:~/opt/web/ — deploy/<remote>/ is
//            staged by tools/build.mjs as an exact mirror of that folder.
//            perilune keeps its original server identity, `lunarpatrol`.
//   container/url  the nginx container and public URL (informational here;
//            deploy.sh and serve.sh keep their own bash copies of the table —
//            keep them in sync when adding a game).

export const GAMES = [
    { dir: 'phix',         remote: 'phix',         container: 'phix-web',         url: 'https://phix.dunaway.io' },
    { dir: 'pointdefense', remote: 'pointdefense', container: 'pointdefense-web', url: 'https://pdef.dunaway.io' },
    { dir: 'perilune',     remote: 'lunarpatrol',  container: 'lunp-web',         url: 'https://lunp.dunaway.io' },
    { dir: 'platinumbelt', remote: 'platinumbelt', container: 'cola-web',         url: 'https://cola.dunaway.io' },
    { dir: 'regolith',     remote: 'regolith',     container: 'rego-web',         url: 'https://rego.dunaway.io' },
    { dir: 'hivestrike',   remote: 'hivestrike',   container: 'hist-web',         url: 'https://hist.dunaway.io' },
    { dir: 'hub',          remote: 'hub',          container: 'hub-web',          url: 'https://dunaway.io' },
];

/** The server folder name (and deploy/ subfolder) for a game's source dir. */
export function remoteOf(game) {
    const g = GAMES.find((x) => x.dir === game);
    if (!g) throw new Error(`games: unknown game dir: ${game}`);
    return g.remote;
}
