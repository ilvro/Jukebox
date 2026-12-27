#!/usr/bin/env node
// Roteiro reprodutível de validação real do Jukebox Studio (ST14b).
// Sobe um servidor HTTP estático efêmero na raiz do Jukebox (sem server.js) e executa a matriz
// no Chromium real via Playwright (e tenta WebKit se instalado), usando apenas fixtures sintéticas.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ_JUKEBOX = path.resolve(__dirname, '..');

const MIME_POR_EXT = Object.freeze({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.ico': 'image/x-icon',
});

function iniciarServidorEstatico(raiz) {
    return new Promise((resolve, reject) => {
        const server = http.createServer(async (req, res) => {
            try {
                const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
                let rel = decodeURIComponent(urlObj.pathname);
                if (rel === '/' || rel === '') rel = '/index.html';
                const alvo = path.resolve(raiz, '.' + rel);
                if (!alvo.startsWith(raiz + path.sep) && alvo !== raiz) {
                    res.writeHead(403);
                    res.end('Forbidden');
                    return;
                }
                const stat = await fs.stat(alvo);
                const arquivo = stat.isDirectory() ? path.join(alvo, 'index.html') : alvo;
                const ext = path.extname(arquivo).toLowerCase();
                const dados = await fs.readFile(arquivo);
                res.writeHead(200, {
                    'Content-Type': MIME_POR_EXT[ext] || 'application/octet-stream',
                    'Cache-Control': 'no-store',
                });
                res.end(dados);
            } catch (erro) {
                const code = erro && erro.code === 'ENOENT' ? 404 : 500;
                res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end(code === 404 ? 'Not Found' : String(erro?.message || erro));
            }
        });
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
        });
    });
}

function carregarPlaywright() {
    const req = createRequire(new URL('../../Mesa/package.json', import.meta.url));
    return req('playwright');
}

function coletarAmbiente() {
    const cpus = os.cpus() || [];
    return {
        so: `${os.platform()} ${os.release()} (${os.arch()})`,
        kernel: typeof os.version === 'function' ? os.version() : '',
        node: process.version,
        cpu: cpus[0] ? `${cpus[0].model} (${cpus.length} núcleos)` : `${cpus.length} núcleos`,
        ramTotalGiB: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
        ramLivreGiB: Number((os.freemem() / (1024 ** 3)).toFixed(2)),
        executadoEm: new Date().toISOString(),
    };
}

function assert(cond, msg) {
    if (!cond) throw new Error(`Falha de asserção: ${msg}`);
}

async function executarSuiteChromium(pw, baseUrl) {
    const browser = await pw.chromium.launch({
        headless: true,
        args: ['--autoplay-policy=no-user-gesture-required'],
    });
    const chromiumVersion = browser.version();
    const resultados = [];
    const errosPagina = [];

    const registrar = (id, nome, ok, duracaoMs, detalhes) => {
        resultados.push({ id, nome, ok, duracaoMs: Math.round(duracaoMs), detalhes });
        const status = ok ? 'OK' : 'FALHA';
        console.log(`[${status}] ${id} — ${nome} (${Math.round(duracaoMs)} ms)`);
    };

    try {
        const context = await browser.newContext();
        const page = await context.newPage();
        page.on('pageerror', (err) => errosPagina.push(`pageerror: ${err.message}`));

        // =========================================================================
        // CASO 1: Superfície, 10 ciclos abrir/fechar e atalhos (ST01a) em / e /?casca=1
        // =========================================================================
        {
            const t0 = performance.now();
            const metricasModos = {};
            for (const modo of ['padrao', 'casca']) {
                const url = modo === 'casca' ? `${baseUrl}/?casca=1` : `${baseUrl}/`;
                await page.goto(url, { waitUntil: 'domcontentloaded' });
                await page.waitForSelector('#open-studio-button', { state: 'attached' });

                const bootCheck = await page.evaluate(async () => {
                    const host = document.getElementById('studio-host');
                    const bancos = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : [];
                    return {
                        superficieInicial: document.documentElement.dataset.superficie || null,
                        hostOculto: Boolean(host?.hidden),
                        bancoStudioCriadoNoBoot: bancos.some((b) => b?.name === 'jukebox-studio-v1'),
                        nosIniciais: document.querySelectorAll('*').length,
                    };
                });
                assert(bootCheck.hostOculto, `[${modo}] #studio-host deveria iniciar oculto`);
                assert(!bootCheck.bancoStudioCriadoNoBoot, `[${modo}] banco jukebox-studio-v1 não deve ser criado no boot`);

                const temposCiclo = [];
                for (let i = 0; i < 10; i += 1) {
                    const ci0 = performance.now();
                    await page.evaluate(() => document.getElementById('open-studio-button')?.click());
                    await page.waitForFunction(
                        () => document.documentElement.dataset.superficie === 'studio' && !document.getElementById('studio-host')?.hidden,
                        null,
                        { timeout: 10000 }
                    );
                    await page.keyboard.press('Escape');
                    await page.waitForFunction(
                        () => document.documentElement.dataset.superficie !== 'studio' && Boolean(document.getElementById('studio-host')?.hidden),
                        null,
                        { timeout: 10000 }
                    );
                    temposCiclo.push(Math.round(performance.now() - ci0));
                }

                // Reabrir para testar atalhos 1–9, Ctrl+K e Escape
                await page.evaluate(() => document.getElementById('open-studio-button')?.click());
                await page.waitForFunction(() => document.documentElement.dataset.superficie === 'studio');

                // Preparar espião para confirmar que nenhum SFX toca e busca rápida não abre
                for (const tecla of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) {
                    await page.keyboard.press(tecla);
                }
                await page.keyboard.press('Control+k');

                const estadoComStudioAberto = await page.evaluate(async () => {
                    const { getAllSongStates } = await import('/song-state.mjs');
                    const tocando = getAllSongStates().filter((s) => s?.status === 'playing').length;
                    const quickSearch = document.getElementById('quick-search-overlay') || document.getElementById('quick-search-modal');
                    const quickSearchVisivel = Boolean(
                        quickSearch && !quickSearch.hidden && getComputedStyle(quickSearch).display !== 'none' && quickSearch.classList.contains('active')
                    );
                    return {
                        superficie: document.documentElement.dataset.superficie,
                        tocando,
                        quickSearchVisivel,
                    };
                });
                assert(estadoComStudioAberto.superficie === 'studio', `[${modo}] Studio deve permanecer aberto após 1–9 e Ctrl+K`);
                assert(estadoComStudioAberto.tocando === 0, `[${modo}] Nenhum SFX/faixa deve disparar com 1–9 dentro do Studio`);
                assert(!estadoComStudioAberto.quickSearchVisivel, `[${modo}] Ctrl+K não deve abrir busca rápida sobre o Studio`);

                await page.keyboard.press('Escape');
                await page.waitForFunction(() => document.documentElement.dataset.superficie !== 'studio');

                const posCheck = await page.evaluate(() => {
                    const host = document.getElementById('studio-host');
                    const mem = /** @type {any} */ (performance).memory;
                    return {
                        hostOculto: Boolean(host?.hidden),
                        hostFilhos: host ? host.childElementCount : -1,
                        nosFinais: document.querySelectorAll('*').length,
                        jsHeapUsedMiB: mem ? Number((mem.usedJSHeapSize / (1024 ** 2)).toFixed(2)) : null,
                    };
                });
                assert(posCheck.hostOculto, `[${modo}] #studio-host deve voltar a hidden após Escape`);
                assert(posCheck.hostFilhos === 0, `[${modo}] #studio-host deve desmontar filhos ao fechar`);

                metricasModos[modo] = {
                    bootCheck,
                    ciclos10Ms: temposCiclo,
                    mediaCicloMs: Number((temposCiclo.reduce((a, b) => a + b, 0) / temposCiclo.length).toFixed(1)),
                    nosAntes: bootCheck.nosIniciais,
                    nosDepois: posCheck.nosFinais,
                    jsHeapUsedMiB: posCheck.jsHeapUsedMiB,
                };
            }
            registrar('ST01a', 'Superfície, 10 ciclos abrir/fechar e atalhos (/ e /?casca=1)', true, performance.now() - t0, metricasModos);
        }

        // Voltar para / limpo para os próximos casos
        await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });

        // =========================================================================
        // CASO 2: Escuta privada e isolamento de mixing/audio-context.js (ST01b)
        // =========================================================================
        {
            const t0 = performance.now();
            const res = await page.evaluate(async () => {
                const { criarEscutaPrivada } = await import('/studio/escuta.js');
                const audioCtxModulo = await import('/mixing/audio-context.js');
                const ctxMestreAntes = typeof audioCtxModulo.getAudioContext === 'function' ? audioCtxModulo.getAudioContext() : null;

                // 2a: contexto criado sob demanda, sem tocar no mestre
                const escuta = criarEscutaPrivada({ detectarSessaoAtiva: () => ({ ativa: false, faixasTocando: 0 }) });
                const snapInicial = escuta.obterEstado();
                const inicio = await escuta.iniciar();
                const snapPronta = escuta.obterEstado();
                const ctxPrivado = escuta.obterContexto();
                const ctxMestreDepois = typeof audioCtxModulo.getAudioContext === 'function' ? audioCtxModulo.getAudioContext() : null;
                const taxaAudioContext = ctxPrivado ? ctxPrivado.sampleRate : null;
                const estadoAudioContext = ctxPrivado ? ctxPrivado.state : null;
                const mesmaInstanciaQueMestre = Boolean(ctxPrivado && ctxMestreDepois && ctxPrivado === ctxMestreDepois);
                await escuta.fechar();
                const snapFechada = escuta.obterEstado();

                // 2b: sessão ativa exige confirmação explícita
                const escutaSessao = criarEscutaPrivada({ detectarSessaoAtiva: () => ({ ativa: true, faixasTocando: 2 }) });
                const tentativaSemConfirmar = await escutaSessao.iniciar();
                const tentativaConfirmada = await escutaSessao.iniciar({ permitirSimultaneo: true });
                await escutaSessao.fechar();

                return {
                    snapInicial,
                    inicioOk: inicio.ok,
                    snapPronta,
                    taxaAudioContext,
                    estadoAudioContext,
                    ctxMestreAntesExiste: Boolean(ctxMestreAntes),
                    ctxMestreDepoisExiste: Boolean(ctxMestreDepois),
                    mesmaInstanciaQueMestre,
                    snapFechada,
                    sessaoSemConfirmar: { ok: tentativaSemConfirmar.ok, motivo: tentativaSemConfirmar.motivo },
                    sessaoConfirmada: { ok: tentativaConfirmada.ok },
                };
            });
            assert(!res.snapInicial.temContexto && res.snapInicial.estado === 'ociosa', 'Escuta deve iniciar ociosa sem AudioContext');
            assert(res.inicioOk && res.snapPronta.temContexto, 'Escuta privada deve criar AudioContext sob demanda');
            assert(!res.mesmaInstanciaQueMestre, 'AudioContext privado não pode ser o mesmo de mixing/audio-context.js');
            assert(res.ctxMestreAntesExiste === res.ctxMestreDepoisExiste, 'Escuta privada não deve inicializar o AudioContext mestre da sessão');
            assert(res.snapFechada.fechada && !res.snapFechada.temContexto, 'fechar() deve encerrar o contexto privado');
            assert(!res.sessaoSemConfirmar.ok && res.sessaoConfirmada.ok, 'Sessão ativa deve exigir confirmação explícita');
            registrar('ST01b', 'Escuta privada sob demanda e isolamento do barramento mestre', true, performance.now() - t0, res);
        }

        // =========================================================================
        // CASO 3: Fixture comum 8 compassos / 120 BPM / 48 kHz / 16 s (768.000 quadros)
        //         + origem 44,1 kHz mono/estéreo + render mix e stems WAV (ST02/ST03/ST07/ST11)
        // =========================================================================
        {
            const t0 = performance.now();
            const res = await page.evaluate(async () => {
                const { codificarWavPcm16 } = await import('/studio/wav.mjs');
                const { lerCabecalhoWav } = await import('/studio/publicacao.js');
                const { criarProjeto, criarFonte, criarPista, criarClipe } = await import('/studio/projeto.mjs');
                const { criarRegistroMidias } = await import('/studio/midias.js');
                const { criarDecodificadorStudio } = await import('/studio/decodificacao.js');
                const { criarRenderizador, alvosDeStemsPorPista } = await import('/studio/renderizador.js');
                const { estimarOrcamentoRender } = await import('/studio/recursos.mjs');

                // Fixture A: 48 kHz estéreo, 16 s = 768.000 quadros, silêncio inicial de 0,5 s (24.000 quadros)
                const sr48 = 48000;
                const frames16s = 768000;
                const impulsos48 = [24000, 72000, 120000, 240000, 480000, 720000];
                const chL48 = new Float32Array(frames16s);
                const chR48 = new Float32Array(frames16s);
                for (const idx of impulsos48) {
                    chL48[idx] = 0.5;
                    chR48[idx] = 0.25;
                }
                const wav48 = codificarWavPcm16({ canais: [chL48, chR48], sampleRate: sr48 });
                if (!wav48.ok) throw new Error('Falha ao codificar fixture 48 kHz');

                // Fixture B: 44,1 kHz mono, 2 s = 88.200 quadros, impulsos em 0,5 s (22050) e 1,0 s (44100)
                const sr44 = 44100;
                const frames2s44 = 88200;
                const chM44 = new Float32Array(frames2s44);
                chM44[22050] = 0.4;
                chM44[44100] = 0.4;
                const wav44Mono = codificarWavPcm16({ canais: [chM44], sampleRate: sr44 });
                if (!wav44Mono.ok) throw new Error('Falha ao codificar fixture 44,1 kHz mono');

                // Fixture C: 44,1 kHz estéreo, 2 s = 88.200 quadros
                const chL44 = new Float32Array(frames2s44);
                const chR44 = new Float32Array(frames2s44);
                chL44[22050] = 0.3;
                chR44[44100] = 0.3;
                const wav44Estereo = codificarWavPcm16({ canais: [chL44, chR44], sampleRate: sr44 });
                if (!wav44Estereo.ok) throw new Error('Falha ao codificar fixture 44,1 kHz estéreo');

                const registro = criarRegistroMidias();
                const reg48 = await registro.registrarMidia({ bytes: wav48.bytes, nome: 'casa-vazia-48k.wav', mimeType: 'audio/wav' });
                const reg44M = await registro.registrarMidia({ bytes: wav44Mono.bytes, nome: 'origem-44k-mono.wav', mimeType: 'audio/wav' });
                const reg44E = await registro.registrarMidia({ bytes: wav44Estereo.bytes, nome: 'origem-44k-estereo.wav', mimeType: 'audio/wav' });

                const decodificador = criarDecodificadorStudio({ registroMidias: registro });

                const tDec48 = performance.now();
                const prep48 = await decodificador.prepararFonte({ hash: reg48.entrada.hash, sampleRateAlvo: 48000 });
                const msDec48 = performance.now() - tDec48;

                const tDec44M = performance.now();
                const prep44M = await decodificador.prepararFonte({ hash: reg44M.entrada.hash, sampleRateAlvo: 48000 });
                const msDec44M = performance.now() - tDec44M;

                const tDec44E = performance.now();
                const prep44E = await decodificador.prepararFonte({ hash: reg44E.entrada.hash, sampleRateAlvo: 48000 });
                const msDec44E = performance.now() - tDec44E;

                // Encontrar pico em janela ±16 quadros após resampling 44,1 -> 48 kHz
                const acharPicoEmJanela = (arr, centro, raio = 16) => {
                    let melhorIdx = centro;
                    let melhorVal = 0;
                    const ini = Math.max(0, centro - raio);
                    const fim = Math.min(arr.length - 1, centro + raio);
                    for (let i = ini; i <= fim; i += 1) {
                        const v = Math.abs(arr[i]);
                        if (v > melhorVal) { melhorVal = v; melhorIdx = i; }
                    }
                    return { idx: melhorIdx, val: melhorVal, desvio: melhorIdx - centro };
                };

                const pico44M_1 = acharPicoEmJanela(prep44M.variante.canais[0], 24000);
                const pico44M_2 = acharPicoEmJanela(prep44M.variante.canais[0], 48000);

                // Montar projeto 48 kHz com 2 pistas: Pista 1 (16 s) + Pista 2 (44,1 kHz mono em 0..96000)
                const fonte1 = criarFonte({
                    id: 'src_48k', name: 'casa-vazia-48k.wav', hash: reg48.entrada.hash, mimeType: 'audio/wav',
                    originalSampleRate: 48000, channels: 2, originalFrames: frames16s, projectFrames: frames16s,
                });
                const fonte2 = criarFonte({
                    id: 'src_44m', name: 'origem-44k-mono.wav', hash: reg44M.entrada.hash, mimeType: 'audio/wav',
                    originalSampleRate: 44100, channels: 1, originalFrames: frames2s44, projectFrames: prep44M.variante.convertedFrames,
                });
                const pista1 = criarPista({ id: 'trk_1', name: 'Piano 48k' });
                const pista2 = criarPista({ id: 'trk_2', name: 'Percussao 44k' });
                const clipe1 = criarClipe({ id: 'clp_1', trackId: pista1.id, sourceId: fonte1.id, startFrame: 0, sourceOffsetFrames: 0, durationFrames: frames16s });
                const clipe2 = criarClipe({ id: 'clp_2', trackId: pista2.id, sourceId: fonte2.id, startFrame: 0, sourceOffsetFrames: 0, durationFrames: prep44M.variante.convertedFrames });
                const projeto = criarProjeto({
                    id: 'prj_validacao_16s', name: 'Casa vazia', sampleRate: 48000,
                    sources: [fonte1, fonte2], tracks: [pista1, pista2], clips: [clipe1, clipe2],
                });

                const fontesPcm = {
                    obterPcm: (f) => registro.obterDerivadoPcm({ hash: f.hash, sampleRate: 48000 }),
                    pinar: (f, dono) => registro.pinarDerivadoPcm({ hash: f.hash, sampleRate: 48000 }, dono),
                    despinar: (f, dono) => registro.despinarDerivadoPcm({ hash: f.hash, sampleRate: 48000 }, dono),
                    bytesPinados: () => registro.obterResumoCachePcm().bytesPinados,
                    limiteBytes: registro.obterLimiteBytesTrabalhoPcm(),
                };
                const renderizador = criarRenderizador({ fontesPcm });

                const orcamento = estimarOrcamentoRender({
                    bytesPcmPinados: prep48.variante.bytesPcm + prep44M.variante.bytesPcm,
                    fontes: [
                        { quadros: frames16s, canais: 2 },
                        { quadros: prep44M.variante.convertedFrames, canais: 1 },
                    ],
                    quadrosSaida: frames16s,
                    canaisSaida: 2,
                    bytesWav: 44 + frames16s * 2 * 2,
                });

                const tRenderMix = performance.now();
                const resMix = await renderizador.renderizar({ projeto, inicioFrame: 0, fimFrame: frames16s, alvo: { tipo: 'mix' } });
                const msRenderMix = performance.now() - tRenderMix;
                if (!resMix.ok) throw new Error(`Render mix falhou: ${resMix.codigo} ${resMix.mensagem}`);
                const wavMix = resMix.gerarWav();
                if (!wavMix.ok) throw new Error(`WAV mix falhou: ${wavMix.codigo}`);
                const cabMix = lerCabecalhoWav(wavMix.bytes);

                // Conferir silêncio inicial (0..23950, margem para filtro de resampling do 44,1k em 24000)
                let maxSilencioInicial = 0;
                for (let i = 0; i < 23900; i += 1) {
                    const m = Math.max(Math.abs(resMix.canais[0][i]), Math.abs(resMix.canais[1][i]));
                    if (m > maxSilencioInicial) maxSilencioInicial = m;
                }
                const somaImpulso24kL = resMix.canais[0][24000];
                const impulso720kL = resMix.canais[0][720000];
                const impulso720kR = resMix.canais[1][720000];

                // Stems por pista (um por vez via callback aoConcluir)
                const tStems = performance.now();
                const alvos = alvosDeStemsPorPista(projeto, 0, frames16s);
                const stemsQuadros = [];
                const resStems = await renderizador.renderizarStems(
                    { projeto, inicioFrame: 0, fimFrame: frames16s, alvos },
                    (rStem) => {
                        const wavStem = rStem.gerarWav();
                        if (!wavStem.ok) throw new Error(`WAV stem falhou: ${wavStem.codigo}`);
                        const cabStem = lerCabecalhoWav(wavStem.bytes);
                        if (!cabStem.ok) throw new Error(`Cabeçalho WAV stem inválido`);
                        stemsQuadros.push(cabStem.quadros);
                    }
                );
                const msStems = performance.now() - tStems;

                const mem = /** @type {any} */ (performance).memory;
                return {
                    fixture48Bytes: wav48.bytes.byteLength,
                    fixture44MonoBytes: wav44Mono.bytes.byteLength,
                    fixture44EstereoBytes: wav44Estereo.bytes.byteLength,
                    dec48Ms: Math.round(msDec48),
                    dec44MonoMs: Math.round(msDec44M),
                    dec44EstereoMs: Math.round(msDec44E),
                    meta44Mono: {
                        originalSampleRate: prep44M.variante.originalSampleRate,
                        sampleRateProjeto: prep44M.variante.sampleRate,
                        originalFrames: prep44M.variante.originalFrames,
                        convertedFrames: prep44M.variante.convertedFrames,
                        pico1: pico44M_1,
                        pico2: pico44M_2,
                    },
                    meta44Estereo: {
                        originalSampleRate: prep44E.variante.originalSampleRate,
                        sampleRateProjeto: prep44E.variante.sampleRate,
                        channels: prep44E.variante.channels,
                        convertedFrames: prep44E.variante.convertedFrames,
                    },
                    orcamentoPcmMiB: orcamento.bytesTotal != null ? Number((orcamento.bytesTotal / (1024 ** 2)).toFixed(2)) : null,
                    renderMixMs: Math.round(msRenderMix),
                    wavMixBytes: wavMix.bytes.byteLength,
                    cabMix,
                    maxSilencioInicial,
                    somaImpulso24kL: Number(somaImpulso24kL.toFixed(4)),
                    impulso720kL: Number(impulso720kL.toFixed(4)),
                    impulso720kR: Number(impulso720kR.toFixed(4)),
                    stemsOk: resStems.ok,
                    stemsQuantidade: resStems.ok ? resStems.resumos.length : 0,
                    stemsQuadros,
                    renderStemsMs: Math.round(msStems),
                    jsHeapUsedMiB: mem ? Number((mem.usedJSHeapSize / (1024 ** 2)).toFixed(2)) : null,
                };
            });
            assert(res.cabMix.ok && res.cabMix.quadros === 768000 && res.cabMix.sampleRate === 48000 && res.cabMix.canais === 2, 'Cabeçalho WAV 48k/768000 inválido');
            assert(res.meta44Mono.originalSampleRate === 44100 && res.meta44Mono.sampleRateProjeto === 48000, 'Metadado 44,1 kHz não deve ser confundido com taxa do projeto 48 kHz');
            assert(res.meta44Mono.convertedFrames === 96000, `Conversão 44,1->48 kHz deveria gerar 96000 quadros, obteve ${res.meta44Mono.convertedFrames}`);
            assert(Math.abs(res.meta44Mono.pico1.desvio) <= 2 && Math.abs(res.meta44Mono.pico2.desvio) <= 2, 'Deriva excessiva na conversão 44,1->48 kHz');
            assert(res.maxSilencioInicial < 1e-4, `Silêncio inicial violado: ${res.maxSilencioInicial}`);
            assert(res.somaImpulso24kL > 0.7 && res.impulso720kL > 0.45 && res.impulso720kR > 0.2, 'Soma/posição de impulsos não preservada');
            assert(res.stemsOk && res.stemsQuantidade === 2 && res.stemsQuadros.every((q) => q === 768000), 'Stems devem ter exatamente 768.000 quadros');
            registrar('ST02/03/07/11', 'Fixture 48 kHz 16 s (768.000 quadros) + 44,1 kHz mono/estéreo + mix/stems WAV', true, performance.now() - t0, res);
        }

        // =========================================================================
        // CASO 4: Efeitos reais no OfflineAudioContext (ST10a/b): lowpass, highpass, echo + cauda
        // =========================================================================
        {
            const t0 = performance.now();
            const res = await page.evaluate(async () => {
                const { codificarWavPcm16 } = await import('/studio/wav.mjs');
                const { criarProjeto, criarFonte, criarPista, criarClipe } = await import('/studio/projeto.mjs');
                const { criarRegistroMidias } = await import('/studio/midias.js');
                const { criarDecodificadorStudio } = await import('/studio/decodificacao.js');
                const { criarRenderizador, POLITICAS_CAUDA } = await import('/studio/renderizador.js');

                const sr = 48000;
                const frames = 48000; // 1 s
                // Sinal 1: seno grave (200 Hz) + seno agudo (8000 Hz)
                const tom = new Float32Array(frames);
                for (let i = 0; i < frames; i += 1) {
                    tom[i] = 0.3 * Math.sin((2 * Math.PI * 200 * i) / sr) + 0.3 * Math.sin((2 * Math.PI * 8000 * i) / sr);
                }
                const wavTom = codificarWavPcm16({ canais: [tom, tom], sampleRate: sr });
                // Sinal 2: impulso único em 0,75 s (quadro 36000) para testar eco e cauda além de 1,0 s
                const imp = new Float32Array(frames);
                imp[36000] = 0.8;
                const wavImp = codificarWavPcm16({ canais: [imp, imp], sampleRate: sr });

                const registro = criarRegistroMidias();
                const rTom = await registro.registrarMidia({ bytes: wavTom.bytes, nome: 'tom-200-8000.wav', mimeType: 'audio/wav' });
                const rImp = await registro.registrarMidia({ bytes: wavImp.bytes, nome: 'impulso-echo.wav', mimeType: 'audio/wav' });
                const dec = criarDecodificadorStudio({ registroMidias: registro });
                await dec.prepararFonte({ hash: rTom.entrada.hash, sampleRateAlvo: sr });
                await dec.prepararFonte({ hash: rImp.entrada.hash, sampleRateAlvo: sr });

                const fontesPcm = {
                    obterPcm: (f) => registro.obterDerivadoPcm({ hash: f.hash, sampleRate: sr }),
                    pinar: (f, dono) => registro.pinarDerivadoPcm({ hash: f.hash, sampleRate: sr }, dono),
                    despinar: (f, dono) => registro.despinarDerivadoPcm({ hash: f.hash, sampleRate: sr }, dono),
                    bytesPinados: () => registro.obterResumoCachePcm().bytesPinados,
                    limiteBytes: registro.obterLimiteBytesTrabalhoPcm(),
                };
                const renderizador = criarRenderizador({ fontesPcm });

                const energiaFreq = (arr, freq) => {
                    let re = 0; let im = 0;
                    const n = arr.length;
                    const w = (2 * Math.PI * freq) / sr;
                    for (let i = 4800; i < n; i += 1) {
                        re += arr[i] * Math.cos(w * i);
                        im -= arr[i] * Math.sin(w * i);
                    }
                    return (2 * Math.hypot(re, im)) / (n - 4800);
                };

                const renderComEfeitos = async (hash, efeitos, politicaCauda = POLITICAS_CAUDA.CORTE_EXATO) => {
                    const fonte = criarFonte({
                        id: 'src_fx', name: 'fx.wav', hash, mimeType: 'audio/wav',
                        originalSampleRate: sr, channels: 2, originalFrames: frames, projectFrames: frames,
                    });
                    const pista = criarPista({ id: 'trk_fx', name: 'FX', effects: efeitos });
                    const clipe = criarClipe({ id: 'clp_fx', trackId: pista.id, sourceId: fonte.id, startFrame: 0, sourceOffsetFrames: 0, durationFrames: frames });
                    const projeto = criarProjeto({ id: 'prj_fx', name: 'FX', sampleRate: sr, sources: [fonte], tracks: [pista], clips: [clipe] });
                    const r = await renderizador.renderizar({ projeto, inicioFrame: 0, fimFrame: frames, alvo: { tipo: 'mix' }, politicaCauda });
                    if (!r.ok) throw new Error(`Render FX falhou: ${r.codigo} ${r.mensagem}`);
                    return r;
                };

                const dry = await renderComEfeitos(rTom.entrada.hash, []);
                const lp = await renderComEfeitos(rTom.entrada.hash, [{ id: 'fx_lp', tipo: 'lowpass', bypass: false, parametros: { frequency: 1000, Q: 0.7 } }]);
                const hp = await renderComEfeitos(rTom.entrada.hash, [{ id: 'fx_hp', tipo: 'highpass', bypass: false, parametros: { frequency: 3000, Q: 0.7 } }]);

                const echoEfeito = [{ id: 'fx_echo', tipo: 'echo', bypass: false, parametros: { delayTime: 0.25, feedback: 0.5, wet: 0.5, dry: 0.9, lowpass: 5200, stereoWidth: 0.5 } }];
                const echoCorte = await renderComEfeitos(rImp.entrada.hash, echoEfeito, POLITICAS_CAUDA.CORTE_EXATO);
                const echoCauda = await renderComEfeitos(rImp.entrada.hash, echoEfeito, POLITICAS_CAUDA.PRESERVAR_CAUDA);

                // Medir pico da cauda após o quadro 48000 (1,0 s): eco de 0,75 s + 0,25 s = 1,0 s (48000) e 1,25 s (60000)
                let picoCauda = 0;
                for (let i = 48000; i < echoCauda.canais[0].length; i += 1) {
                    const m = Math.max(Math.abs(echoCauda.canais[0][i]), Math.abs(echoCauda.canais[1][i]));
                    if (m > picoCauda) picoCauda = m;
                }

                const magDry200 = energiaFreq(dry.canais[0], 200);
                const magDry8000 = energiaFreq(dry.canais[0], 8000);
                const magLp200 = energiaFreq(lp.canais[0], 200);
                const magLp8000 = energiaFreq(lp.canais[0], 8000);
                const magHp200 = energiaFreq(hp.canais[0], 200);
                const magHp8000 = energiaFreq(hp.canais[0], 8000);

                return {
                    dry: { amp200Hz: Number(magDry200.toFixed(4)), amp8000Hz: Number(magDry8000.toFixed(4)) },
                    lowpass1k: { amp200Hz: Number(magLp200.toFixed(4)), amp8000Hz: Number(magLp8000.toFixed(4)) },
                    highpass3k: { amp200Hz: Number(magHp200.toFixed(4)), amp8000Hz: Number(magHp8000.toFixed(4)) },
                    echoCorteFrames: echoCorte.frames,
                    echoCaudaFrames: echoCauda.frames,
                    echoCaudaExtraFrames: echoCauda.caudaFrames,
                    echoCaudaPicoAposSelecao: Number(picoCauda.toFixed(4)),
                };
            });
            assert(res.lowpass1k.amp8000Hz < res.dry.amp8000Hz * 0.1 && res.lowpass1k.amp200Hz > res.dry.amp200Hz * 0.8, 'lowpass não atenuou 8 kHz preservando 200 Hz');
            assert(res.highpass3k.amp200Hz < res.dry.amp200Hz * 0.1 && res.highpass3k.amp8000Hz > res.dry.amp8000Hz * 0.8, 'highpass não atenuou 200 Hz preservando 8 kHz');
            assert(res.echoCorteFrames === 48000, 'corte-exato deve cortar exatamente em 48000 quadros');
            assert(res.echoCaudaFrames > 48000 && res.echoCaudaExtraFrames > 0 && res.echoCaudaPicoAposSelecao > 0.05, 'preservar-cauda deve estender saída e conter energia de eco');
            registrar('ST10a/b', 'Efeitos reais no OfflineAudioContext (lowpass, highpass, echo + cauda)', true, performance.now() - t0, res);
        }

        // =========================================================================
        // CASO 5: Fonte acima do orçamento (ST03b/ST05b) — recusa antes de alocar
        // =========================================================================
        {
            const t0 = performance.now();
            const res = await page.evaluate(async () => {
                const { criarRegistroMidias } = await import('/studio/midias.js');
                const { criarDecodificadorStudio, CODIGOS_ERRO_DECODIFICACAO } = await import('/studio/decodificacao.js');
                const { LIMITE_BYTES_ARQUIVO_DECODE, LIMITE_BYTES_TRABALHO_PCM, inspecionarMetadadosAudio, estimarOrcamentoDecode } = await import('/studio/recursos.mjs');

                // 5a: Blob WAV de 16 MiB (> 15 MiB)
                const bytesExcedente = 16 * 1024 * 1024;
                const cabecalho = new Uint8Array(44);
                const dv = new DataView(cabecalho.buffer);
                const setTag = (o, s) => { for (let i = 0; i < 4; i += 1) cabecalho[o + i] = s.charCodeAt(i); };
                setTag(0, 'RIFF'); dv.setUint32(4, bytesExcedente - 8, true); setTag(8, 'WAVE');
                setTag(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
                dv.setUint16(22, 2, true); dv.setUint32(24, 48000, true); dv.setUint32(28, 48000 * 4, true);
                dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
                setTag(36, 'data'); dv.setUint32(40, bytesExcedente - 44, true);
                const corpoZeros = new Uint8Array(bytesExcedente - 44);
                const blobGrande = new Blob([cabecalho, corpoZeros], { type: 'audio/wav' });

                const registro = criarRegistroMidias();
                const regGrande = await registro.registrarMidia({ blob: blobGrande, nome: 'trilha-16mib.wav', mimeType: 'audio/wav' });

                // Inspecionar só os primeiros 64 bytes do Blob de 16 MiB (metadados acessíveis sem ler/decodificar o arquivo inteiro)
                const prefixo64 = new Uint8Array(await blobGrande.slice(0, 64).arrayBuffer());
                const meta = inspecionarMetadadosAudio(prefixo64, { mimeType: 'audio/wav', nome: 'trilha-16mib.wav' });

                // 5b: Tentar decodificar com teto de trabalho PCM excedido (> 128 MiB) via estimativa + decode
                const orcamento60min = estimarOrcamentoDecode({
                    bytesArquivo: 10 * 1024 * 1024,
                    quadros: 48000 * 3600, // 60 min estéreo a 48 kHz -> ~1,38 GiB PCM
                    canais: 2,
                    sampleRate: 48000,
                    sampleRateAlvo: 48000,
                    mimeType: 'audio/mpeg',
                    limiteBytesArquivo: LIMITE_BYTES_ARQUIVO_DECODE,
                    limiteBytesTrabalho: LIMITE_BYTES_TRABALHO_PCM,
                });

                // 5c: Registrar entrada com tamanho > limite e provar recusa rápida no decodificador antes de ler/alocar
                const regMenor = criarRegistroMidias({ limiteBytesLeituraHash: 20 * 1024 * 1024 });
                const reg16 = await regMenor.registrarMidia({ blob: blobGrande, nome: 'trilha-16mib.wav', mimeType: 'audio/wav' });
                const dec = criarDecodificadorStudio({ registroMidias: regMenor, limiteBytesArquivo: LIMITE_BYTES_ARQUIVO_DECODE });
                let erroDecodeCodigo = null;
                try {
                    await dec.prepararFonte({ hash: reg16.entrada.hash, sampleRateAlvo: 48000 });
                } catch (e) {
                    erroDecodeCodigo = e?.codigo || e?.message || 'erro';
                }

                return {
                    limiteArquivoMiB: LIMITE_BYTES_ARQUIVO_DECODE / (1024 ** 2),
                    limitePcmMiB: LIMITE_BYTES_TRABALHO_PCM / (1024 ** 2),
                    arquivoTestadoMiB: bytesExcedente / (1024 ** 2),
                    registroPadraoStatus: regGrande.entrada.status,
                    registroPadraoMotivo: regGrande.entrada.motivoPendencia,
                    metadadosAcessiveis: Boolean(meta.declarados?.sampleRate === 48000 && meta.declarados?.channels === 2),
                    erroDecodeCodigo,
                    codigoEsperadoDecode: CODIGOS_ERRO_DECODIFICACAO.ARQUIVO_ACIMA_DO_LIMITE,
                    orcamento60minAdmitido: orcamento60min.admitido,
                    orcamento60minCodigo: orcamento60min.codigo,
                };
            });
            assert(res.registroPadraoStatus === 'pendente' && res.registroPadraoMotivo === 'LIMITE_LEITURA_HASH_EXCEDIDO', 'Registro padrão deve marcar >15 MiB como pendente');
            assert(res.metadadosAcessiveis, 'Metadados do cabeçalho devem permanecer acessíveis');
            assert(res.erroDecodeCodigo === res.codigoEsperadoDecode, `Decode deveria recusar com ARQUIVO_ACIMA_DO_LIMITE, obteve ${res.erroDecodeCodigo}`);
            assert(!res.orcamento60minAdmitido, 'Orçamento de 60 min PCM (>128 MiB) deve ser recusado antes de alocar');
            registrar('ST03b/05b', 'Fonte acima do orçamento (15 MiB / 128 MiB) recusada antes de alocar', true, performance.now() - t0, res);
        }

        // =========================================================================
        // CASO 6: IndexedDB real (jukebox-studio-v1): revisões 0->1->2, abort real,
        //         concorrência, reload, mídia ausente e religação por SHA-256 (ST04a/b/c)
        // =========================================================================
        let dadosProjetoSalvo = null;
        {
            const t0 = performance.now();
            // Fase 6a: salvar 0->1->2, abortar 2->3 no meio da tx real, concorrência 2->3
            dadosProjetoSalvo = await page.evaluate(async () => {
                const { codificarWavPcm16 } = await import('/studio/wav.mjs');
                const { criarProjeto, criarFonte, criarPista, criarClipe, criarEnvelopeExtensao } = await import('/studio/projeto.mjs');
                const { criarRegistroMidias } = await import('/studio/midias.js');
                const { criarBackendIndexedDB, criarRepositorioStudio, STORES_STUDIO, CODIGOS_ERRO_REPOSITORIO } = await import('/studio/repositorio.js');

                const sr = 48000;
                const frames = 24000; // 0,5 s
                const buf = new Float32Array(frames);
                buf[1200] = 0.6;
                const wav = codificarWavPcm16({ canais: [buf, buf], sampleRate: sr });
                if (!wav.ok) throw new Error('Falha WAV caso 6');

                const registro = criarRegistroMidias();
                const reg = await registro.registrarMidia({ bytes: wav.bytes, nome: 'tema-base.wav', mimeType: 'audio/wav' });
                const hashOriginal = reg.entrada.hash;

                const backendReal = criarBackendIndexedDB();
                let abortarProximaGravacao = false;
                const backendComGancho = {
                    abrir: () => backendReal.abrir(),
                    fechar: () => backendReal.fechar(),
                    executarTransacao: (stores, modo, executor) => backendReal.executarTransacao(stores, modo, async (tx) => {
                        if (!abortarProximaGravacao || !stores.includes(STORES_STUDIO.REVISIONS)) return executor(tx);
                        abortarProximaGravacao = false;
                        const txEnvolvida = {
                            ...tx,
                            async put(store, valor) {
                                const r = await tx.put(store, valor);
                                if (store === STORES_STUDIO.REVISIONS) {
                                    tx.abort();
                                }
                                return r;
                            },
                        };
                        return executor(txEnvolvida);
                    }),
                };

                const repo = criarRepositorioStudio({ armazenamento: backendComGancho });
                const fonte = criarFonte({
                    id: 'src_idb', name: 'tema-base.wav', hash: hashOriginal, mimeType: 'audio/wav',
                    originalSampleRate: sr, channels: 2, originalFrames: frames, projectFrames: frames,
                });
                const pista = criarPista({ id: 'trk_idb', name: 'Tema' });
                const clipe = criarClipe({ id: 'clp_idb', trackId: pista.id, sourceId: fonte.id, startFrame: 0, sourceOffsetFrames: 0, durationFrames: frames });
                const projeto0 = criarProjeto({
                    id: 'prj_idb_validacao', name: 'Projeto IDB Rev 0', sampleRate: sr,
                    sources: [fonte], tracks: [pista], clips: [clipe],
                    extensions: { 'in.notas': criarEnvelopeExtensao(1, { notas: [60, 64, 67] }) },
                });

                const s1 = await repo.salvar(projeto0, 0, { registroMidias: registro });
                const s2 = await repo.salvar({ ...s1.projeto, name: 'Projeto IDB Rev 2' }, 1, { registroMidias: registro });

                // Abort real no meio da transação IDB (após gravar em revisions, antes de atualizar projects)
                abortarProximaGravacao = true;
                let abortFalhou = false;
                try {
                    await repo.salvar({ ...s2.projeto, name: 'Projeto IDB Abortado' }, 2, { registroMidias: registro });
                } catch {
                    abortFalhou = true;
                }
                const aposAbort = await repo.abrir('prj_idb_validacao');
                const revisoesAposAbort = await repo.listarRevisoes('prj_idb_validacao');

                // Duas gravações concorrentes a partir da revisão 2
                const [cA, cB] = await Promise.allSettled([
                    repo.salvar({ ...s2.projeto, name: 'Concorrente A' }, 2, { registroMidias: registro }),
                    repo.salvar({ ...s2.projeto, name: 'Concorrente B' }, 2, { registroMidias: registro }),
                ]);
                const vencedores = [cA, cB].filter((r) => r.status === 'fulfilled');
                const rejeitados = [cA, cB].filter((r) => r.status === 'rejected');
                const codigoConflito = rejeitados[0]?.status === 'rejected' ? rejeitados[0].reason?.codigo : null;

                repo.fechar();
                return {
                    projectId: 'prj_idb_validacao',
                    hashOriginal,
                    wavBytesBase64: btoa(String.fromCharCode(...wav.bytes.slice(0, 0))), // não usado; reconstruímos ou passamos array
                    wavBytesArray: Array.from(wav.bytes),
                    rev1: s1.revisao,
                    rev2: s2.revisao,
                    abortFalhou,
                    revisaoAposAbort: aposAbort?.ponteiro?.revision ?? null,
                    nomeAposAbort: aposAbort?.projeto?.name ?? null,
                    totalRevisoesAposAbort: revisoesAposAbort.length,
                    vencedores: vencedores.length,
                    rejeitados: rejeitados.length,
                    codigoConflito,
                    codigoEsperadoConflito: CODIGOS_ERRO_REPOSITORIO.CONFLITO_REVISAO,
                    revisaoFinal: vencedores[0]?.status === 'fulfilled' ? vencedores[0].value.revisao : null,
                };
            });

            assert(dadosProjetoSalvo.rev1 === 1 && dadosProjetoSalvo.rev2 === 2, 'Revisões 0->1->2 falharam');
            assert(
                dadosProjetoSalvo.abortFalhou && dadosProjetoSalvo.revisaoAposAbort === 2 && dadosProjetoSalvo.totalRevisoesAposAbort === 2,
                `Abort no meio da tx IDB não manteve ponteiro/revisões íntegros: ${JSON.stringify({
                    abortFalhou: dadosProjetoSalvo.abortFalhou,
                    revisaoAposAbort: dadosProjetoSalvo.revisaoAposAbort,
                    totalRevisoesAposAbort: dadosProjetoSalvo.totalRevisoesAposAbort,
                    nomeAposAbort: dadosProjetoSalvo.nomeAposAbort,
                })}`
            );
            assert(dadosProjetoSalvo.vencedores === 1 && dadosProjetoSalvo.rejeitados === 1 && dadosProjetoSalvo.codigoConflito === dadosProjetoSalvo.codigoEsperadoConflito, 'Concorrência deveria ter 1 vencedor e 1 CONFLITO_REVISAO');

            // Fase 6b: recarregar página inteira, abrir do IndexedDB real, simular blob ausente e religar por SHA-256
            await page.reload({ waitUntil: 'domcontentloaded' });
            const resPosReload = await page.evaluate(async ({ projectId, hashOriginal, wavBytesArray }) => {
                const { criarRepositorioStudio } = await import('/studio/repositorio.js');
                const { abrirProjetoComDiagnostico, religarFonteNoProjeto } = await import('/studio/recuperacao.js');
                const { criarRegistroMidias, CODIGOS_RELIGACAO } = await import('/studio/midias.js');

                const repo = criarRepositorioStudio();
                const aberto1 = await abrirProjetoComDiagnostico(repo, projectId);

                // Simular blob ausente removendo a mídia do IndexedDB
                await repo.removerMidia(hashOriginal);
                const abertoParcial = await abrirProjetoComDiagnostico(repo, projectId);

                // Tentar religar com candidato ERRADO (mesmo nome, 1 byte alterado)
                const bytesOriginais = new Uint8Array(wavBytesArray);
                const bytesErrados = new Uint8Array(bytesOriginais);
                bytesErrados[bytesErrados.length - 1] ^= 0xff;
                const registro = criarRegistroMidias();
                const religErrada = await religarFonteNoProjeto({
                    projeto: abertoParcial.projeto,
                    sourceId: 'src_idb',
                    arquivoOuBytes: bytesErrados,
                    nome: 'tema-base.wav',
                    mimeType: 'audio/wav',
                    registroMidias: registro,
                    repositorio: repo,
                });

                // Religar com bytes EXATOS (outro nome de arquivo)
                const religCerta = await religarFonteNoProjeto({
                    projeto: abertoParcial.projeto,
                    sourceId: 'src_idb',
                    arquivoOuBytes: bytesOriginais,
                    nome: 'copia-renomeada.wav',
                    mimeType: 'audio/wav',
                    registroMidias: registro,
                    repositorio: repo,
                });

                const abertoRecuperado = await abrirProjetoComDiagnostico(repo, projectId);
                repo.fechar();
                return {
                    revisaoPosReload: aberto1.ponteiro.revision,
                    aberturaParcialAntes: aberto1.aberturaParcial,
                    aberturaParcialAposRemocao: abertoParcial.aberturaParcial,
                    fontesAusentesAposRemocao: abertoParcial.fontesAusentes.length,
                    renderBloqueadoAposRemocao: abertoParcial.prontidaoRender.bloqueado,
                    religErradaOk: religErrada.ok,
                    religErradaCodigo: religErrada.ok ? null : religErrada.codigo,
                    codigoEsperadoHash: CODIGOS_RELIGACAO.HASH_INCOMPATIVEL,
                    religCertaOk: religCerta.ok,
                    prontoAposReligacao: abertoRecuperado.prontidaoRender.pronto && !abertoRecuperado.aberturaParcial,
                };
            }, {
                projectId: dadosProjetoSalvo.projectId,
                hashOriginal: dadosProjetoSalvo.hashOriginal,
                wavBytesArray: dadosProjetoSalvo.wavBytesArray,
            });

            assert(resPosReload.revisaoPosReload === 3 && !resPosReload.aberturaParcialAntes, 'Projeto não reabriu na revisão 3 após reload');
            assert(resPosReload.aberturaParcialAposRemocao && resPosReload.fontesAusentesAposRemocao === 1 && resPosReload.renderBloqueadoAposRemocao, 'Blob ausente deveria acionar abertura parcial e bloquear render');
            assert(!resPosReload.religErradaOk && resPosReload.religErradaCodigo === resPosReload.codigoEsperadoHash, 'Religação com hash diferente (mesmo nome) deveria falhar com HASH_INCOMPATIVEL');
            assert(resPosReload.religCertaOk && resPosReload.prontoAposReligacao, 'Religação com SHA-256 exato deveria recuperar o projeto');

            registrar('ST04a/b/c', 'IndexedDB real: revisões, abort de tx, concorrência, reload e religação SHA-256', true, performance.now() - t0, {
                revisoes: '0->1->2->3',
                abortIntegro: dadosProjetoSalvo.revisaoAposAbort === 2,
                conflitoConcorrencia: dadosProjetoSalvo.codigoConflito,
                ...resPosReload,
            });
        }

        // =========================================================================
        // CASO 7: Publicação WAV na biblioteca e reinício sem Studio aberto (ST12a/b)
        // =========================================================================
        {
            const t0 = performance.now();
            const pubAntes = await page.evaluate(async () => {
                const { codificarWavPcm16 } = await import('/studio/wav.mjs');
                const { criarProjeto, criarFonte, criarPista, criarClipe } = await import('/studio/projeto.mjs');
                const { criarRegistroMidias } = await import('/studio/midias.js');
                const { criarDecodificadorStudio } = await import('/studio/decodificacao.js');
                const { criarRenderizador } = await import('/studio/renderizador.js');
                const { obterCatalogoPublicado } = await import('/studio/catalogo-boot.js');

                const sr = 48000;
                const frames = 24000;
                const buf = new Float32Array(frames);
                for (let i = 0; i < frames; i += 1) buf[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sr);
                const wav = codificarWavPcm16({ canais: [buf, buf], sampleRate: sr });
                if (!wav.ok) throw new Error('Falha WAV publicação');

                const registro = criarRegistroMidias();
                const reg = await registro.registrarMidia({ bytes: wav.bytes, nome: 'pub-base.wav', mimeType: 'audio/wav' });
                const dec = criarDecodificadorStudio({ registroMidias: registro });
                await dec.prepararFonte({ hash: reg.entrada.hash, sampleRateAlvo: sr });

                const fonte = criarFonte({
                    id: 'src_pub', name: 'pub-base.wav', hash: reg.entrada.hash, mimeType: 'audio/wav',
                    originalSampleRate: sr, channels: 2, originalFrames: frames, projectFrames: frames,
                });
                const pista = criarPista({ id: 'trk_pub', name: 'Pub' });
                const clipe = criarClipe({ id: 'clp_pub', trackId: pista.id, sourceId: fonte.id, startFrame: 0, sourceOffsetFrames: 0, durationFrames: frames });
                const projeto = criarProjeto({ id: 'prj_pub', name: 'Pub', sampleRate: sr, sources: [fonte], tracks: [pista], clips: [clipe] });

                const fontesPcm = {
                    obterPcm: (f) => registro.obterDerivadoPcm({ hash: f.hash, sampleRate: sr }),
                    pinar: (f, dono) => registro.pinarDerivadoPcm({ hash: f.hash, sampleRate: sr }, dono),
                    despinar: (f, dono) => registro.despinarDerivadoPcm({ hash: f.hash, sampleRate: sr }, dono),
                    bytesPinados: () => registro.obterResumoCachePcm().bytesPinados,
                    limiteBytes: registro.obterLimiteBytesTrabalhoPcm(),
                };
                const renderizador = criarRenderizador({ fontesPcm });
                const render = await renderizador.renderizar({ projeto, inicioFrame: 0, fimFrame: frames, alvo: { tipo: 'mix' } });
                if (!render.ok) throw new Error('Render para publicação falhou');

                const { integracao } = await obterCatalogoPublicado();
                const res = await integracao.publicarEIntegrar({
                    render,
                    projectId: projeto.id,
                    projectRevision: 1,
                    nome: 'Tema Validacao Studio',
                    destino: 'faixa',
                });
                return {
                    ok: res.ok,
                    integrada: res.integrada,
                    publicacaoId: res.manifesto?.publicacaoId ?? null,
                    versao: res.manifesto?.versao ?? null,
                    bytes: res.manifesto?.bytes ?? null,
                };
            });
            assert(pubAntes.ok && pubAntes.integrada && pubAntes.publicacaoId, 'Publicação e integração na biblioteca falhou');

            // Recarregar página inteira SEM abrir o Studio e SEM server.js
            await page.reload({ waitUntil: 'domcontentloaded' });
            const pubDepois = await page.evaluate(async ({ publicacaoId }) => {
                const { iniciarCatalogoPublicado } = await import('/studio/catalogo-boot.js');
                const { getAllSongStates } = await import('/song-state.mjs');
                const { lerCabecalhoWav } = await import('/studio/publicacao.js');

                const boot = await iniciarCatalogoPublicado();
                if (boot.ignorado) return { ignorado: true };
                const midias = await boot.catalogo.midias;
                const faixa = getAllSongStates().find((s) => s?.publicacao?.publicacaoId === publicacaoId) || null;
                const resolvida = await boot.servico.resolver({ publicacaoId, versao: 1, comUrl: false, verificarHash: true });
                let cab = null;
                if (resolvida.ok && resolvida.blob) {
                    cab = lerCabecalhoWav(new Uint8Array(await resolvida.blob.arrayBuffer()));
                }
                return {
                    ignorado: false,
                    studioAberto: document.documentElement.dataset.superficie === 'studio',
                    registradas: boot.catalogo.registradas,
                    midiasProntas: midias.prontas,
                    faixaEncontradaNoPlayer: Boolean(faixa),
                    faixaPronta: Boolean(faixa?.publicacao?.pronta),
                    hashVerificadoOk: resolvida.ok,
                    cabecalhoWav: cab,
                };
            }, { publicacaoId: pubAntes.publicacaoId });

            assert(!pubDepois.ignorado && !pubDepois.studioAberto, 'Catálogo publicado deve carregar após reinício com Studio fechado');
            assert(pubDepois.faixaEncontradaNoPlayer && pubDepois.faixaPronta, 'Faixa publicada deve estar pronta no player após reload');
            assert(pubDepois.hashVerificadoOk && pubDepois.cabecalhoWav?.ok && pubDepois.cabecalhoWav.quadros === 24000, 'WAV publicado deve passar verificação de hash e cabeçalho');
            registrar('ST12a/b', 'Publicação WAV na biblioteca e reinício sem Studio aberto (100% estático)', true, performance.now() - t0, {
                antes: pubAntes,
                depoisReload: pubDepois,
            });
        }

        // =========================================================================
        // CASO 9: Painel "Stems sincronizados" (IN03b): 3 stems WAV em memória, importar, medir deriva,
        // aceitar/recusar, solo/mudo privados e desfazer em um passo
        // =========================================================================
        {
            const t0 = performance.now();
            await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
            const r9 = await page.evaluate(async () => {
                const { codificarWavPcm16 } = await import('/studio/wav.mjs');
                const { criarProjeto, criarMarcador } = await import('/studio/projeto.mjs');
                const { criarRegistroMidias } = await import('/studio/midias.js');
                const { criarDecodificadorStudio } = await import('/studio/decodificacao.js');
                const { criarSessaoEdicao } = await import('/studio/gestos.mjs');
                const { montarPainelStems } = await import('/studio/instrumentos/comparacao.js');
                const { lerExtensaoInstrumentos } = await import('/studio/instrumentos/documento.mjs');

                const sr = 48000;
                const n = 480000; // 10 s: a janela padrão de medição (3 s) separa o início do fim
                const wavCom = (cliques) => {
                    const x = new Float32Array(n);
                    for (const p of cliques) x[p] = 0.9;
                    const w = codificarWavPcm16({ canais: [x], sampleRate: sr });
                    if (!w.ok) throw new Error('WAV');
                    return new File([w.bytes], 'x.wav', { type: 'audio/wav' });
                };
                const nomear = (f, nome) => new File([f], nome, { type: 'audio/wav' });
                const ref = nomear(wavCom([1000, n - 2000]), 'ref.wav');
                const bom = nomear(wavCom([1005, n - 2000 + 5]), 'bom.wav');
                const torto = nomear(wavCom([1005, n - 2000 + 9]), 'torto.wav');

                const esperar = async (fn, ms = 10000) => {
                    const fim = performance.now() + ms;
                    while (performance.now() < fim) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); }
                    throw new Error('timeout: ' + fn.toString().slice(0, 80));
                };
                const registro = criarRegistroMidias();
                const decodificador = criarDecodificadorStudio({ registroMidias: registro });
                let doc = criarProjeto({ id: 'prj9', sampleRate: sr, markers: [criarMarcador({ id: 'm', frame: 100 })] });
                const sessao = criarSessaoEdicao({ obterDocumento: () => doc, registrar: (d) => { doc = d; return true; } });
                const host = document.createElement('div');
                document.body.appendChild(host);
                const ctl = new AbortController();
                const solo = { ids: new Set(), aoMudar: () => {} };
                const mudo = { ids: new Set(), aoMudar: () => {} };
                const mensagens = [];
                let painel;
                painel = montarPainelStems({
                    host, projeto: doc, sessao, editavel: () => true, solo, mudo,
                    registrarArquivo: async (arquivo, signal) => {
                        const reg = await registro.registrarMidia({ nome: arquivo.name, mimeType: arquivo.type, blob: arquivo, tamanhoBytes: arquivo.size }, { signal });
                        return { hash: reg.entrada.hash, nome: reg.entrada.nome, mimeType: reg.entrada.mimeType };
                    },
                    prepararStem: async (hash, taxa, signal) => {
                        const r = await decodificador.prepararFonte({ hash, sampleRateAlvo: taxa, signal });
                        return { originalSampleRate: r.variante.originalSampleRate, channels: r.variante.channels, originalFrames: r.variante.originalFrames, canais: r.variante.canais };
                    },
                    mensagem: (t, erro) => mensagens.push({ t, erro: Boolean(erro) }),
                    aoEditar: (d) => painel.atualizarProjeto(d),
                    signal: ctl.signal,
                });
                const q = (sel) => host.querySelector(sel);
                const dados = () => lerExtensaoInstrumentos(doc).dados;

                const dt = new DataTransfer();
                for (const f of [ref, bom, torto]) dt.items.add(f);
                const entrada = q('[data-studio-stems="arquivos"]');
                entrada.files = dt.files;
                entrada.dispatchEvent(new Event('change'));
                await esperar(() => host.querySelectorAll('.studio__stems-item').length === 3 && !q('[data-studio-stems="importar"]').disabled);
                q('[data-studio-stems="importar"]').click();
                await esperar(() => doc.tracks.length === 3);
                const aposImportar = { pistas: doc.tracks.length, clipes: doc.clips.length, fontes: doc.sources.length, grupos: doc.groups.length, membros: dados().groups[0].members.length, historico: sessao.podeDesfazer ? sessao.podeDesfazer() : null };

                const botaoAceitar = () => q('[data-studio-stems="aceitar"]');
                const antesMedir = { aceitarDesabilitado: botaoAceitar().disabled, motivo: q('.studio__stems-motivo').textContent };
                q('[data-studio-stems="medir"]').click();
                await esperar(() => host.querySelectorAll('.studio__stems-deriva').length === 2);
                const derivas = [...host.querySelectorAll('.studio__stems-deriva')].map((p) => p.textContent);
                const depoisMedir = { aceitarDesabilitado: botaoAceitar().disabled, motivo: q('.studio__stems-motivo').textContent, describedby: botaoAceitar().getAttribute('aria-describedby') };

                // solo/mudo privados não tocam o documento
                const antesDoc = JSON.stringify(doc);
                const soloBox = host.querySelectorAll('[data-studio-stems-membro] input[type=checkbox]')[0];
                soloBox.checked = true; soloBox.dispatchEvent(new Event('change'));
                const mudoBox = host.querySelectorAll('[data-studio-stems-membro] input[type=checkbox]')[1];
                mudoBox.checked = true; mudoBox.dispatchEvent(new Event('change'));
                const privados = { solo: solo.ids.size, mudo: mudo.ids.size, docIntacto: JSON.stringify(doc) === antesDoc };

                // remover o membro torto (último) habilita a aceitação; aceitar grava acceptance
                const itens = [...host.querySelectorAll('[data-studio-stems-membro]')];
                const tortoItem = itens[2];
                tortoItem.querySelector('[data-studio-stems="remover"]').click();
                await esperar(() => doc.tracks.length === 2);
                await esperar(() => !botaoAceitar().disabled);
                botaoAceitar().click();
                await esperar(() => dados().groups[0].acceptance);
                const aceito = dados().groups[0].acceptance;

                // deslocar um quadro remove a aceitação
                const bomItem = host.querySelectorAll('[data-studio-stems-membro]')[1];
                const delta = bomItem.querySelector('input[type=number]');
                delta.value = '2';
                bomItem.querySelector('[data-studio-stems="deslocar"]').click();
                await esperar(() => !dados().groups[0].acceptance);

                // desfazer: deslocar, aceitar, remover, importar -> projeto vazio de novo
                let desfeitos = 0;
                while (sessao.podeDesfazer()) { sessao.desfazer(); desfeitos += 1; if (desfeitos > 10) break; }
                const final = { pistas: doc.tracks.length, clipes: doc.clips.length, fontes: doc.sources.length, grupos: doc.groups.length, extensao: lerExtensaoInstrumentos(doc).estado, desfeitos };

                ctl.abort();
                host.remove();
                return { aposImportar, antesMedir, derivas, depoisMedir, privados, aceito, final, mensagensErro: mensagens.filter((m) => m.erro).map((m) => m.t) };
            });
            // Montagem real no editor: abrir o Studio com um projeto JSON deve incluir o painel dentro da timeline.
            const montagem9 = await page.evaluate(async () => {
                const { abrirStudio, fecharStudio } = await import('/studio/editor.js');
                const { criarProjeto } = await import('/studio/projeto.mjs');
                abrirStudio();
                const entrada = await new Promise((resolve, reject) => {
                    const fim = performance.now() + 8000;
                    const tick = () => {
                        const e = document.querySelector('[data-studio-entrada="projeto-json"]');
                        if (e) resolve(e); else if (performance.now() > fim) reject(new Error('sem input de projeto')); else setTimeout(tick, 25);
                    };
                    tick();
                });
                const dt = new DataTransfer();
                dt.items.add(new File([JSON.stringify(criarProjeto({ id: 'prj_montagem', sampleRate: 48000 }))], 'p.json', { type: 'application/json' }));
                entrada.files = dt.files;
                entrada.dispatchEvent(new Event('change'));
                const fim = performance.now() + 8000;
                let raiz = null;
                while (performance.now() < fim && !raiz) { raiz = document.querySelector('#studio-host [data-studio-stems="raiz"]'); if (!raiz) await new Promise((r) => setTimeout(r, 25)); }
                const resultado = { painel: Boolean(raiz), botaoAdicionar: Boolean(document.querySelector('#studio-host [data-studio-stems="adicionar"]')), titulo: raiz?.getAttribute('aria-label') ?? null };
                fecharStudio();
                return resultado;
            });
            assert(montagem9.painel && montagem9.botaoAdicionar, `O painel de stems deve montar dentro da timeline do editor: ${JSON.stringify(montagem9)}`);
            assert(r9.aposImportar.pistas === 3 && r9.aposImportar.clipes === 3 && r9.aposImportar.fontes === 3 && r9.aposImportar.grupos === 1 && r9.aposImportar.membros === 3, `Importação de stems inesperada: ${JSON.stringify(r9.aposImportar)}`);
            assert(r9.antesMedir.aceitarDesabilitado && /medição/i.test(r9.antesMedir.motivo), 'Aceitar deve estar desabilitado com motivo antes de medir');
            assert(r9.derivas.some((t) => /deriva de 0 quadros/.test(t)) && r9.derivas.some((t) => /deriva de 4 quadros .*acima/.test(t)), `Derivas medidas inesperadas: ${JSON.stringify(r9.derivas)}`);
            assert(r9.depoisMedir.aceitarDesabilitado && /excede/.test(r9.depoisMedir.motivo) && r9.depoisMedir.describedby, 'Aceitar deve ser recusado com motivo quando a deriva excede a tolerância');
            assert(r9.privados.solo === 1 && r9.privados.mudo === 1 && r9.privados.docIntacto, 'Solo/mudo privados não podem alterar o documento');
            assert(r9.aceito && r9.aceito.toleranceFrames === 1, 'Aceitação deve ser gravada após remover o stem fora da tolerância');
            assert(r9.final.pistas === 0 && r9.final.clipes === 0 && r9.final.fontes === 0 && r9.final.grupos === 0 && r9.final.extensao === 'ausente', `Desfazer deve restaurar o projeto vazio: ${JSON.stringify(r9.final)}`);
            registrar('IN03b', 'Painel de stems sincronizados: importar, medir deriva, recusar/aceitar, solo/mudo privados, desfazer e montagem no editor', true, performance.now() - t0, { ...r9, montagem9 });
        }

        // =========================================================================
        // CASO 10: Piano roll (IN11b): desenhar/mover por mouse e por teclado (mesmos comandos), desfazer,
        // edição numérica com erro do domínio, bruta somente leitura, exportação bloqueada/simplificada,
        // escuta privada (nota, frase) sem voz sobrando ao cancelar, salvar/reabrir com a vista e montagem no editor
        // =========================================================================
        {
            const t0 = performance.now();
            const viewportAnterior = page.viewportSize();
            await page.setViewportSize({ width: 1400, height: 1100 });
            await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
            await page.evaluate(async () => {
                const link = document.createElement('link');
                link.rel = 'stylesheet';
                link.href = '/studio/studio.css';
                document.head.appendChild(link);
                await new Promise((r) => { link.onload = r; link.onerror = r; });
                const { criarProjeto } = await import('/studio/projeto.mjs');
                const { criarSessaoEdicao } = await import('/studio/gestos.mjs');
                const { montarTimeline } = await import('/studio/timeline.js');
                const { montarPianoRoll } = await import('/studio/instrumentos/piano-roll.js');
                const { criarEscutaPrivada } = await import('/studio/escuta.js');
                const { criarEnvelopeInstrumentos } = await import('/studio/instrumentos/documento.mjs');
                const doc0 = criarProjeto({ id: 'prj_in11b', name: 'Piano roll', sampleRate: 48000 });
                doc0.extensions.instrumentos = criarEnvelopeInstrumentos({
                    groups: [], takes: [], recipes: [],
                    scores: [{ id: 'bruta', revision: 1, sampleRate: 48000, origin: 'inferida', controls: [], notes: [
                        { id: 'b1', startFrame: 24000, durationFrames: 24000, pitch: 60, velocity: 90, channel: 0, origin: 'inferida', confidence: 0.42 },
                        { id: 'b2', startFrame: 48000, durationFrames: 24000, pitch: 64, velocity: 80, channel: 0, origin: 'inferida' },
                    ] }],
                });
                let doc = doc0;
                const sessao = criarSessaoEdicao({ obterDocumento: () => doc, registrar: (d) => { doc = d; return true; } });
                localStorage.removeItem('jukebox-studio-piano-roll:prj_in11b');
                localStorage.removeItem('jukebox-studio-vista:prj_in11b');
                const escuta = criarEscutaPrivada();
                const downloads = [];
                const host = document.createElement('div');
                host.className = 'studio';
                host.id = 'in11b-host';
                document.body.appendChild(host);
                const montar = (projeto) => {
                    const ctl = new AbortController();
                    let pr = null;
                    host.textContent = '';
                    const corpo = document.createElement('div');
                    corpo.style.cssText = 'display:flex;flex:1 1 auto;min-height:0;padding:8px';
                    host.appendChild(corpo);
                    const tl = montarTimeline({
                        host: corpo, projeto, signal: ctl.signal, sessao, armazenamento: localStorage,
                        painelPianoRoll: (args) => (pr = montarPianoRoll({ ...args, escuta, baixar: (bytes, nome) => downloads.push({ nome, bytes: bytes.length }) })),
                    });
                    return { ctl, tl, pr: () => pr };
                };
                window.__in11b = { doc: () => doc, setDoc: (d) => { doc = d; }, sessao, escuta, downloads, montar, m: montar(doc) };
            });
            const q = (sel) => `#in11b-host ${sel}`;
            const estado = () => page.evaluate(() => window.__in11b.m.pr().obterEstado());
            const notas = (id) => page.evaluate(async (id) => {
                const { lerExtensaoInstrumentos } = await import('/studio/instrumentos/documento.mjs');
                const l = lerExtensaoInstrumentos(window.__in11b.doc());
                const s = l.estado === 'suportada' ? l.dados.scores.find((p) => p.id === (id ?? window.__in11b.m.pr().obterEstado().scoreId)) : null;
                return s ? s.notes.map((n) => ({ ...n })).sort((a, b) => a.startFrame - b.startFrame || a.pitch - b.pitch) : null;
            }, id);
            const ponto = async (frame, pitch) => {
                const caixa = await page.$eval(q('[data-studio-pr="notas"]'), (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top }; });
                const p = await page.evaluate(({ frame, pitch }) => ({ x: window.__in11b.m.pr().xDoQuadro(frame), y: window.__in11b.m.pr().yDaAltura(pitch) }), { frame, pitch });
                return { x: caixa.x + p.x, y: caixa.y + p.y };
            };
            const arrastar = async (a, b) => {
                await page.mouse.move(a.x, a.y);
                await page.mouse.down();
                await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 3 });
                await page.mouse.move(b.x, b.y, { steps: 3 });
                await page.mouse.up();
            };

            // Abrir o painel e fixar o zoom em 8 s visíveis a partir do início (a mesma vista da timeline).
            await page.evaluate(() => {
                const det = document.querySelector('#in11b-host .studio__pr-painel');
                det.open = true;
                det.dispatchEvent(new Event('toggle'));
                const z = document.querySelector('#in11b-host [data-studio-tl="zoom"]');
                const larg = window.__in11b.m.tl.obterEstado().larguraPx;
                z.value = String(Math.round((8 * 48000) / larg));
                z.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            });
            await page.waitForTimeout(120);
            await page.click(q('[data-studio-tl="inicio"]'));
            await page.waitForTimeout(120);
            const sincronia = await page.evaluate(() => {
                const tl = window.__in11b.m.tl;
                const regua = document.querySelector('#in11b-host .studio__tl-regua').getBoundingClientRect();
                const notasCv = document.querySelector('#in11b-host [data-studio-pr="notas"]').getBoundingClientRect();
                return { qpp: tl.obterEstado().vista.quadrosPorPixel, xTl: regua.left + tl.quadroParaPixel(96000), xPr: notasCv.left + window.__in11b.m.pr().xDoQuadro(96000), larguraRegua: regua.width, larguraPr: notasCv.width };
            });

            // Bruta: somente leitura com aviso e oferta de revisão; seta não edita.
            const brutaInicial = await estado();
            await page.focus(q('[data-studio-pr="notas"]'));
            const avisoBruta = await page.$eval(q('[data-studio-pr="aviso"]'), (e) => ({ visivel: !e.hidden, texto: e.textContent, temBotao: Boolean(e.querySelector('[data-studio-pr="revisao-aviso"]')) }));

            // Nova partitura vazia (Lápis por padrão).
            await page.click(q('[data-studio-pr="nova"]'));
            const aposNova = await estado();
            // Desenhar por arrasto: 1 s a 2 s na altura 72.
            await arrastar(await ponto(48000, 72), await ponto(96000, 72));
            const desenhada = await notas();
            // Mover por mouse: +0,5 s e um semitom acima.
            await arrastar(await ponto(72000, 72), await ponto(96000, 73));
            const movida = await notas();
            // Teclado: ↑ (um semitom), Shift+↑ (oitava), → (um passo fino), Alt+→ (alonga um passo fino), + (velocidade).
            await page.focus(q('[data-studio-pr="notas"]'));
            await page.keyboard.press('ArrowUp');
            const aposCima = await notas();
            await page.keyboard.press('Shift+ArrowDown');
            await page.keyboard.press('ArrowRight');
            await page.keyboard.press('Alt+ArrowRight');
            await page.keyboard.press('+');
            const aposTeclas = await notas();
            const passos = await page.evaluate(async () => {
                const { passosDaGrade } = await import('/studio/instrumentos/piano-roll-geometria.mjs');
                return passosDaGrade(window.__in11b.m.tl.obterEstado().vista.quadrosPorPixel, 48000);
            });
            // Redimensionar pela borda direita (+0,25 s) e duplicar (Ctrl+D), apagar (Delete).
            const n0 = aposTeclas[0];
            const borda = await ponto(n0.startFrame + n0.durationFrames, n0.pitch);
            await arrastar({ x: borda.x - 2, y: borda.y }, { x: borda.x - 2 + 12000 / sincronia.qpp, y: borda.y });
            const redimensionada = await notas();
            await page.focus(q('[data-studio-pr="notas"]'));
            await page.keyboard.press('Control+d');
            const duplicadas = await notas();
            // Seleção por retângulo (Shift+arrasto) pega as duas; Delete apaga as duas num passo.
            const rA = await ponto(4800, 66);
            const rB = await ponto(360000, 58);
            await page.keyboard.down('Shift');
            await arrastar(rA, rB);
            await page.keyboard.up('Shift');
            const selRet = (await estado()).selecao.length;
            await page.focus(q('[data-studio-pr="notas"]'));
            await page.keyboard.press('Delete');
            const aposDelete = await notas();
            // Desfazer pela timeline (o mesmo histórico do Studio): volta as duas.
            await page.evaluate(() => window.__in11b.m.tl.desfazer());
            const aposDesfazer = await notas();

            // Escuta: clicar numa nota toca (voz ativa); Esc no meio do arrasto cancela sem aplicar e sem voz.
            const alvo = aposDesfazer[0];
            const pA = await ponto(alvo.startFrame + 6000, alvo.pitch);
            const docAntesEsc = await page.evaluate(() => JSON.stringify(window.__in11b.doc()));
            await page.mouse.move(pA.x, pA.y);
            await page.mouse.down();
            await page.mouse.move(pA.x + 30, pA.y - 30, { steps: 4 });
            let vozesDurante = 0;
            for (let i = 0; i < 40 && vozesDurante === 0; i += 1) { await page.waitForTimeout(25); vozesDurante = (await estado()).vozesAtivas; }
            const gestoDurante = (await estado()).gesto;
            await page.keyboard.press('Escape');
            const aposEsc = await estado();
            await page.mouse.up();
            const docIntactoEsc = await page.evaluate((antes) => JSON.stringify(window.__in11b.doc()) === antes, docAntesEsc);
            const studioAberto = await page.$(q('[data-studio-pr="raiz"]')) !== null;

            // Edição numérica: velocidade 200 é recusada pelo domínio no campo certo; C5 + 100 aplica num passo.
            await page.mouse.click(pA.x, pA.y);
            await page.fill(q('[data-studio-pr-campo="altura"]'), 'C5');
            await page.fill(q('[data-studio-pr-campo="velocidade"]'), '200');
            await page.click(q('[data-studio-pr="aplicar"]'));
            const erroNumerico = await page.evaluate(() => ({
                invalido: document.querySelector('#in11b-host [data-studio-pr-campo="velocidade"]').getAttribute('aria-invalid'),
                texto: document.querySelector('#in11b-host .studio__pr-form .studio__pr-form-erro').textContent,
            }));
            const docAposErro = await notas();
            await page.fill(q('[data-studio-pr-campo="velocidade"]'), '100');
            await page.click(q('[data-studio-pr="aplicar"]'));
            const aposNumerico = await notas();
            const confiancaTexto = await page.$eval(q('[data-studio-pr="confianca"]'), (e) => e.textContent);

            // Frase em loop: Ouvir toca a seleção; fechar o painel para todas as vozes.
            await page.check(q('[data-studio-pr="repetir"]'));
            await page.click(q('[data-studio-pr="ouvir"]'));
            let vozesFrase = 0;
            for (let i = 0; i < 40 && vozesFrase === 0; i += 1) { await page.waitForTimeout(25); vozesFrase = (await estado()).vozesAtivas; }
            const tocandoFrase = (await estado()).tocandoFrase;
            await page.evaluate(() => { const d = document.querySelector('#in11b-host .studio__pr-painel'); d.open = false; d.dispatchEvent(new Event('toggle')); });
            const aposFechar = await estado();
            await page.evaluate(() => { const d = document.querySelector('#in11b-host .studio__pr-painel'); d.open = true; d.dispatchEvent(new Event('toggle')); });

            // Exportação: notas aninhadas da mesma altura bloqueiam; "simplificar" exporta só depois da escolha explícita.
            await page.evaluate(async () => {
                const { aplicarComandosNotas, cmd } = await import('/studio/instrumentos/notas-comandos.mjs');
                const s = window.__in11b;
                const id = s.m.pr().obterEstado().scoreId;
                const r = aplicarComandosNotas(s.doc(), id, [cmd.adicionar([{ startFrame: 300000, durationFrames: 48000, pitch: 50, velocity: 90, channel: 0 }, { startFrame: 310000, durationFrames: 9600, pitch: 50, velocity: 90, channel: 0 }])]);
                s.sessao.executar(r.direta, 'Notas aninhadas');
                s.m.tl.atualizarProjeto(s.doc());
            });
            await page.click(q('[data-studio-pr="exportar"]'));
            const bloqueio = await page.evaluate(() => ({
                papel: document.querySelector('#in11b-host [data-studio-pr="aviso"]').getAttribute('role'),
                itens: [...document.querySelectorAll('#in11b-host [data-studio-pr="bloqueios"] li')].map((li) => li.textContent),
                downloads: window.__in11b.downloads.length,
            }));
            await page.click(q('[data-studio-pr="exportar-simplificar"]'));
            const exportado = await page.evaluate(() => window.__in11b.downloads.slice());

            // Bruta -> revisão manual editável; a bruta fica intacta.
            await page.selectOption(q('[data-studio-pr="partitura"]'), 'bruta');
            await page.focus(q('[data-studio-pr="notas"]'));
            await page.keyboard.press('Control+ArrowRight');
            await page.keyboard.press('ArrowUp');
            const msgBruta = await page.$eval(q('[data-studio-pr="status"]'), (e) => e.textContent);
            await page.click(q('[data-studio-pr="revisao"]'));
            const revisao = await estado();
            const notasRevisao = await notas();
            const notasBruta = await notas('bruta');

            // Vista: zoom vertical e partitura ativa persistem; salvar/reabrir conserva as correções.
            await page.click(q('[data-studio-pr="zoom-v-mais"]'));
            const vistaAntes = await estado();
            const reaberto = await page.evaluate(async () => {
                const { criarRepositorioStudio } = await import('/studio/repositorio.js');
                const s = window.__in11b;
                const repo = criarRepositorioStudio();
                const salvo = await repo.salvar(s.doc(), 0);
                const aberto = await repo.abrir('prj_in11b');
                repo.fechar();
                s.m.ctl.abort();
                s.setDoc(aberto.projeto);
                s.m = s.montar(aberto.projeto);
                await new Promise((r) => setTimeout(r, 150));
                return { revisao: salvo.revisao, igual: JSON.stringify(aberto.projeto.extensions.instrumentos) === JSON.stringify(s.doc().extensions.instrumentos) && JSON.stringify(aberto.projeto.extensions.instrumentos) === JSON.stringify(salvo.projeto.extensions.instrumentos), estado: s.m.pr().obterEstado() };
            });
            const notasReabertas = await notas(vistaAntes.scoreId);

            // Desmontar (como fechar o Studio) não deixa voz: tocar uma nota e abortar.
            await page.evaluate(() => { const b = document.querySelector('#in11b-host [data-studio-pr="teclado"]'); const r = b.getBoundingClientRect(); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.left + 10, clientY: r.top + r.height / 2 })); });
            let vozesTeclado = 0;
            for (let i = 0; i < 40 && vozesTeclado === 0; i += 1) { await page.waitForTimeout(25); vozesTeclado = await page.evaluate(() => window.__in11b.m.pr().obterEstado().vozesAtivas); }
            const vozesAposAbortar = await page.evaluate(() => { const pr = window.__in11b.m.pr(); window.__in11b.m.ctl.abort(); const v = pr.obterEstado().vozesAtivas; document.getElementById('in11b-host').remove(); return v; });

            // Montagem real no editor: o piano roll aparece dentro da timeline.
            const montagem10 = await page.evaluate(async () => {
                const { abrirStudio, fecharStudio } = await import('/studio/editor.js');
                const { criarProjeto } = await import('/studio/projeto.mjs');
                abrirStudio();
                const entrada = await new Promise((resolve, reject) => {
                    const fim = performance.now() + 8000;
                    const tick = () => { const e = document.querySelector('[data-studio-entrada="projeto-json"]'); if (e) resolve(e); else if (performance.now() > fim) reject(new Error('sem input')); else setTimeout(tick, 25); };
                    tick();
                });
                const dt = new DataTransfer();
                dt.items.add(new File([JSON.stringify(criarProjeto({ id: 'prj_montagem_pr', sampleRate: 48000 }))], 'p.json', { type: 'application/json' }));
                entrada.files = dt.files;
                entrada.dispatchEvent(new Event('change'));
                const fim = performance.now() + 8000;
                let raiz = null;
                while (performance.now() < fim && !raiz) { raiz = document.querySelector('#studio-host [data-studio-pr="raiz"]'); if (!raiz) await new Promise((r) => setTimeout(r, 25)); }
                const r = { piano: Boolean(raiz), dentroDaTimeline: Boolean(raiz?.closest('.studio__tl-centro')), nova: Boolean(document.querySelector('#studio-host [data-studio-pr="nova"]')) };
                fecharStudio({ forcar: true });
                return r;
            });

            const r10 = {
                sincronia, brutaInicial: brutaInicial.scoreId, avisoBruta, aposNova: aposNova.scoreId, desenhada, movida, aposCima: aposCima[0], aposTeclas: aposTeclas[0], passos,
                redimensionada: redimensionada[0], duplicadas: duplicadas.length, selRet, aposDelete: aposDelete.length, aposDesfazer: aposDesfazer.length,
                vozesDurante, gestoDurante, aposEsc: { gesto: aposEsc.gesto, vozes: aposEsc.vozesAtivas }, docIntactoEsc, studioAberto,
                erroNumerico, docAposErro: docAposErro[0], aposNumerico: aposNumerico[0], confiancaTexto, vozesFrase, tocandoFrase, aposFechar: { vozes: aposFechar.vozesAtivas, tocando: aposFechar.tocandoFrase },
                bloqueio, exportado, msgBruta, revisao: revisao.scoreId, notasRevisao: notasRevisao.length, brutaIntacta: notasBruta.every((n) => n.origin === 'inferida'),
                vistaAntes: vistaAntes.vistaAlturas, reaberto, notasReabertas: notasReabertas?.length, vozesTeclado, vozesAposAbortar, montagem10,
            };
            const d0 = r10.desenhada;
            assert(Math.abs(sincronia.xTl - sincronia.xPr) < 1.5 && Math.abs(sincronia.larguraRegua - sincronia.larguraPr) < 1.5, `Piano roll e timeline devem pôr o mesmo quadro no mesmo x: ${JSON.stringify(sincronia)}`);
            assert(r10.brutaInicial === 'bruta' && avisoBruta.visivel && avisoBruta.temBotao, `Bruta deve abrir somente leitura com oferta de revisão: ${JSON.stringify(avisoBruta)}`);
            assert(r10.aposNova && r10.aposNova !== 'bruta', 'Nova partitura deve ficar ativa');
            assert(d0.length === 1 && d0[0].pitch === 72 && Math.abs(d0[0].startFrame - 48000) <= sincronia.qpp && Math.abs(d0[0].durationFrames - 48000) <= 2 * sincronia.qpp && d0[0].origin === 'manual', `Desenho por arrasto inesperado: ${JSON.stringify(d0)}`);
            assert(movida.length === 1 && movida[0].pitch === 73 && Math.abs(movida[0].startFrame - (d0[0].startFrame + 24000)) <= sincronia.qpp && movida[0].durationFrames === d0[0].durationFrames, `Mover por mouse inesperado: ${JSON.stringify(movida)}`);
            assert(r10.aposCima.pitch === 74 && r10.aposCima.startFrame === movida[0].startFrame, 'Seta acima deve transpor um semitom');
            assert(r10.aposTeclas.pitch === 62 && r10.aposTeclas.startFrame === movida[0].startFrame + passos.fino && r10.aposTeclas.durationFrames === movida[0].durationFrames + passos.fino && r10.aposTeclas.velocity === 96 + 8, `Teclas inesperadas: ${JSON.stringify(r10.aposTeclas)}`);
            assert(Math.abs(r10.redimensionada.durationFrames - (r10.aposTeclas.durationFrames + 12000)) <= 2 * sincronia.qpp && r10.redimensionada.startFrame === r10.aposTeclas.startFrame, `Redimensionar inesperado: ${JSON.stringify(r10.redimensionada)}`);
            assert(r10.duplicadas === 2 && r10.selRet === 2 && r10.aposDelete === 0 && r10.aposDesfazer === 2, `Duplicar/selecionar/apagar/desfazer inesperados: ${JSON.stringify({ d: r10.duplicadas, s: r10.selRet, a: r10.aposDelete, u: r10.aposDesfazer })}`);
            assert(r10.vozesDurante > 0 && r10.gestoDurante === 'mover', `A nota de teste deveria tocar durante o arrasto: ${r10.vozesDurante}`);
            assert(r10.aposEsc.gesto === null && r10.aposEsc.vozes === 0 && r10.docIntactoEsc && r10.studioAberto, `Esc deve cancelar sem aplicar nem deixar voz e sem fechar o Studio: ${JSON.stringify(r10.aposEsc)}`);
            assert(erroNumerico.invalido === 'true' && /Velocidade 200/.test(erroNumerico.texto) && JSON.stringify(r10.docAposErro) === JSON.stringify(aposDesfazer[0]), `Erro do domínio deve aparecer no campo de velocidade sem aplicar: ${JSON.stringify(erroNumerico)}`);
            assert(r10.aposNumerico.pitch === 72 && r10.aposNumerico.velocity === 100 && r10.confiancaTexto === 'manual', `Edição numérica inesperada: ${JSON.stringify(r10.aposNumerico)}`);
            assert(r10.vozesFrase > 0 && r10.tocandoFrase && r10.aposFechar.vozes === 0 && !r10.aposFechar.tocando, `Frase deve tocar e parar ao fechar o painel: ${JSON.stringify({ v: r10.vozesFrase, f: r10.aposFechar })}`);
            assert(bloqueio.papel === 'alertdialog' && bloqueio.itens.length >= 1 && bloqueio.downloads === 0 && exportado.length === 1 && /\.mid$/.test(exportado[0].nome) && exportado[0].bytes > 20, `Exportação bloqueada/simplificada inesperada: ${JSON.stringify({ bloqueio, exportado })}`);
            assert(/somente leitura/.test(r10.msgBruta) && r10.revisao && r10.revisao !== 'bruta' && r10.notasRevisao === 2 && r10.brutaIntacta, `Revisão manual inesperada: ${JSON.stringify({ m: r10.msgBruta, r: r10.revisao })}`);
            assert(reaberto.igual && reaberto.estado.scoreId === vistaAntes.scoreId && reaberto.estado.aberto && Math.abs(reaberto.estado.vistaAlturas.linhaPx - vistaAntes.vistaAlturas.linhaPx) < 1e-9 && r10.notasReabertas === 2, `Salvar/reabrir deve conservar correções e vista: ${JSON.stringify({ reaberto, vistaAntes: vistaAntes.vistaAlturas })}`);
            assert(r10.vozesTeclado > 0 && r10.vozesAposAbortar === 0, `Desmontar deve parar as vozes: ${JSON.stringify({ t: r10.vozesTeclado, a: r10.vozesAposAbortar })}`);
            assert(montagem10.piano && montagem10.dentroDaTimeline && montagem10.nova, `O piano roll deve montar dentro da timeline do editor: ${JSON.stringify(montagem10)}`);
            if (viewportAnterior) await page.setViewportSize(viewportAnterior);
            registrar('IN11b', 'Piano roll: mouse e teclado com os mesmos comandos, desfazer, edição numérica, bruta somente leitura, exportação bloqueada, escuta privada sem voz sobrando, salvar/reabrir e montagem no editor', true, performance.now() - t0, r10);
        }

        // =========================================================================
        // CASO 11: Interpretação (IN12) + Troca e recuperação sem banco (IN14a/b) na UI
        // =========================================================================
        {
            const t0 = performance.now();
            const r11 = await page.evaluate(async () => {
                const { codificarWavPcm16 } = await import('/studio/wav.mjs');
                const { criarProjeto, criarFonte, criarPista, criarClipe } = await import('/studio/projeto.mjs');
                const { criarRegistroMidias } = await import('/studio/midias.js');
                const { criarSessaoEdicao } = await import('/studio/gestos.mjs');
                const { criarPartituraVazia, editarNotas } = await import('/studio/instrumentos/revisoes.mjs');
                const { lerExtensaoInstrumentos } = await import('/studio/instrumentos/documento.mjs');
                const { montarPianoRoll } = await import('/studio/instrumentos/piano-roll.js');

                const sr = 48000;
                const frames = sr; // 1 s
                const seno = new Float32Array(frames);
                for (let i = 0; i < frames; i += 1) seno[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sr);
                const wav = codificarWavPcm16({ canais: [seno], sampleRate: sr });
                const registroMidias = criarRegistroMidias();
                const reg = await registroMidias.registrarMidia({ bytes: wav.bytes, nome: 'piano-orig.wav', mimeType: 'audio/wav' });

                const fonte = criarFonte({
                    id: 'src_piano', name: 'piano-orig.wav', hash: reg.entrada.hash, mimeType: 'audio/wav',
                    originalSampleRate: sr, channels: 1, originalFrames: frames, projectFrames: frames,
                });
                const pista = criarPista({ id: 'trk_piano', name: 'Piano original' });
                const clipe = criarClipe({ id: 'clp_piano', trackId: pista.id, sourceId: fonte.id, startFrame: 0, sourceOffsetFrames: 0, durationFrames: frames });
                let doc = criarProjeto({ id: 'prj_in12_in14', name: 'IN12/IN14', sampleRate: sr, sources: [fonte], tracks: [pista], clips: [clipe] });
                const pVazia = criarPartituraVazia(doc, { id: 'sc_piano' });
                if (!pVazia.ok) throw new Error(pVazia.erro.mensagem);
                doc = pVazia.documento;
                const ed = editarNotas(doc, 'sc_piano', {
                    adicionar: [
                        { id: 'n_curta', startFrame: 0, durationFrames: 1200, pitch: 60, velocity: 60, channel: 0, origin: 'manual' },
                        { id: 'n_aguda', startFrame: 0, durationFrames: 12000, pitch: 67, velocity: 64, channel: 0, origin: 'manual' },
                        { id: 'n_seg', startFrame: 24000, durationFrames: 12000, pitch: 72, velocity: 62, channel: 0, origin: 'manual' },
                    ],
                });
                if (!ed.ok) throw new Error(ed.erro.mensagem);
                doc = ed.documento;

                const host = document.createElement('div');
                host.style.cssText = 'position:fixed;inset:0;width:1100px;height:760px;overflow:auto;background:#12141a;z-index:9999;';
                host.className = 'studio';
                document.body.appendChild(host);

                const esperar = (ms = 40) => new Promise((r) => setTimeout(r, ms));
                const tempoMock = {
                    obter: () => ({ vista: { inicioFrame: 0, quadrosPorPixel: 100 }, duracaoFrames: sr * 2, larguraPx: 900, playheadFrame: 0, selecaoRegua: null }),
                    aoMudar: () => () => {},
                    definirVista: () => {},
                    definirSelecaoRegua: () => {},
                    buscarPlayhead: () => {},
                };

                const montar = (projetoInicial) => {
                    const ac = new AbortController();
                    const box = document.createElement('div');
                    host.appendChild(box);
                    let atual = projetoInicial;
                    let pr = null;
                    const sessao = criarSessaoEdicao({
                        obterDocumento: () => atual,
                        registrar: (d) => { atual = d; pr?.atualizarProjeto(d); return true; },
                    });
                    pr = montarPianoRoll({
                        host: box,
                        signal: ac.signal,
                        projeto: atual,
                        sessao,
                        tempo: tempoMock,
                        editavel: () => true,
                        aoEditar: () => {},
                        escuta: null,
                        registroMidias,
                        picos: null,
                        armazenamento: null,
                    });
                    const details = box.querySelector('details.studio__pr');
                    if (details) details.open = true;
                    return { ac, box, sessao, pr, doc: () => atual };
                };

                // 1) IN12: painel de interpretação (prévia + aplicar + desfazer + cópia monofônica)
                const m1 = montar(doc);
                const interpDetails = m1.box.querySelector('[data-studio-pr="interp"]');
                interpDetails.open = true;
                interpDetails.dispatchEvent(new Event('toggle'));
                await esperar();
                const selTipo = m1.box.querySelector('[data-studio-pr="interp-tipo"]');
                selTipo.value = 'curtas';
                selTipo.dispatchEvent(new Event('change'));
                await esperar();
                const resumoPrevia = m1.box.querySelector('[data-studio-pr="interp-resumo"]')?.textContent ?? '';
                const notasAntesAplicar = lerExtensaoInstrumentos(m1.doc()).dados.scores[0].notes.length;
                m1.box.querySelector('[data-studio-pr="interp-aplicar"]').click();
                await esperar();
                const notasAposCurtas = lerExtensaoInstrumentos(m1.doc()).dados.scores[0].notes.length;
                m1.sessao.desfazer();
                await esperar();
                const notasAposDesfazerCurtas = lerExtensaoInstrumentos(m1.doc()).dados.scores[0].notes.length;

                // Monofonia -> criar cópia preservando original
                selTipo.value = 'monofonia';
                selTipo.dispatchEvent(new Event('change'));
                await esperar();
                m1.box.querySelector('[data-studio-pr="interp-copia"]').click();
                await esperar();
                const partiturasAposCopia = lerExtensaoInstrumentos(m1.doc()).dados.scores.length;

                // 2) IN14a: trocar pista pela UI (substituir) + desfazer + refazer
                const trocaDetails = m1.box.querySelector('[data-studio-pr="troca"]');
                trocaDetails.open = true;
                const selTimbre = m1.box.querySelector('[data-studio-pr="timbre"]');
                selTimbre.value = 'caixa-de-musica-teste';
                selTimbre.dispatchEvent(new Event('change'));
                const selModo = m1.box.querySelector('[data-studio-pr-troca="modo"]');
                selModo.value = 'substituir';
                m1.box.querySelector('[data-studio-pr="troca-aplicar"]').click();
                // Aguardar síntese offline + registro WAV
                for (let i = 0; i < 60; i += 1) {
                    if (lerExtensaoInstrumentos(m1.doc()).dados.recipes.length > 0) break;
                    await esperar(50);
                }
                const docAposTroca = m1.doc();
                const extTroca = lerExtensaoInstrumentos(docAposTroca).dados;
                const statusTroca = m1.box.querySelector('[data-studio-pr="troca-status"]')?.textContent ?? '';
                if (extTroca.recipes.length === 0) {
                    throw new Error(`Troca não criou receita: status="${statusTroca}", btnDisabled=${m1.box.querySelector('[data-studio-pr="troca-aplicar"]')?.disabled}`);
                }
                const pistaOrigMuda = docAposTroca.tracks.find((t) => t.id === 'trk_piano')?.muted === true;
                const pistasAposTroca = docAposTroca.tracks.length;
                const receitasAposTroca = extTroca.recipes.length;
                m1.sessao.desfazer();
                await esperar();
                const pistasAposDesfazerTroca = m1.doc().tracks.length;
                const pistaOrigDesmutada = m1.doc().tracks.find((t) => t.id === 'trk_piano')?.muted === false;
                m1.sessao.refazer();
                await esperar();
                const docSalvo = structuredClone(m1.doc());
                m1.ac.abort();
                m1.box.remove();

                // 3) IN14b: reabrir projeto num piano roll novo (banco vazio = ausente) e religar
                const m2 = montar(docSalvo);
                await esperar();
                const badgeSemBanco = m2.box.querySelector('[data-studio-pr="troca-badge"]')?.textContent ?? '';
                const alertaSemBanco = m2.box.querySelector('[data-studio-pr="troca-alerta-banco"]')?.textContent ?? '';
                const btnReligar = m2.box.querySelector('[data-studio-pr="troca-religar"]');
                const temBtnReligar = Boolean(btnReligar);
                // Trocar para cordas e religar
                const selTimbre2 = m2.box.querySelector('[data-studio-pr="timbre"]');
                selTimbre2.value = 'cordas-teste';
                selTimbre2.dispatchEvent(new Event('change'));
                btnReligar.click();
                for (let i = 0; i < 60; i += 1) {
                    if (lerExtensaoInstrumentos(m2.doc()).dados.recipes.length >= 2) break;
                    await esperar(50);
                }
                const receitasAposReligar = lerExtensaoInstrumentos(m2.doc()).dados.recipes.length;
                const badgeAposReligar = m2.box.querySelector('[data-studio-pr="troca-badge"]')?.textContent ?? '';
                m2.ac.abort();
                host.remove();

                return {
                    resumoPrevia,
                    notasAntesAplicar,
                    notasAposCurtas,
                    notasAposDesfazerCurtas,
                    partiturasAposCopia,
                    pistaOrigMuda,
                    pistasAposTroca,
                    receitasAposTroca,
                    pistasAposDesfazerTroca,
                    pistaOrigDesmutada,
                    badgeSemBanco,
                    alertaSemBanco,
                    temBtnReligar,
                    receitasAposReligar,
                    badgeAposReligar,
                };
            });
            assert(/1 nota removida/.test(r11.resumoPrevia) && r11.notasAntesAplicar === 3 && r11.notasAposCurtas === 2 && r11.notasAposDesfazerCurtas === 3, `Interpretação (curtas) inesperada: ${JSON.stringify(r11)}`);
            assert(r11.partiturasAposCopia === 2, `Cópia monofônica deve preservar original: ${JSON.stringify(r11)}`);
            assert(r11.pistaOrigMuda && r11.pistasAposTroca === 2 && r11.receitasAposTroca === 1 && r11.pistasAposDesfazerTroca === 1 && r11.pistaOrigDesmutada, `Troca/desfazer inesperada: ${JSON.stringify(r11)}`);
            assert(/1 receita sem banco/.test(r11.badgeSemBanco) && /continua tocando/.test(r11.alertaSemBanco) && r11.temBtnReligar && r11.receitasAposReligar === 2 && !/sem banco/.test(r11.badgeAposReligar), `Recuperação sem banco/religar inesperada: ${JSON.stringify(r11)}`);
            registrar('IN12/IN14', 'Painel de interpretação (prévia/aplicar/desfazer/cópia) e troca/recuperação sem banco na UI', true, performance.now() - t0, r11);
        }

        // =========================================================================
        // CASO 8: Pacote .jukebox-studio em outro perfil isolado + ZIP inválido/traversal (ST14a)
        // =========================================================================
        {
            const t0 = performance.now();
            // Exportar do perfil 1 (onde prj_idb_validacao está salvo com mídia e extensão opaca)
            const exp = await page.evaluate(async ({ projectId }) => {
                const { criarRepositorioStudio } = await import('/studio/repositorio.js');
                const { exportarPacoteProjeto } = await import('/studio/pacote.js');
                const repo = criarRepositorioStudio();
                const res = await exportarPacoteProjeto({ repositorio: repo, projectId });
                repo.fechar();
                if (!res.ok) return { ok: false, codigo: res.codigo, mensagem: res.mensagem };
                return {
                    ok: true,
                    nomeArquivo: res.nomeArquivo,
                    resumo: res.resumo,
                    bytesArray: Array.from(res.bytes),
                };
            }, { projectId: dadosProjetoSalvo.projectId });
            assert(exp.ok && exp.bytesArray.length > 0, `Exportação de pacote falhou: ${exp.mensagem || exp.codigo}`);

            // Abrir um SEGUNDO BrowserContext completamente isolado ("outro perfil" com IndexedDB vazio)
            const outroPerfil = await browser.newContext();
            const outraPage = await outroPerfil.newPage();
            outraPage.on('pageerror', (err) => errosPagina.push(`pageerror(perfil2): ${err.message}`));
            await outraPage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });

            const imp = await outraPage.evaluate(async ({ bytesArray, projectId }) => {
                const { criarRepositorioStudio } = await import('/studio/repositorio.js');
                const { importarPacoteProjeto, CODIGOS_PACOTE } = await import('/studio/pacote.js');
                const { abrirProjetoComDiagnostico } = await import('/studio/recuperacao.js');
                const { criarZip } = await import('/studio/zip.mjs');

                const repo = criarRepositorioStudio();

                // 8a: rejeitar ZIP corrompido sem criar projeto parcial
                const bytesCorrompidos = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xde, 0xad, 0xbe, 0xef]);
                const resCorrompido = await importarPacoteProjeto({ bytes: bytesCorrompidos, repositorio: repo });
                const projetosAposCorrompido = await repo.listar();

                // 8b: rejeitar ZIP com path traversal (../evil.txt) sem criar projeto parcial
                const enc = new TextEncoder();
                const zipBase = criarZip([{ caminho: 'manifest.json', dados: enc.encode('{}') }]);
                // Substituir 'manifest.json' por '../evil.json\x00' mantendo mesmo comprimento (13 bytes)
                const zipTraversal = new Uint8Array(zipBase);
                const alvoStr = 'manifest.json';
                const evilStr = '../evil12.txt';
                for (let i = 0; i <= zipTraversal.length - alvoStr.length; i += 1) {
                    let bate = true;
                    for (let j = 0; j < alvoStr.length; j += 1) {
                        if (zipTraversal[i + j] !== alvoStr.charCodeAt(j)) { bate = false; break; }
                    }
                    if (bate) {
                        for (let j = 0; j < evilStr.length; j += 1) zipTraversal[i + j] = evilStr.charCodeAt(j);
                    }
                }
                const resTraversal = await importarPacoteProjeto({ bytes: zipTraversal, repositorio: repo });
                const projetosAposTraversal = await repo.listar();

                // 8c: importar o pacote válido no perfil 2 vazio
                const resValido = await importarPacoteProjeto({ bytes: new Uint8Array(bytesArray), repositorio: repo });
                const aberto = resValido.ok ? await abrirProjetoComDiagnostico(repo, projectId) : null;
                repo.fechar();

                return {
                    corrompidoOk: resCorrompido.ok,
                    corrompidoCodigo: resCorrompido.ok ? null : resCorrompido.codigo,
                    projetosAposCorrompido: projetosAposCorrompido.length,
                    traversalOk: resTraversal.ok,
                    traversalCodigo: resTraversal.ok ? null : resTraversal.codigo,
                    projetosAposTraversal: projetosAposTraversal.length,
                    codigoEsperadoInvalido: CODIGOS_PACOTE.PACOTE_INVALIDO,
                    validoOk: resValido.ok,
                    aberturaParcialPerfil2: aberto ? aberto.aberturaParcial : null,
                    prontoRenderPerfil2: aberto ? aberto.prontidaoRender.pronto : null,
                    extensaoOpacaPreservada: Boolean(aberto?.projeto?.extensions?.['in.notas']?.data?.notas?.length === 3),
                };
            }, { bytesArray: exp.bytesArray, projectId: dadosProjetoSalvo.projectId });

            await outroPerfil.close();

            assert(!imp.corrompidoOk && imp.corrompidoCodigo === imp.codigoEsperadoInvalido && imp.projetosAposCorrompido === 0, 'ZIP corrompido deve ser recusado sem projeto parcial');
            assert(!imp.traversalOk && imp.traversalCodigo === imp.codigoEsperadoInvalido && imp.projetosAposTraversal === 0, 'ZIP com path traversal deve ser recusado sem projeto parcial');
            assert(imp.validoOk && imp.aberturaParcialPerfil2 === false && imp.prontoRenderPerfil2 === true && imp.extensaoOpacaPreservada, 'Pacote válido deve abrir íntegro em outro perfil isolado');
            registrar('ST14a', 'Pacote .jukebox-studio em outro perfil isolado + rejeição ZIP corrompido/traversal', true, performance.now() - t0, {
                pacoteBytes: exp.resumo.totalBytes,
                totalMidias: exp.resumo.totalMidias,
                ...imp,
            });
        }

        // =========================================================================
        // CASO 12: Modo simples/avançado (ST16a)
        // =========================================================================
        {
            const t0 = performance.now();
            const CHAVE_MODO = 'jukebox-studio-modo-v1';
            await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
            const projetoModo = await page.evaluate(async () => {
                const { criarProjeto, criarFonte, criarPista, criarClipe } = await import('/studio/projeto.mjs');
                const fonte = criarFonte({ id: 'src_modo', hash: 'a'.repeat(64), name: 'm.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 1, originalFrames: 480000 });
                const pista = criarPista({ id: 'trk_modo', name: 'Pista' });
                const clipe = criarClipe({ id: 'clp_modo', trackId: pista.id, sourceId: fonte.id, startFrame: 0, durationFrames: 240000 });
                return JSON.stringify({ ...criarProjeto({ id: 'prj_modo', sampleRate: 48000 }), sources: [fonte], tracks: [pista], clips: [clipe] });
            });
            const arquivoProjeto = { name: 'modo.json', mimeType: 'application/json', buffer: Buffer.from(projetoModo) };
            const abrirComProjeto = async () => {
                await page.evaluate(() => document.getElementById('open-studio-button')?.click());
                await page.waitForSelector('#studio-host [data-studio-entrada="projeto-json"]', { state: 'attached', timeout: 10000 });
                await page.setInputFiles('#studio-host [data-studio-entrada="projeto-json"]', arquivoProjeto);
                await page.waitForSelector('#studio-host [data-clipe-id="clp_modo"]', { timeout: 10000 });
            };
            const lerEstado = () => page.evaluate(() => {
                const host = document.getElementById('studio-host');
                const chave = host?.querySelector('[data-studio-acao="alternar-modo"]');
                return {
                    interface: host?.dataset.studioInterface ?? null,
                    pressionado: chave?.getAttribute('aria-pressed') ?? null,
                    selecionado: host?.querySelector('.studio__tl-clipe--selecionado')?.getAttribute('data-clipe-id') ?? null,
                    zoom: /** @type {HTMLInputElement | null} */ (host?.querySelector('[data-studio-tl="zoom"]'))?.value ?? null,
                    mesmoNo: /** @type {any} */ (host?.querySelector('[data-studio-tl="raiz"]'))?.__marca === 'ST16a',
                    salvo: localStorage.getItem('jukebox-studio-modo-v1'),
                };
            });
            const visivelNoStudio = (seletor) => page.locator(`#studio-host ${seletor}`).first().isVisible();

            await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
            await page.evaluate((c) => localStorage.removeItem(c), CHAVE_MODO);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForSelector('#open-studio-button', { state: 'attached' });
            await abrirComProjeto();

            const simples = await lerEstado();
            const simplesVisivel = {
                tocar: await visivelNoStudio('[data-studio-tl="tocar"]'),
                zoomMais: await visivelNoStudio('[data-studio-tl="zoom-mais"]'),
                automacao: await visivelNoStudio('[data-studio-tl="automacao-parametro"]'),
                automacaoCss: await page.evaluate(() => getComputedStyle(/** @type {Element} */ (document.querySelector('#studio-host [data-studio-controle="automacao-seletor"]'))).display),
                crossfade: await visivelNoStudio('[data-studio-tl="crossfade"]'),
                gerarAudio: await visivelNoStudio('[data-studio-tl="renderizar"]'),
                chave: await visivelNoStudio('[data-studio-acao="alternar-modo"]'),
            };
            assert(simples.interface === 'simples' && simples.pressionado === 'false', `Sem preferência salva, o Studio deve abrir no simples: ${JSON.stringify(simples)}`);
            assert(simplesVisivel.tocar && simplesVisivel.zoomMais && simplesVisivel.chave, `Tocar, zoom e a chave devem aparecer no simples: ${JSON.stringify(simplesVisivel)}`);
            assert(!simplesVisivel.automacao && simplesVisivel.automacaoCss === 'none' && !simplesVisivel.crossfade && !simplesVisivel.gerarAudio, `Controles avançados devem sumir no simples: ${JSON.stringify(simplesVisivel)}`);

            // Seleciona o clipe e muda o zoom; marca o nó para provar que a timeline não foi remontada.
            await page.evaluate(() => { /** @type {any} */ (document.querySelector('#studio-host [data-studio-tl="raiz"]')).__marca = 'ST16a'; });
            await page.click('#studio-host [data-clipe-id="clp_modo"]');
            await page.waitForSelector('#studio-host .studio__tl-clipe--selecionado[data-clipe-id="clp_modo"]', { timeout: 5000 });
            await page.click('#studio-host [data-studio-tl="zoom-mais"]');
            await page.waitForFunction((z) => /** @type {HTMLInputElement} */ (document.querySelector('#studio-host [data-studio-tl="zoom"]')).value !== z, simples.zoom, { timeout: 5000 });
            const antes = await lerEstado();
            assert(antes.selecionado === 'clp_modo' && antes.zoom !== simples.zoom, `O clipe deve ficar selecionado e o zoom mudar: ${JSON.stringify({ simples, antes })}`);

            await page.click('#studio-host [data-studio-acao="alternar-modo"]');
            const avancado = await lerEstado();
            const avancadoVisivel = {
                automacao: await visivelNoStudio('[data-studio-tl="automacao-parametro"]'),
                crossfade: await visivelNoStudio('[data-studio-tl="crossfade"]'),
                gerarAudio: await visivelNoStudio('[data-studio-tl="renderizar"]'),
            };
            assert(avancado.interface === 'avancado' && avancado.pressionado === 'true' && avancado.salvo === 'avancado', `A chave deve ligar o avançado e gravá-lo: ${JSON.stringify(avancado)}`);
            assert(avancadoVisivel.automacao && avancadoVisivel.crossfade && avancadoVisivel.gerarAudio, `Controles avançados devem aparecer no avançado: ${JSON.stringify(avancadoVisivel)}`);
            assert(avancado.selecionado === 'clp_modo' && avancado.zoom === antes.zoom && avancado.mesmoNo, `Alternar não pode perder seleção, zoom nem remontar a timeline: ${JSON.stringify({ antes, avancado })}`);

            await page.click('#studio-host [data-studio-acao="alternar-modo"]');
            const voltou = await lerEstado();
            assert(voltou.interface === 'simples' && voltou.pressionado === 'false' && voltou.salvo === 'simples', `Voltar deve restaurar o simples: ${JSON.stringify(voltou)}`);
            assert(voltou.selecionado === 'clp_modo' && voltou.zoom === antes.zoom && voltou.mesmoNo, `Voltar ao simples não pode perder seleção nem zoom: ${JSON.stringify({ antes, voltou })}`);

            // O modo avançado sobrevive a recarregar a página.
            await page.click('#studio-host [data-studio-acao="alternar-modo"]');
            await page.evaluate(async () => { const { fecharStudio } = await import('/studio/editor.js'); fecharStudio({ forcar: true }); });
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForSelector('#open-studio-button', { state: 'attached' });
            await abrirComProjeto();
            const recarregado = await lerEstado();
            const crossfadeRecarregado = await visivelNoStudio('[data-studio-tl="crossfade"]');
            assert(recarregado.interface === 'avancado' && recarregado.pressionado === 'true' && crossfadeRecarregado, `O modo avançado deve sobreviver ao recarregamento: ${JSON.stringify(recarregado)}`);

            await page.evaluate(async (c) => { const { fecharStudio } = await import('/studio/editor.js'); fecharStudio({ forcar: true }); localStorage.removeItem(c); }, CHAVE_MODO);
            registrar('ST16a', 'Modo simples por padrão, chave Avançado sem remontar a timeline e preferência após recarregar', true, performance.now() - t0, { simples, simplesVisivel, antes, avancado, voltou, recarregado });
        }

        await context.close();
        return { chromiumVersion, resultados, errosPagina };
    } finally {
        await browser.close();
    }
}

async function verificarWebKitPlaywright(pw) {
    try {
        const browser = await pw.webkit.launch({ headless: true });
        const version = browser.version();
        await browser.close();
        return { disponivel: true, version };
    } catch (erro) {
        return { disponivel: false, motivo: String(erro?.message || erro).split('\n')[0] };
    }
}

async function main() {
    const ambiente = coletarAmbiente();
    const pw = carregarPlaywright();
    const { server, baseUrl } = await iniciarServidorEstatico(RAIZ_JUKEBOX);

    console.log('=== Validação real do Jukebox Studio (ST14b) ===');
    console.log(`Ambiente: ${ambiente.so} | Node ${ambiente.node} | ${ambiente.cpu} | RAM ${ambiente.ramTotalGiB} GiB`);
    console.log(`Servidor estático efêmero: ${baseUrl} (sem server.js)`);

    try {
        const webkitInfo = await verificarWebKitPlaywright(pw);
        const { chromiumVersion, resultados, errosPagina } = await executarSuiteChromium(pw, baseUrl);

        const resumo = {
            ambiente,
            navegadores: {
                chromium: { disponivel: true, version: chromiumVersion, modo: 'headless (sem dispositivo físico de escuta)' },
                webkitPlaywright: webkitInfo,
                mesaWebKitGTK: { disponivel: false, motivo: 'Não executado neste roteiro headless; requer app desktop Mesa/WebKitGTK nativo e escuta humana.' },
            },
            limitacoesNaoExecutadas: [
                'Escuta auditiva real em dispositivo de áudio físico (headless Chromium não valida qualidade sonora/cliques/alinhamento perceptivo).',
                'Validação nativa na Mesa/WebKitGTK (app desktop Tauri/WebKitGTK).',
                'Sessão contínua de 30 minutos com uso real e observação de memória/estabilidade.',
            ],
            errosPagina,
            totalCasos: resultados.length,
            aprovados: resultados.filter((r) => r.ok).length,
            falhas: resultados.filter((r) => !r.ok).length,
            resultados,
        };

        console.log('\n--- Resumo JSON ---');
        console.log(JSON.stringify(resumo, null, 2));

        if (errosPagina.length > 0) {
            console.error(`\nErros de página detectados (${errosPagina.length}):`, errosPagina);
            process.exitCode = 1;
        } else if (resumo.falhas > 0) {
            process.exitCode = 1;
        } else {
            console.log(`\nConcluído: ${resumo.aprovados}/${resumo.totalCasos} verificações aprovadas no Chromium ${chromiumVersion} (headless).`);
        }
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

main().catch((erro) => {
    console.error('Erro fatal na validação do Studio:', erro);
    process.exitCode = 1;
});
