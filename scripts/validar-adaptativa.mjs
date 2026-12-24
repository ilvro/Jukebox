#!/usr/bin/env node
// Validação real do motor adaptativo: renderiza o transporte em `OfflineAudioContext` e mede amostra a amostra.
// Uso: node scripts/validar-adaptativa.mjs [chromium firefox webkit]   (Playwright instalado em ../Mesa)
// Os casos ficam em `validar-adaptativa-casos.mjs`; no WebKitGTK 4.1 nativo: python3 scripts/validar-adaptativa-webkitgtk.py
// Só fixtures sintéticas; não lê a biblioteca nem abre o player.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const servidor = http.createServer(async (req, res) => {
    const rel = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    if (rel === '/vazio') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>validação</title>'); return; }
    const alvo = path.resolve(RAIZ, `.${rel}`);
    if (!alvo.startsWith(RAIZ + path.sep) || !/\.m?js$/.test(alvo)) { res.writeHead(404); res.end(); return; }
    try {
        const dados = await fs.readFile(alvo);
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(dados);
    } catch { res.writeHead(404); res.end(); }
});

const { chromium, firefox, webkit } = createRequire(new URL('../../Mesa/package.json', import.meta.url))('playwright');
const motores = { chromium, firefox, webkit };
const pedidos = process.argv.slice(2);
await new Promise((r) => { servidor.listen(0, '127.0.0.1', () => r(undefined)); });
const base = `http://127.0.0.1:${/** @type {any} */ (servidor.address()).port}`;
let falhas = 0;
for (const nome of pedidos.length ? pedidos : ['chromium']) {
    let navegador;
    try {
        navegador = await motores[nome].launch(nome === 'chromium' ? { args: ['--autoplay-policy=no-user-gesture-required'] } : {});
    } catch (e) {
        console.log(`\n${nome}: não executado (${String(e.message).split('\n')[0]})`);
        falhas += 1;
        continue;
    }
    console.log(`\n${nome} ${navegador.version()}`);
    const pagina = await navegador.newPage();
    await pagina.goto(`${base}/vazio`);
    for (const r of await pagina.evaluate(async () => (await import('/scripts/validar-adaptativa-casos.mjs')).executarCasos())) {
        if (!r.ok) falhas += 1;
        console.log(`${r.ok ? 'ok   ' : 'FALHA'} ${r.nome}: ${r.medida}`);
    }
    await navegador.close();
}
servidor.close();
process.exitCode = falhas ? 1 : 0;
