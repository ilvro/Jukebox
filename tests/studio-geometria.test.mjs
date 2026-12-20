// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    QUADROS_POR_PIXEL_MAX,
    QUADROS_POR_PIXEL_MIN,
    ajustarVistaAoIntervalo,
    aplicarZoomAncorado,
    centralizarEmQuadro,
    chaveVistaProjeto,
    clipesVisiveis,
    deslocarVista,
    fimDosClipes,
    formatarQuadroComoTempo,
    janelaVisivel,
    lerQuadroDigitado,
    lerVistaPersistida,
    limitarInicio,
    limitarZoom,
    marcasDaRegua,
    normalizarVista,
    passoDaRegua,
    pixelParaQuadro,
    proximoClipeNavegacao,
    quadroParaPixel,
    retanguloDoIntervalo,
    serializarVistaPersistida,
} from '../studio/geometria.mjs';
import { criarClipe, criarFonte, criarGeradorIdSequencial, criarPista, criarProjeto } from '../studio/projeto.mjs';

const LARGURA = 1000;
const DISTANTE = 1_000_000_000;

function fixtureDistante() {
    const gerarId = criarGeradorIdSequencial();
    const opcoes = { gerarId, agora: () => '2026-12-13T00:00:00.000Z' };
    // Fonte longa descrita só por metadados: nenhum byte, nenhum decode.
    const longa = criarFonte({ hash: 'h-longa', name: 'longa.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 48000 * 3600 * 4 }, opcoes);
    const curta = criarFonte({ hash: 'h-curta', name: 'curta.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 1, originalFrames: 48000 }, opcoes);
    const p1 = criarPista({ name: 'A' }, opcoes);
    const p2 = criarPista({ name: 'B' }, opcoes);
    const c0 = criarClipe({ trackId: p1.id, sourceId: curta.id, startFrame: 0, durationFrames: 48000 }, opcoes);
    const cLonge = criarClipe({ trackId: p1.id, sourceId: longa.id, startFrame: DISTANTE, durationFrames: 48000 * 600 }, opcoes);
    const cB = criarClipe({ trackId: p2.id, sourceId: curta.id, startFrame: DISTANTE + 100, durationFrames: 1000 }, opcoes);
    const projeto = criarProjeto({ name: 'Distante', sources: [longa, curta], tracks: [p1, p2], clips: [c0, cLonge, cB] }, opcoes);
    return { projeto, p1, p2, c0, cLonge, cB };
}

test('pixel e quadro são inversos aproximados e nunca negativos ou inseguros', () => {
    const vista = { inicioFrame: DISTANTE, quadrosPorPixel: 50 };
    assert.equal(pixelParaQuadro(0, vista), DISTANTE);
    assert.equal(pixelParaQuadro(100, vista), DISTANTE + 5000);
    assert.equal(quadroParaPixel(DISTANTE + 5000, vista), 100);
    // Antes do início da timeline: nunca quadro negativo.
    assert.equal(pixelParaQuadro(-1e12, { inicioFrame: 10, quadrosPorPixel: 100 }), 0);
    // Muito além do domínio: limita ao maior inteiro seguro.
    assert.equal(pixelParaQuadro(1e30, vista), Number.MAX_SAFE_INTEGER);
    assert.equal(pixelParaQuadro(Number.NaN, vista) >= 0, true);
});

test('zoom é limitado a mínimo/máximo e valores inválidos voltam ao padrão', () => {
    assert.equal(limitarZoom(1e-9), QUADROS_POR_PIXEL_MIN);
    assert.equal(limitarZoom(1e30), QUADROS_POR_PIXEL_MAX);
    assert.equal(limitarZoom(Number.NaN), 100);
    assert.equal(limitarZoom(-3), 100);
    let v = { inicioFrame: 0, quadrosPorPixel: 1 };
    for (let i = 0; i < 200; i++) v = aplicarZoomAncorado(v, 1 / 1.5, LARGURA / 2, LARGURA);
    assert.equal(v.quadrosPorPixel, QUADROS_POR_PIXEL_MIN);
    for (let i = 0; i < 200; i++) v = aplicarZoomAncorado(v, 1.5, LARGURA / 2, LARGURA);
    assert.equal(v.quadrosPorPixel, QUADROS_POR_PIXEL_MAX);
    assert.ok(Number.isSafeInteger(v.inicioFrame) && v.inicioFrame >= 0);
    const j = janelaVisivel(v, LARGURA);
    assert.ok(j.fimFrame <= Number.MAX_SAFE_INTEGER);
});

test('zoom ancorado mantém o quadro sob o cursor (tolerância de 1 px) em posição distante', () => {
    for (const inicio of [0, 12345, DISTANTE, 2 ** 45]) {
        for (const fator of [0.5, 0.8, 1.25, 2]) {
            const vista = { inicioFrame: inicio, quadrosPorPixel: 64 };
            const ancora = 300;
            // Afastar a partir do início absoluto exigiria início negativo: o limite vence a âncora.
            if (inicio + ancora * 64 * (1 - fator) < 0) continue;
            const quadroAntes = pixelParaQuadro(ancora, vista);
            const nova = aplicarZoomAncorado(vista, fator, ancora, LARGURA);
            const quadroDepois = pixelParaQuadro(ancora, nova);
            const toleranciaFrames = Math.max(1, nova.quadrosPorPixel);
            assert.ok(
                Math.abs(quadroDepois - quadroAntes) <= toleranciaFrames,
                `inicio=${inicio} fator=${fator}: ${quadroAntes} vs ${quadroDepois}`
            );
        }
    }
});

test('zoom ancorado perto do início não cria início negativo', () => {
    const v = aplicarZoomAncorado({ inicioFrame: 0, quadrosPorPixel: 10 }, 4, 900, LARGURA);
    assert.equal(v.inicioFrame >= 0, true);
    const w = deslocarVista({ inicioFrame: 100, quadrosPorPixel: 10 }, -1e9, LARGURA);
    assert.equal(w.inicioFrame, 0);
});

test('limitarInicio mantém a janela inteira dentro do domínio seguro', () => {
    const max = limitarInicio(Number.MAX_SAFE_INTEGER, LARGURA, 1000);
    const j = janelaVisivel({ inicioFrame: max, quadrosPorPixel: 1000 }, LARGURA);
    assert.ok(Number.isSafeInteger(j.fimFrame));
    assert.ok(j.fimFrame - j.inicioFrame >= LARGURA * 1000 - 1);
    assert.equal(limitarInicio(-5, LARGURA, 1), 0);
    assert.equal(limitarInicio(Number.NaN, LARGURA, 1), 0);
    assert.equal(normalizarVista(null, LARGURA).quadrosPorPixel, 100);
});

test('só clipes que intersectam a janela são devolvidos, em posições 0 e ~1e9', () => {
    const { projeto, c0, cLonge, cB } = fixtureDistante();
    const noInicio = clipesVisiveis(projeto.clips, janelaVisivel({ inicioFrame: 0, quadrosPorPixel: 100 }, LARGURA));
    assert.deepEqual(noInicio.map((c) => c.id), [c0.id]);
    const longe = clipesVisiveis(projeto.clips, janelaVisivel({ inicioFrame: DISTANTE - 50, quadrosPorPixel: 1 }, LARGURA));
    assert.deepEqual(longe.map((c) => c.id), [cLonge.id, cB.id]);
    // Fim exclusivo: janela que começa exatamente no fim do clipe 0 não o inclui.
    const apos = clipesVisiveis(projeto.clips, { inicioFrame: 48000, fimFrame: 50000 });
    assert.equal(apos.length, 0);
    assert.equal(fimDosClipes(projeto.clips), DISTANTE + 48000 * 600);
    assert.equal(fimDosClipes([]), 0);
});

test('retângulo do intervalo é recortado à janela mesmo para clipe imenso em zoom alto', () => {
    const { projeto, cLonge } = fixtureDistante();
    const vista = { inicioFrame: DISTANTE + 1000, quadrosPorPixel: QUADROS_POR_PIXEL_MIN };
    const ret = retanguloDoIntervalo(cLonge.startFrame, cLonge.startFrame + cLonge.durationFrames, vista, LARGURA);
    assert.ok(ret);
    assert.equal(ret.x, 0);
    assert.equal(ret.largura, LARGURA);
    assert.equal(ret.cortadoEsquerda, true);
    assert.equal(ret.cortadoDireita, true);
    assert.equal(retanguloDoIntervalo(0, 10, vista, LARGURA), null);
    assert.ok(projeto.clips.length === 3);
});

test('régua usa passos legíveis, limita o número de marcas e formata com aritmética inteira', () => {
    assert.equal(formatarQuadroComoTempo(0, 48000), '0:00.000');
    assert.equal(formatarQuadroComoTempo(48000 * 61 + 24000, 48000), '1:01.500');
    assert.equal(formatarQuadroComoTempo(48000 * 3661, 48000), '1:01:01.000');
    assert.equal(formatarQuadroComoTempo(-1, 48000), '—');
    // 100 quadros/px × 80 px = 8000 quadros ≈ 0,167 s → passo de 0,2 s.
    assert.equal(passoDaRegua(100, 48000), 9600);
    for (const [inicio, zoom] of [[0, 0.0625], [0, 100], [DISTANTE, 1], [DISTANTE, QUADROS_POR_PIXEL_MAX], [2 ** 50, 3]]) {
        const vista = { inicioFrame: inicio, quadrosPorPixel: zoom };
        const marcas = marcasDaRegua(vista, LARGURA, 48000);
        assert.ok(marcas.length > 0 && marcas.length <= 201, `inicio=${inicio} zoom=${zoom} marcas=${marcas.length}`);
        const j = janelaVisivel(vista, LARGURA);
        for (const m of marcas) assert.ok(m.frame >= j.inicioFrame && m.frame < j.fimFrame);
    }
});

test('navegação por teclado cobre pista e clipes sem arrasto', () => {
    const { projeto, p1, p2, c0, cLonge, cB } = fixtureDistante();
    assert.equal(proximoClipeNavegacao(projeto, null, 'proximo'), c0.id);
    assert.equal(proximoClipeNavegacao(projeto, c0.id, 'proximo'), cLonge.id);
    assert.equal(proximoClipeNavegacao(projeto, cLonge.id, 'proximo'), cLonge.id);
    assert.equal(proximoClipeNavegacao(projeto, cLonge.id, 'anterior'), c0.id);
    assert.equal(proximoClipeNavegacao(projeto, cLonge.id, 'abaixo'), cB.id);
    assert.equal(proximoClipeNavegacao(projeto, cB.id, 'acima'), cLonge.id);
    assert.equal(proximoClipeNavegacao(projeto, cB.id, 'abaixo'), cB.id);
    assert.equal(proximoClipeNavegacao({ tracks: [p1, p2], clips: [] }, null, 'proximo'), null);
    // Clipe de pista inexistente é ignorado em vez de quebrar.
    assert.equal(proximoClipeNavegacao({ tracks: [p1], clips: [{ ...cB }] }, null, 'proximo'), null);
});

test('centralizar e ajustar levam à posição pedida dentro dos limites', () => {
    const v = centralizarEmQuadro({ inicioFrame: 0, quadrosPorPixel: 10 }, DISTANTE, LARGURA);
    assert.equal(pixelParaQuadro(LARGURA / 2, v), DISTANTE);
    const nearZero = centralizarEmQuadro({ inicioFrame: 500, quadrosPorPixel: 10 }, 0, LARGURA);
    assert.equal(nearZero.inicioFrame, 0);
    const ajuste = ajustarVistaAoIntervalo(0, 48000 * 120, LARGURA);
    const j = janelaVisivel(ajuste, LARGURA);
    assert.ok(j.inicioFrame <= 0 + 0 && j.fimFrame >= 48000 * 120);
});

test('campo numérico de quadro aceita só inteiros seguros não negativos', () => {
    assert.equal(lerQuadroDigitado(' 1000000000 '), DISTANTE);
    assert.equal(lerQuadroDigitado('0'), 0);
    for (const ruim of ['-1', '1.5', '1e9', 'abc', '', '99999999999999999', null, undefined, {}]) {
        assert.equal(lerQuadroDigitado(ruim), null, String(ruim));
    }
    assert.equal(lerQuadroDigitado(5), 5);
    assert.equal(lerQuadroDigitado(-5), null);
});

test('vista persistida: ida e volta, projeto distinto por chave, dados corrompidos ignorados', () => {
    assert.notEqual(chaveVistaProjeto('a'), chaveVistaProjeto('b'));
    const vista = { inicioFrame: DISTANTE, quadrosPorPixel: 32 };
    const texto = serializarVistaPersistida(vista, { scrollPistas: 40, clipeSelecionado: 'clp-1', mixerAberto: true });
    const lido = lerVistaPersistida(texto, { clipIds: ['clp-1'], larguraPx: LARGURA });
    assert.ok(lido);
    assert.deepEqual(lido.vista, vista);
    assert.equal(lido.scrollPistas, 40);
    assert.equal(lido.clipeSelecionado, 'clp-1');
    assert.equal(lido.mixerAberto, true);
    // Clipe removido do projeto: seleção descartada.
    assert.equal(lerVistaPersistida(texto, { clipIds: [] })?.clipeSelecionado, null);
    // Valores fora do domínio são normalizados; lixo vira null.
    const hostil = JSON.stringify({ v: 1, quadrosPorPixel: 1e99, inicioFrame: -7, scrollPistas: -1 });
    const norm = lerVistaPersistida(hostil);
    assert.equal(norm?.vista.quadrosPorPixel, QUADROS_POR_PIXEL_MAX);
    assert.equal(norm?.vista.inicioFrame, 0);
    assert.equal(norm?.scrollPistas, 0);
    for (const ruim of ['{', 'null', '[]', JSON.stringify({ v: 2, quadrosPorPixel: 1, inicioFrame: 0 }), JSON.stringify({ v: 1 }), null, 7]) {
        assert.equal(lerVistaPersistida(ruim), null);
    }
    // A vista nunca entra no documento musical.
    const { projeto } = fixtureDistante();
    assert.equal(JSON.stringify(projeto).includes('quadrosPorPixel'), false);
});

test('a timeline navega só por metadados: não importa nem chama decode, análise ou áudio', () => {
    const fonte = readFileSync(new URL('../studio/timeline.js', import.meta.url), 'utf8');
    const geom = readFileSync(new URL('../studio/geometria.mjs', import.meta.url), 'utf8');
    for (const texto of [fonte, geom]) {
        assert.equal(/decodeAudioData|AudioContext|OfflineAudioContext|arrayBuffer\(|\.decode\(/.test(texto), false);
        assert.equal(/from '\.\/(decodificacao|midias|escuta|repositorio|biblioteca)\.js'/.test(texto), false);
    }
    // Navegar numa fonte de 4 h só toca em metadados do documento.
    const { projeto } = fixtureDistante();
    const longa = projeto.sources.find((f) => f.name === 'longa.wav');
    assert.equal(longa?.projectFrames, 48000 * 3600 * 4);
    const j = janelaVisivel(deslocarVista({ inicioFrame: 0, quadrosPorPixel: 1000 }, 1e6, LARGURA), LARGURA);
    assert.ok(j.fimFrame > j.inicioFrame);
});
