// Run: node tests/browser/scroll.mjs (uses the sibling Mesa's Playwright dependency).
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../../../Mesa/package.json', import.meta.url))('playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
function fixture(count) {
    return `<!doctype html><html data-casca="1"><head><link rel="stylesheet" href="/style.css"></head><body>
    <div class="som-palco"><div class="som-principal">
    <div class="som-topo-fixo" style="height:180px"><input id="searchBar"><button id="view-mode-button">Lista</button>
    <div id="filter-dropdown"></div><div id="filter-dimmer"></div></div>
    <div class="song-grid-container"><div id="song-grid" class="song-grid"></div></div></div></div>
    <script type="module">
    import { registerSongState } from '/song-state.mjs';
    import '/filters.js';
    for (let i = 0; i < ${count}; i++) {
        const element = document.createElement('div');
        element.className = 'song-item';
        element.dataset.songId = 'song-' + i;
        element.innerHTML = '<img><input class="title-input" value="Faixa ' + i + '"><p>ambiente | emocional</p>';
        registerSongState('song-' + i, { element, thumbnailStaticUrl: 'data:image/svg+xml,' + encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="250"><rect width="400" height="250" fill="gray"/></svg>') });
    }
    </script></body></html>`;
}

const server = http.createServer(async (req, res) => {
    try {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname === '/') {
            res.setHeader('Content-Type', 'text/html');
            return res.end(fixture(Number(url.searchParams.get('count'))));
        }
        if (url.pathname === '/scenes.js') {
            res.setHeader('Content-Type', 'text/javascript');
            return res.end('export function openDialog() {}');
        }
        res.setHeader('Content-Type', url.pathname.endsWith('.css') ? 'text/css' : /\.m?js$/.test(url.pathname) ? 'text/javascript' : 'application/octet-stream');
        res.end(await fs.readFile(root + url.pathname));
    } catch {
        res.statusCode = 404;
        res.end();
    }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
    browser = await chromium.launch({ headless: true });
    for (const count of [41, 160]) {
        const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`http://127.0.0.1:${server.address().port}/?count=${count}`);
        await page.waitForSelector('.song-item');
        await page.waitForTimeout(300);
        for (const width of [1600, 780, 430]) {
            await page.setViewportSize({ width, height: 900 });
            for (const mode of ['grid', 'compact']) {
                await page.evaluate(mode => {
                    const compact = document.querySelector('#song-grid').classList.contains('compact-view');
                    if (compact !== (mode === 'compact')) document.querySelector('#view-mode-button').click();
                }, mode);
                await page.waitForTimeout(300);
                for (const position of [0.5, 1]) {
                    const samples = await page.evaluate(async position => {
                        const el = document.querySelector('.song-grid-container');
                        el.scrollTop = (el.scrollHeight - el.clientHeight) * position;
                        const samples = [];
                        for (let i = 0; i < 40; i++) {
                            await new Promise(requestAnimationFrame);
                            samples.push({ top: el.scrollTop, height: el.scrollHeight, viewport: el.clientHeight,
                                last: document.querySelector('.virtual-grid-window').lastElementChild?.dataset.songId });
                        }
                        return samples;
                    }, position);
                    const context = `${count} songs, ${width}px, ${mode}, position ${position}`;
                    assert.ok(Math.max(...samples.map(s => s.top)) - Math.min(...samples.map(s => s.top)) <= 1, `scroll jumped: ${context}`);
                    assert.equal(new Set(samples.map(s => s.height)).size, 1, `height oscillated: ${context}`);
                    if (position === 1) {
                        const end = samples.at(-1);
                        assert.equal(end.last, `song-${count - 1}`, `last song missing: ${context}`);
                        assert.ok(Math.abs(end.top - Math.max(0, end.height - end.viewport)) <= 1, `bottom unreachable: ${context}`);
                    }
                    console.log(`PASS ${context}`);
                }
            }
        }
        assert.deepEqual(errors, []);
        await page.close();
    }
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}
