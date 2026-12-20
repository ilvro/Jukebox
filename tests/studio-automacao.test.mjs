import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarGrupo, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { validarProjeto, CODIGOS_VALIDACAO } from '../studio/validacao.mjs';
import { aplicarComando, CODIGOS_COMANDO } from '../studio/comandos.mjs';
import { compilarPlano } from '../studio/plano-audio.mjs';
import { RAMPA_TECNICA_FRAMES, valorEfetivo, verticesDaAutomacao } from '../studio/automacao.mjs';
import { avaliarMix } from '../studio/mix-referencia.mjs';
import { criarExecucaoAudio } from '../studio/grafo-audio.js';

const opc = { gerarId: criarGeradorIdSequencial('a'), agora: () => '2026-12-13T00:00:00.000Z' };
const ponto = (parametro, frame, valor, interpolacao = 'linear') => ({ parametro, frame, valor, interpolacao });
const perto = (a, b, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

function montar({ automation = [], gain = 1, pan = 0, canais = 2, grupos = [], parentGroupId = null, clipes } = {}) {
    const fonte = criarFonte({ id: 'a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: canais, originalFrames: 10000 }, opc);
    return criarProjeto({
        id: 'prj',
        sources: [fonte],
        groups: grupos,
        tracks: [criarPista({ id: 'p1', gain, pan, automation, parentGroupId }, opc), criarPista({ id: 'p2' }, opc)],
        clips: clipes ?? [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, durationFrames: 2000, fadeIn: 100, fadeOut: 100 })],
    }, opc);
}

test('valor efetivo: base antes do primeiro ponto, último depois, linear interpola, degrau mantém', () => {
    const pts = [ponto('gain', 1000, 0.5, 'linear'), ponto('gain', 2000, 1.5, 'degrau'), ponto('gain', 3000, 0.25)];
    assert.equal(valorEfetivo(pts, 'gain', 0.8, 0), 0.8);
    assert.equal(valorEfetivo(pts, 'gain', 0.8, 999), 0.8);
    // O primeiro ponto é um degrau a partir da base (rampa técnica de 240 quadros).
    perto(valorEfetivo(pts, 'gain', 0.8, 1000), 0.8);
    perto(valorEfetivo(pts, 'gain', 0.8, 1000 + RAMPA_TECNICA_FRAMES), 0.5);
    perto(valorEfetivo(pts, 'gain', 0.8, 1500), 0.5 + (1500 - 1240) / (2000 - 1240)); // linear de 1240 (fim da rampa) a 2000
    perto(valorEfetivo(pts, 'gain', 0.8, 2000 + RAMPA_TECNICA_FRAMES), 1.5, 1);
    assert.equal(valorEfetivo(pts, 'gain', 0.8, 99999), 0.25);
    assert.equal(valorEfetivo([], 'gain', 0.8, 500), 0.8);
    assert.equal(valorEfetivo(pts, 'pan', 0.3, 5000), 0.3, 'outro parâmetro não interfere');
});

test('degrau de ganho vira rampa técnica de até 5 ms, limitada ao próximo ponto; pan salta', () => {
    const g = [ponto('gain', 100, 1, 'degrau'), ponto('gain', 1000, 0, 'degrau'), ponto('gain', 1100, 1, 'degrau')];
    perto(valorEfetivo(g, 'gain', 1, 1000), 1);
    perto(valorEfetivo(g, 'gain', 1, 1100 + RAMPA_TECNICA_FRAMES), 1);
    // Próximo ponto a 100 quadros: a rampa de 1000 é limitada a 100 quadros.
    perto(valorEfetivo(g, 'gain', 1, 1050), 0.5);
    perto(valorEfetivo(g, 'gain', 1, 1100), 0);
    const p = [ponto('pan', 500, -1, 'degrau'), ponto('pan', 800, 1, 'degrau')];
    assert.equal(valorEfetivo(p, 'pan', 0, 499), 0);
    assert.equal(valorEfetivo(p, 'pan', 0, 500), -1);
    assert.equal(valorEfetivo(p, 'pan', 0, 799), -1);
    assert.equal(valorEfetivo(p, 'pan', 0, 800), 1);
    assert.deepEqual(verticesDaAutomacao(p.slice(0, 1), 0, 'pan'), [{ frame: 500, valor: 0 }, { frame: 500, valor: -1 }]);
});

/** Contexto falso: cada AudioParam guarda a linha do tempo e sabe avaliá-la como o Web Audio. */
function ctxFalso() {
    const param = (valor) => {
        const p = {
            value: valor, eventos: [],
            setValueAtTime(v, t) { this.eventos.push({ rampa: false, v, t }); },
            linearRampToValueAtTime(v, t) { this.eventos.push({ rampa: true, v, t }); },
            em(t) {
                const ev = this.eventos.map((e, i) => ({ ...e, i })).sort((a, b) => a.t - b.t || a.i - b.i);
                let atual = this.value;
                let tAtual = -Infinity;
                for (let k = 0; k < ev.length; k += 1) {
                    const e = ev[k];
                    if (e.t > t) {
                        if (e.rampa) return atual + ((e.v - atual) * (t - tAtual)) / (e.t - tAtual);
                        return atual;
                    }
                    atual = e.v;
                    tAtual = e.t;
                }
                return atual;
            },
        };
        return p;
    };
    const no = (extra) => ({ destinos: [], connect(d) { this.destinos.push(d); }, disconnect() {}, ...extra });
    const nos = [];
    const ctx = {
        createGain: () => { const n = no({ gain: param(1) }); nos.push(n); return n; },
        createStereoPanner: () => { const n = no({ pan: param(0) }); nos.push(n); return n; },
        createBufferSource: () => no({ start() {}, stop() {} }),
    };
    return { ctx, nos };
}

/** Executa o plano a partir de `deFrame` e devolve as linhas do tempo do barramento (ganho) e do panner. */
function executar(plano, deFrame) {
    const { ctx, nos } = ctxFalso();
    const exec = criarExecucaoAudio(ctx, { connect() {}, disconnect() {} });
    exec.agendarEventos({ plano, bufferDaFonte: () => ({}), instanteDoQuadro: (f) => f / 48000, deFrame });
    const barramento = nos.find((n) => n.gain && nos.some((x) => x.destinos.includes(n))); // o único ganho que recebe outro nó
    const panner = nos.find((n) => n.pan);
    return { gain: barramento.gain, pan: panner?.pan };
}

test('busca dentro de degrau, rampa e trecho linear coincide com executar desde o início', () => {
    const doc = montar({
        gain: 0.7,
        pan: 0.1,
        automation: [
            ponto('gain', 300, 0.2, 'degrau'), ponto('gain', 900, 1.2, 'linear'), ponto('gain', 1500, 0.4, 'degrau'),
            ponto('pan', 400, -0.8, 'linear'), ponto('pan', 1200, 0.6, 'degrau'), ponto('pan', 1600, 0, 'degrau'),
        ],
    });
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 2000, modo: 'escuta' });
    const inicio = executar(plano, 0);
    // 100: antes dos pontos; 350: dentro da rampa técnica; 700: degrau mantido; 1000: rampa; 1300: linear; 1599/1600: salto de pan.
    for (const de of [100, 350, 700, 905, 1000, 1300, 1599, 1600, 1900]) {
        const busca = executar(plano, de);
        for (let f = de; f < 2000; f += 13) {
            const t = f / 48000;
            perto(busca.gain.em(t), inicio.gain.em(t), 1e-9);
            perto(busca.pan.em(t), inicio.pan.em(t), 1e-9);
        }
    }
    // E a linha do tempo reproduz a função pura.
    for (const f of [0, 299, 300, 420, 899, 1200, 1499, 1500, 1600, 1999]) {
        perto(inicio.gain.em(f / 48000), valorEfetivo(doc.tracks[0].automation, 'gain', 0.7, f), 1e-9);
        perto(inicio.pan.em(f / 48000), valorEfetivo(doc.tracks[0].automation, 'pan', 0.1, f), 1e-9);
    }
});

test('prévia com seleção deslocada usa a mesma automação (quadros do plano são relativos)', () => {
    const doc = montar({ automation: [ponto('gain', 1000, 0, 'linear'), ponto('gain', 1600, 1, 'linear')] });
    const plano = compilarPlano(doc, { inicioFrame: 800, fimFrame: 2000, modo: 'escuta' });
    assert.deepEqual(plano.pistas[0].automacao.gain.map((p) => p.frame), [200, 800]);
    const { gain } = executar(plano, 0);
    perto(gain.em((1300 - 800) / 48000), valorEfetivo(doc.tracks[0].automation, 'gain', 1, 1300), 1e-9);
});

test('automação substitui o ganho base da pista; clipe (fades) e grupo seguem multiplicativos', () => {
    const doc = montar({
        gain: 0.1, // ignorado depois do ponto
        canais: 1,
        grupos: [criarGrupo({ id: 'g1', gain: 0.5 }, opc)],
        parentGroupId: 'g1',
        automation: [ponto('gain', 0, 0.8, 'linear')],
        clipes: [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, durationFrames: 1000, gain: 0.5, fadeIn: 200 })],
    });
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 1000, modo: 'publicacao' });
    const canal = new Float64Array(10000).fill(1);
    const [L] = avaliarMix(plano, () => [canal]).canais;
    // Depois da rampa técnica (240 quadros): clipe 0,5 x pista 0,8 (automação) x grupo 0,5 x pan central mono (-3 dB).
    perto(L[500], 0.5 * 0.8 * 0.5 * Math.SQRT1_2);
    // Início: fade do clipe e rampa da automação partem de 0 / base.
    assert.equal(L[0], 0);
});

test('documento antigo, sem pontos, compila e mixa exatamente como o valor base', () => {
    const doc = montar({ gain: 0.6, pan: -0.25 });
    assert.deepEqual(doc.tracks[0].automation, []);
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 2000, modo: 'publicacao' });
    assert.deepEqual(plano.pistas[0].automacao, { gain: [], pan: [] });
    const canal = new Float64Array(10000).fill(0.5);
    const [L, R] = avaliarMix(plano, () => [canal, canal]).canais;
    // Estéreo com pan -0,25 à esquerda: ll = 1, lr = cos(0,75 * pi/2), rl = 0, rr = sin(0,75 * pi/2).
    const lr = Math.cos(0.75 * Math.PI / 2);
    perto(L[1000], 0.5 * 0.6 * (1 + lr));
    perto(R[1000], 0.5 * 0.6 * Math.sin(0.75 * Math.PI / 2));
    const { gain, pan } = executar(plano, 0);
    assert.equal(gain.eventos.length, 0, 'sem automação, nenhum evento no AudioParam');
    assert.equal(pan.eventos.length, 0);
    assert.equal(validarProjeto(doc).valido, true);
});

test('comandos: definir substitui o ponto do mesmo quadro, remover e inversa restauram', () => {
    const doc = montar();
    const a = aplicarComando(doc, { tipo: 'ponto-automacao', pistaId: 'p1', parametro: 'gain', frame: 500, valor: 0.5 });
    assert.equal(a.ok, true, JSON.stringify(a.erro));
    assert.deepEqual(a.documento.tracks[0].automation, [ponto('gain', 500, 0.5, 'linear')]);
    const b = aplicarComando(a.documento, { tipo: 'ponto-automacao', pistaId: 'p1', parametro: 'gain', frame: 500, valor: 0.9, interpolacao: 'degrau' });
    assert.deepEqual(b.documento.tracks[0].automation, [ponto('gain', 500, 0.9, 'degrau')], 'um ponto por parâmetro/quadro');
    const c = aplicarComando(b.documento, { tipo: 'ponto-automacao', pistaId: 'p1', parametro: 'pan', frame: 100, valor: -1 });
    const d = aplicarComando(c.documento, { tipo: 'ponto-automacao', pistaId: 'p1', parametro: 'gain', frame: 200, valor: 0 });
    assert.deepEqual(d.documento.tracks[0].automation.map((p) => [p.parametro, p.frame]), [['gain', 200], ['gain', 500], ['pan', 100]]);
    const e = aplicarComando(d.documento, { tipo: 'remover-ponto-automacao', pistaId: 'p1', parametro: 'gain', frame: 500 });
    assert.deepEqual(e.documento.tracks[0].automation.map((p) => [p.parametro, p.frame]), [['gain', 200], ['pan', 100]]);
    // Inversa desfaz cada passo; a direta refaz.
    let atual = e.documento;
    for (const passo of [e, d, c, b, a]) {
        atual = aplicarComando(atual, passo.inversa).documento;
    }
    assert.deepEqual(atual.tracks[0].automation, []);
    assert.deepEqual(aplicarComando(doc, a.direta).documento.tracks[0].automation, a.documento.tracks[0].automation);
    assert.equal(aplicarComando(b.documento, b.inversa).documento.tracks[0].automation[0].valor, 0.5);
});

test('comandos: lote mistura clipe e automação em um passo; entradas inválidas são recusadas', () => {
    const doc = montar();
    const r = aplicarComando(doc, { tipo: 'lote', comandos: [
        { tipo: 'mover', clipeId: 'c1', startFrame: 50 },
        { tipo: 'ponto-automacao', pistaId: 'p1', parametro: 'pan', frame: 10, valor: 0.5 },
    ] });
    assert.equal(r.ok, true);
    assert.equal(r.documento.clips[0].startFrame, 50);
    const volta = aplicarComando(r.documento, r.inversa);
    assert.deepEqual(volta.documento.clips, doc.clips);
    assert.deepEqual(volta.documento.tracks, doc.tracks);

    const base = { tipo: 'ponto-automacao', pistaId: 'p1', parametro: 'gain', frame: 10, valor: 1 };
    for (const ruim of [
        { ...base, pistaId: 'nao' }, { ...base, parametro: 'mudo' }, { ...base, frame: -1 }, { ...base, frame: 1.5 },
        { ...base, valor: -0.1 }, { ...base, parametro: 'pan', valor: 1.5 }, { ...base, valor: NaN }, { ...base, interpolacao: 'cubica' },
        { tipo: 'remover-ponto-automacao', pistaId: 'p1', parametro: 'gain', frame: 10 },
    ]) {
        const x = aplicarComando(doc, ruim);
        assert.equal(x.ok, false, JSON.stringify(ruim));
        assert.equal(x.erro.codigo, CODIGOS_COMANDO.PARAMETRO_INVALIDO);
    }
});

test('validação recusa pontos duplicados, fora de faixa e malformados', () => {
    const codigos = (automation) => {
        const doc = montar();
        doc.tracks[0].automation = automation;
        return validarProjeto(doc).problemas.map((p) => p.codigo);
    };
    assert.deepEqual(codigos([ponto('gain', 10, 1), ponto('pan', 10, 0), ponto('gain', 20, 1)]), []);
    assert.deepEqual(codigos([ponto('gain', 10, 1), ponto('gain', 10, 0.5, 'degrau')]), [CODIGOS_VALIDACAO.PONTO_AUTOMACAO_DUPLICADO]);
    for (const ruim of [ponto('gain', -1, 1), ponto('gain', 1.5, 1), ponto('gain', 1, -0.5), ponto('pan', 1, 2), ponto('pan', 1, NaN), ponto('volume', 1, 1), ponto('gain', 1, 1, 'spline'), 'x', null]) {
        const achados = codigos([ruim]);
        assert.ok(achados.length > 0 && achados.every((c) => c === CODIGOS_VALIDACAO.PONTO_AUTOMACAO_INVALIDO), JSON.stringify(ruim));
    }
});

test('copiar e duplicar clipe mantêm fades e não copiam nem movem a automação absoluta da pista', () => {
    const automation = [ponto('gain', 100, 0.5), ponto('pan', 700, 0.3, 'degrau')];
    const doc = montar({ automation });
    for (const cmd of [
        { tipo: 'copiar', clipeIds: ['c1'], destinoFrame: 4000, trackId: 'p2' },
        { tipo: 'duplicar', clipeIds: ['c1'] },
    ]) {
        const r = aplicarComando(doc, cmd, { gerarId: criarGeradorIdSequencial('n') });
        assert.equal(r.ok, true, JSON.stringify(r.erro));
        const copia = r.documento.clips.find((c) => c.id === r.criados[0]);
        assert.equal(copia.fadeIn, 100);
        assert.equal(copia.fadeOut, 100);
        assert.deepEqual(r.documento.tracks[0].automation, automation);
        assert.deepEqual(r.documento.tracks[1].automation, []);
    }
});
