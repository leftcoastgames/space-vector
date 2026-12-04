// __hubevents — one-shot probe: which emitters fire 'postrender' in Phaser 4?
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const server = spawn('node', ['tools/hub-devkit/serve.mjs', 'deploy', '8198'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));
const browser = await chromium.launch({ args: ['--disable-gpu', '--autoplay-policy=no-user-gesture-required'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
await page.goto('http://127.0.0.1:8198/hub/', { waitUntil: 'load', timeout: 30000 });
await page.waitForFunction('window.solarBooted === true', null, { timeout: 30000 });
const info = await page.evaluate(() => new Promise((resolve) => {
    const scene = window.solarDebug.scene();
    let post = 0, pre = 0, render = 0, gamePost = 0, gamePre = 0, rendPost = 0;
    scene.events.on('postrender', () => post++);
    scene.events.on('prerender', () => pre++);
    scene.events.on('render', () => render++);
    scene.game.events.on('postrender', () => gamePost++);
    scene.game.events.on('prerender', () => gamePre++);
    const r = scene.game.renderer;
    const hasREvents = !!(r && r.events && r.events.on);
    if (hasREvents) r.events.on('postrender', () => rendPost++);
    setTimeout(() => resolve({
        sceneEventNames: (scene.events.eventNames ? scene.events.eventNames() : []).map(String),
        gameEventNames: (scene.game.events.eventNames ? scene.game.events.eventNames() : []).map(String),
        counts: { post, pre, render, gamePost, gamePre, rendPost },
        hasREvents,
        rendererType: r ? r.type : 'none',
    }), 1500);
}));
console.log(JSON.stringify(info, null, 2));
await browser.close();
server.kill();
