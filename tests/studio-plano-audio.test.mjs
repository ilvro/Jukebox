import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarGrupo, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { compilarPlano, CODIGOS_PLANO, MOTIVO_OMISSAO } from '../studio/plano-audio.mjs';
import { criarCurvaDoClipe, ganhoNoQuadro, pontosDaCurva, recortarCurva } from '../studio/curvas.mjs';

const opcoes = { gerarId: criarGeradorIdSequencial('t'), agora: () => '2026-12-13T00:00:00.000Z' };

function montar({ fontes, pistas = [], grupos = [], clipes }) {
    return criarProjeto({ id: 'prj', sources: fontes, tracks: pistas, groups: grupos, clips: clipes }, opcoes);
}
const fonte = (id, extra = {}) =>
    criarFonte({ id, hash: `sha256:${id}`, name: `${id}.wav`, mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 768000, ...extra }, opcoes);

test('seleção no meio do clipe recorta offset, duração e curva', () => {
    const doc = montar({
        fontes: [fonte('a')],
        pistas: [criarPista({ id: 'p1' }, opcoes)],
        clipes: [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 1000, sourceOffsetFrame: 500, durationFrames: 1000, gain: 0.5, fadeIn: 100, fadeOut: 200 })],
    });
    const plano = compilarPlano(doc, { inicioFrame: 1900, fimFrame: 5000, modo: 'escuta' });
    assert.equal(plano.ok, true);
    assert.equal(plano.eventos.length, 1);
    const [e] = plano.eventos;
    assert.equal(e.inicioFrame, 0);
    assert.equal(e.offsetFonteFrame, 500 + 900);
    assert.equal(e.duracaoFrames, 100);
    // Fade-out original: [800, 1000) local ao clipe; na seleção começa em -100.
    assert.equal(e.curva.fadeIn.inicioFrame, -900);
    assert.equal(e.curva.fadeOut.inicioFrame, -100);
    // Quadro 0 do evento = quadro 900 do clipe: metade do fade-out.
    assert.ok(Math.abs(ganhoNoQuadro(e.curva, 0) - 0.5 * 0.5) < 1e-12);
    assert.equal(ganhoNoQuadro(e.curva, 50), 0.5 * 0.25);
});

test('silêncio inicial e origem da seleção são preservados', () => {
    const doc = montar({
        fontes: [fonte('a')],
        pistas: [criarPista({ id: 'p1' }, opcoes)],
        clipes: [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 1000, sourceOffsetFrame: 0, durationFrames: 500 })],
    });
    const plano = compilarPlano(doc, { inicioFrame: 400, fimFrame: 1200, modo: 'publicacao' });
    const [e] = plano.eventos;
    assert.equal(e.inicioFrame, 600);
    assert.equal(e.offsetFonteFrame, 0);
    assert.equal(e.duracaoFrames, 200);
    assert.equal(plano.duracaoFrames, 800);
});

test('nenhum evento fora da seleção; bordas semiabertas', () => {
    const doc = montar({
        fontes: [fonte('a')],
        pistas: [criarPista({ id: 'p1' }, opcoes)],
        clipes: [
            criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, sourceOffsetFrame: 0, durationFrames: 100 }),
            criarClipe({ id: 'c2', trackId: 'p1', sourceId: 'a', startFrame: 200, sourceOffsetFrame: 0, durationFrames: 100 }),
            criarClipe({ id: 'c3', trackId: 'p1', sourceId: 'a', startFrame: 300, sourceOffsetFrame: 0, durationFrames: 100 }),
        ],
    });
    const plano = compilarPlano(doc, { inicioFrame: 100, fimFrame: 300, modo: 'escuta' });
    assert.deepEqual(plano.eventos.map((e) => e.clipId), ['c2']);
    assert.equal(compilarPlano(doc, { inicioFrame: 5, fimFrame: 5, modo: 'escuta' }).ok, false);
    assert.equal(compilarPlano(doc, { inicioFrame: 0, fimFrame: 10, modo: 'x' }).erro.codigo, CODIGOS_PLANO.MODO_INVALIDO);
});

test('fonte sem mídia disponível vira problema e bloqueia, não evento', () => {
    const doc = montar({
        fontes: [fonte('a'), fonte('b', { availability: 'blob-ausente' }), fonte('c', { availability: 'pendente' })],
        pistas: [criarPista({ id: 'p1' }, opcoes)],
        clipes: [
            criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, sourceOffsetFrame: 0, durationFrames: 100 }),
            criarClipe({ id: 'c2', trackId: 'p1', sourceId: 'b', startFrame: 0, sourceOffsetFrame: 0, durationFrames: 100 }),
            criarClipe({ id: 'c3', trackId: 'p1', sourceId: 'c', startFrame: 0, sourceOffsetFrame: 0, durationFrames: 100 }),
        ],
    });
    let plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 100, modo: 'publicacao' });
    assert.deepEqual(plano.eventos.map((e) => e.sourceId), ['a']);
    assert.deepEqual(plano.problemas.map((p) => p.sourceId).sort(), ['b', 'c']);
    assert.equal(plano.problemas[0].codigo, CODIGOS_PLANO.FONTE_INDISPONIVEL);
    assert.equal(plano.bloqueado, true);
    // Mapa de disponibilidade tem precedência sobre o documento.
    plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 100, modo: 'publicacao', disponibilidade: { b: 'disponivel', c: 'disponivel', a: 'blob-ausente' } });
    assert.deepEqual(plano.eventos.map((e) => e.sourceId).sort(), ['b', 'c']);
    assert.equal(plano.problemas[0].sourceId, 'a');
    // Fora da seleção, a fonte ausente não bloqueia.
    assert.equal(compilarPlano(doc, { inicioFrame: 100, fimFrame: 200, modo: 'escuta' }).bloqueado, false);
});

test('solo só vale na escuta; mudo de pista e de grupo ancestral prevalece', () => {
    const g1 = criarGrupo({ id: 'g1', muted: true }, opcoes);
    const g2 = criarGrupo({ id: 'g2', parentGroupId: 'g1' }, opcoes);
    const doc = montar({
        fontes: [fonte('a')],
        grupos: [g1, g2],
        pistas: [
            criarPista({ id: 'p1' }, opcoes),
            criarPista({ id: 'p2', muted: true }, opcoes),
            criarPista({ id: 'p3', parentGroupId: 'g2' }, opcoes),
            criarPista({ id: 'p4' }, opcoes),
        ],
        clipes: ['p1', 'p2', 'p3', 'p4'].map((t) => criarClipe({ id: `c-${t}`, trackId: t, sourceId: 'a', startFrame: 0, sourceOffsetFrame: 0, durationFrames: 100 })),
    });
    const base = { inicioFrame: 0, fimFrame: 100 };
    const pub = compilarPlano(doc, { ...base, modo: 'publicacao', solo: ['p1'] });
    assert.deepEqual(pub.eventos.map((e) => e.trackId), ['p1', 'p4']);
    const esc = compilarPlano(doc, { ...base, modo: 'escuta', solo: ['p1'] });
    assert.deepEqual(esc.eventos.map((e) => e.trackId), ['p1']);
    assert.equal(esc.omitidos.find((o) => o.trackId === 'p4').motivo, MOTIVO_OMISSAO.FORA_DO_SOLO);
    // Mudo prevalece sobre solo (pista e grupo ancestral).
    const solo = compilarPlano(doc, { ...base, modo: 'escuta', solo: ['p2', 'p3'] });
    assert.equal(solo.eventos.length, 0);
    assert.ok(solo.omitidos.every((o) => o.motivo === MOTIVO_OMISSAO.MUDO || o.motivo === MOTIVO_OMISSAO.FORA_DO_SOLO));
    assert.equal(solo.omitidos.find((o) => o.trackId === 'p3').motivo, MOTIVO_OMISSAO.MUDO);
});

test('soma conhecida: avaliar o plano reproduz a referência independente (clipes sobrepostos)', () => {
    const doc = montar({
        fontes: [fonte('a'), fonte('b')],
        grupos: [criarGrupo({ id: 'g1', gain: 0.5 }, opcoes)],
        pistas: [criarPista({ id: 'p1', gain: 0.8, parentGroupId: 'g1' }, opcoes), criarPista({ id: 'p2', gain: 1 }, opcoes)],
        clipes: [
            criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 100, sourceOffsetFrame: 20, durationFrames: 400, gain: 0.5, fadeIn: 50, fadeOut: 80 }),
            criarClipe({ id: 'c2', trackId: 'p2', sourceId: 'b', startFrame: 300, sourceOffsetFrame: 7, durationFrames: 400, gain: 1, fadeIn: 0, fadeOut: 100 }),
            criarClipe({ id: 'c3', trackId: 'p2', sourceId: 'a', startFrame: 450, sourceOffsetFrame: 0, durationFrames: 100, gain: 2 }),
        ],
    });
    const amostra = { a: (n) => 0.25 + (n % 7) / 10, b: (n) => -0.5 + (n % 5) / 10 };
    const referencia = (t) => {
        let s = 0;
        for (const c of doc.clips) {
            if (t < c.startFrame || t >= c.startFrame + c.durationFrames) continue;
            const l = t - c.startFrame;
            let g = c.gain;
            if (c.fadeIn > 0 && l < c.fadeIn) g *= l / c.fadeIn;
            if (c.fadeOut > 0 && l > c.durationFrames - c.fadeOut) g *= (c.durationFrames - l) / c.fadeOut;
            const pista = doc.tracks.find((p) => p.id === c.trackId);
            const ganhoGrupo = pista.parentGroupId ? 0.5 : 1;
            s += amostra[c.sourceId](c.sourceOffsetFrame + l) * g * pista.gain * ganhoGrupo;
        }
        return s;
    };
    const avaliar = (plano) => {
        const saida = new Float64Array(plano.duracaoFrames);
        for (const e of plano.eventos) {
            const gp = e.pista.gain * e.pista.grupos.reduce((m, g) => m * g.gain, 1);
            for (let f = 0; f < e.duracaoFrames; f += 1) {
                saida[e.inicioFrame + f] += amostra[e.sourceId](e.offsetFonteFrame + f) * ganhoNoQuadro(e.curva, f) * gp;
            }
        }
        return saida;
    };
    for (const [ini, fim] of [[0, 800], [250, 520], [460, 470], [50, 150]]) {
        const plano = compilarPlano(doc, { inicioFrame: ini, fimFrame: fim, modo: 'publicacao' });
        const saida = avaliar(plano);
        let maxErro = 0;
        let pico = 0;
        for (let i = 0; i < saida.length; i += 1) {
            maxErro = Math.max(maxErro, Math.abs(saida[i] - referencia(ini + i)));
            pico = Math.max(pico, Math.abs(saida[i]));
        }
        assert.ok(maxErro < 1e-12, `erro ${maxErro} em [${ini}, ${fim})`);
        if (ini === 0) assert.ok(pico > 0.1);
    }
});

test('curvas: fade linear, potência constante, recorte e pontos de automação', () => {
    const curva = criarCurvaDoClipe({ durationFrames: 1000, gain: 1, fadeIn: 100, fadeOut: 100 });
    assert.equal(ganhoNoQuadro(curva, 0), 0);
    assert.equal(ganhoNoQuadro(curva, 50), 0.5);
    assert.equal(ganhoNoQuadro(curva, 500), 1);
    assert.equal(ganhoNoQuadro(curva, 950), 0.5);
    const cortada = recortarCurva(curva, 925);
    assert.equal(ganhoNoQuadro(cortada, 25), ganhoNoQuadro(curva, 950));
    const pc = criarCurvaDoClipe({ durationFrames: 1000, gain: 1, fadeIn: 100, fadeOut: 100 }, { tipoFadeIn: 'potencia-constante', tipoFadeOut: 'potencia-constante' });
    assert.ok(Math.abs(ganhoNoQuadro(pc, 50) - Math.SQRT1_2) < 1e-12);
    assert.throws(() => ganhoNoQuadro(criarCurvaDoClipe({ durationFrames: 10, gain: 1, fadeIn: 5, fadeOut: 0 }, { tipoFadeIn: 'xyz' }), 1));
    const lin = pontosDaCurva(criarCurvaDoClipe({ durationFrames: 1000, gain: 0.5, fadeIn: 100, fadeOut: 200 }), 1000, 2);
    assert.deepEqual(lin.map((p) => [p.frame, p.valor]), [[0, 0], [100, 1], [800, 1], [1000, 0]]);
    const amostrado = pontosDaCurva(criarCurvaDoClipe({ durationFrames: 1000, gain: 1, fadeIn: 100, fadeOut: 0 }, { tipoFadeIn: 'potencia-constante' }), 1000);
    assert.ok(amostrado.length > 10);
    assert.ok(Math.abs(amostrado.find((p) => p.frame === 50).valor - Math.SQRT1_2) < 1e-12);
});

test('fixture de 768.000 quadros a 48 kHz: recursos e pin', () => {
    const doc = montar({
        fontes: [fonte('a'), fonte('b'), fonte('nao-usada')],
        pistas: [criarPista({ id: 'p1' }, opcoes)],
        clipes: [
            criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, sourceOffsetFrame: 0, durationFrames: 768000 }),
            criarClipe({ id: 'c2', trackId: 'p1', sourceId: 'a', startFrame: 768000, sourceOffsetFrame: 0, durationFrames: 1000 }),
            criarClipe({ id: 'c3', trackId: 'p1', sourceId: 'b', startFrame: 100000, sourceOffsetFrame: 0, durationFrames: 1000 }),
        ],
    });
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 768000, modo: 'publicacao' });
    assert.equal(plano.sampleRate, 48000);
    assert.equal(plano.duracaoFrames, 768000);
    assert.equal(plano.eventos.length, 2);
    assert.deepEqual(plano.recursos.fontesPin, ['a', 'b']);
    assert.equal(plano.recursos.porFonte[0].bytes, 768000 * 2 * 4);
    assert.equal(plano.recursos.bytesPcmEstimados, 2 * 768000 * 2 * 4);
    const cauda = compilarPlano(doc, { inicioFrame: 767999, fimFrame: 768001, modo: 'escuta' });
    assert.deepEqual(cauda.eventos.map((e) => [e.clipId, e.inicioFrame, e.offsetFonteFrame, e.duracaoFrames]), [['c1', 0, 767999, 1], ['c2', 1, 0, 1]]);
});
