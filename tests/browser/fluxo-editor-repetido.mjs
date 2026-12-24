// FG13 no Jukebox (Chromium): módulos ES servidos direto, sem bundler. Abre e fecha o editor avançado 10 vezes
// com a música tocando. Rodar: node tests/browser/fluxo-editor-repetido.mjs (usa o Playwright da Mesa irmã).
// O WebKitGTK nativo roda a mesma suíte: python3 scripts/validar-fluxo-webkitgtk.py.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../../../Mesa/package.json', import.meta.url))('playwright');
const raiz = fileURLToPath(new URL('../../', import.meta.url));
const lerLocal = (nome) => fs.readFile(new URL(nome, import.meta.url), 'utf8');
const TIPOS = { '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.json': 'application/json' };

const servidor = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/__fg13.html') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head><body></body></html>');
    }
    const ext = url.pathname.slice(url.pathname.lastIndexOf('.'));
    res.setHeader('Content-Type', TIPOS[ext] ?? 'application/octet-stream');
    res.end(await fs.readFile(raiz + decodeURIComponent(url.pathname)));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
const origem = `http://127.0.0.1:${servidor.address().port}`;
let navegador;
try {
  navegador = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await navegador.newContext();
  await ctx.addInitScript(await lerLocal('listeners-init.js'));
  const page = await ctx.newPage();
  const externos = [], pedidos = [], erros = [];
  page.on('request', (r) => {
    const u = r.url();
    pedidos.push(u);
    if (/^(data|blob|about):/.test(u)) return;
    if (!['127.0.0.1', 'localhost'].includes(new URL(u).hostname)) externos.push(u);
  });
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|favicon/.test(m.text())) erros.push(m.text()); });
  page.on('pageerror', (e) => erros.push(e.message));
  await page.goto(`${origem}/__fg13.html`);
  assert.equal(pedidos.filter((u) => /fluxos-ui|estilo-fluxos/.test(u)).length, 0, 'o editor não carrega antes de abrir');
  await page.evaluate(await lerLocal('fluxo-editor-suite.js'));
  await page.waitForFunction(() => window.__fg13Resultado, null, { timeout: 60_000 });
  const r = JSON.parse(await page.evaluate(() => window.__fg13Resultado));
  assert.deepEqual(r.falhas, [], r.falhas.join('\n'));
  assert.ok(r.contextoRodando && r.audioTocando, 'o AudioContext e o <audio> deveriam estar tocando no Chromium com autoplay liberado');
  assert.ok(pedidos.some((u) => /fluxos-ui\.js/.test(u)) && pedidos.some((u) => /estilo-fluxos\.css/.test(u)), 'JS e CSS do editor carregaram');
  assert.deepEqual(externos, [], 'nenhum pedido externo (sem CDN)');
  assert.deepEqual([...erros, ...r.erros], []);
  console.log(`ok: Chromium, 10 aberturas, <audio> de ${r.amostras[0].audio}s a ${r.amostras.at(-1).audio}s, AudioContext de ${r.amostras[0].ctx}s a ${r.amostras.at(-1).ctx}s`);
} finally {
  await navegador?.close();
  servidor.close();
}
