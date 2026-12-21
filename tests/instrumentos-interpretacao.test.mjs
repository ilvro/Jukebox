import test from 'node:test';
import assert from 'node:assert/strict';

import { criarGeradorIdSequencial } from '../studio/projeto.mjs';
import { criarHistorico } from '../studio/historico.mjs';
import { lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';
import { criarMapaTempo } from '../studio/instrumentos/tempo-midi.mjs';
import { CODIGOS_REVISAO, criarRevisaoManual, incorporarAnalise } from '../studio/instrumentos/revisoes.mjs';
import { aplicarComandosAsNotas, selecionarNotas } from '../studio/instrumentos/notas-comandos.mjs';
import {
    CODIGOS_INTERPRETACAO as K,
    achatarPedal,
    analisarMonofonia,
    aplicarInterpretacao,
    criarCopiaMonofonica,
    criarGrade,
    escolherVozPrincipal,
    filtrarNotasCurtas,
    gerarPedal,
    legato,
    quantizar,
    removerPedal,
    transformarDinamica,
} from '../studio/instrumentos/interpretacao.mjs';
import { projetoExemplo } from './instrumentos-exemplos.mjs';

const gerar = () => ({ gerarId: criarGeradorIdSequencial('g') });
const dados = (doc) => lerExtensaoInstrumentos(doc).dados;
const score = (doc, id) => dados(doc).scores.find((p) => p.id === id);
const nota = (id, startFrame, durationFrames, pitch, extra = {}) => ({ id, startFrame, durationFrames, pitch, velocity: 80, channel: 0, origin: 'manual', ...extra });
const pedal = (id, frame, value, channel = 0) => ({ id, type: 'controle', controller: 64, frame, channel, value });
const prever = (notas, r, controles = []) => {
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    if (r.comandos.length === 0) return { ok: true, notas: structuredClone(notas), controles };
    const p = aplicarComandosAsNotas(notas, r.comandos, { controles });
    assert.equal(p.ok, true, JSON.stringify(p.erro));
    return p;
};
const quadros = (notas) => notas.map((n) => [n.id, n.startFrame, n.durationFrames]);

// ---------- Quantização ----------

test('quantizar: força 1 cai na grade, 0.5 vai à metade, 0 é identidade exata sem comandos', () => {
    const notas = [nota('a', 1010, 480, 60), nota('b', 2985, 480, 62), nota('c', 4000, 100, 64)];
    const cheia = prever(notas, quantizar(notas, { grade: { frames: 1000 } }));
    assert.deepEqual(quadros(cheia.notas), [['a', 1000, 480], ['b', 3000, 480], ['c', 4000, 100]]);
    const meia = prever(notas, quantizar(notas, { grade: { frames: 1000 }, forca: 0.5 }));
    assert.deepEqual(meia.notas.map((n) => n.startFrame), [1005, 2993, 4000]); // 2985 + 7,5 -> metade para cima
    const zero = quantizar(notas, { grade: { frames: 1000 }, forca: 0, quantizar: 'ambos' });
    assert.deepEqual(zero.comandos, []);
    assert.deepEqual(zero.afetadas, []);
    assert.deepEqual(quadros(prever(notas, zero).notas), quadros(notas));
});

test('quantizar início (duração mantida), fim e ambos; duração mínima avisa', () => {
    const notas = [nota('a', 1010, 600, 60)];
    assert.deepEqual(quadros(prever(notas, quantizar(notas, { grade: { frames: 1000 }, quantizar: 'inicio' })).notas), [['a', 1000, 600]]);
    assert.deepEqual(quadros(prever(notas, quantizar(notas, { grade: { frames: 1000 }, quantizar: 'fim' })).notas), [['a', 1010, 990]]);
    assert.deepEqual(quadros(prever(notas, quantizar(notas, { grade: { frames: 1000 }, quantizar: 'ambos' })).notas), [['a', 1000, 1000]]);
    const curta = [nota('s', 1100, 300, 60)];
    const r = quantizar(curta, { grade: { frames: 1000 }, quantizar: 'ambos' }); // início 1000, fim 1400 -> 1000
    assert.equal(r.avisos[0].codigo, K.DURACAO_MINIMA);
    assert.deepEqual(quadros(prever(curta, r).notas), [['s', 1000, 1]]);
});

test('quantizar por mapa de tempo: subdivisão e andamento variável', () => {
    // 480 PPQ, 120 BPM (50 q/tick a 48 kHz) até o tick 960; depois 60 BPM (100 q/tick).
    const mapa = criarMapaTempo({ ppq: 480, tempos: [{ tick: 0, usPorSemiminima: 500000 }, { tick: 960, usPorSemiminima: 1000000 }] }).mapa;
    const grade = { mapa, sampleRate: 48000, subdivisao: 2 }; // colcheia = 240 ticks
    const alvo = criarGrade(grade);
    assert.equal(alvo(11000), 12000); // 240 ticks = 12000 q
    assert.equal(alvo(100), 0);
    assert.equal(alvo(48000 + 100 * 240 + 1000), 48000 + 100 * 240); // depois da mudança: 240 ticks = 24000 q
    const notas = [nota('a', 11500, 100, 60), nota('b', 70000, 100, 60)];
    const r = prever(notas, quantizar(notas, { grade }));
    assert.deepEqual(r.notas.map((n) => n.startFrame), [12000, 72000]);
    assert.throws(() => criarGrade({ mapa, sampleRate: 48000, subdivisao: 7 }), RangeError);
    assert.equal(quantizar(notas, { grade: { mapa, sampleRate: 48000, subdivisao: 7 } }).erro.codigo, K.GRADE_INVALIDA);
});

test('quantizar: seleção parcial, opções inválidas', () => {
    const notas = [nota('a', 1010, 100, 60), nota('b', 1010, 100, 62)];
    const r = prever(notas, quantizar(notas, { ids: ['a'], grade: { frames: 1000 } }));
    assert.deepEqual(r.notas.map((n) => n.startFrame), [1000, 1010]);
    assert.equal(quantizar(notas, { grade: { frames: 1000 }, forca: 2 }).erro.codigo, K.OPCAO_INVALIDA);
    assert.equal(quantizar(notas, { ids: ['z'], grade: { frames: 1000 } }).erro.codigo, K.NOTA_INEXISTENTE);
    assert.equal(quantizar(notas, { grade: { frames: 0 } }).erro.codigo, K.GRADE_INVALIDA);
});

// ---------- Notas curtas ----------

test('filtro de notas curtas lista as removidas; limiar 0 não faz nada; seleção respeitada', () => {
    const notas = [nota('a', 0, 5, 60), nota('b', 0, 10, 62), nota('c', 0, 50, 64), nota('d', 100, 3, 65)];
    const r = filtrarNotasCurtas(notas, { limiarFrames: 10 });
    assert.deepEqual(r.removidas.map((x) => x.id), ['a', 'd']);
    assert.match(r.removidas[0].motivo, /5 < limiar 10/);
    assert.deepEqual(prever(notas, r).notas.map((n) => n.id), ['b', 'c']);
    assert.deepEqual(filtrarNotasCurtas(notas, { limiarFrames: 0 }).comandos, []);
    assert.deepEqual(filtrarNotasCurtas(notas).comandos, []);
    assert.deepEqual(filtrarNotasCurtas(notas, { limiarFrames: 10, ids: ['a'] }).removidas.map((x) => x.id), ['a']);
    assert.equal(filtrarNotasCurtas(notas, { limiarFrames: -1 }).erro.codigo, K.OPCAO_INVALIDA);
});

// ---------- Legato ----------

test('legato estende até a próxima nota da voz com gap; só estende; acordes juntos', () => {
    const notas = [
        nota('a', 0, 100, 60), nota('a2', 0, 100, 64), nota('b', 500, 100, 62), nota('c', 700, 100, 62, { channel: 1 }), nota('d', 650, 400, 65),
    ];
    const r = prever(notas, legato(notas, { gapFrames: 10 }));
    const m = Object.fromEntries(r.notas.map((n) => [n.id, n.startFrame + n.durationFrames]));
    assert.deepEqual([m.a, m.a2], [490, 490]); // acorde: ambas até o próximo ataque (500) - gap
    assert.equal(m.b, 640); // próxima nota do canal 0 é d (650); não olha o canal 1
    assert.equal(m.d, 1050); // sem próxima: intacta
    assert.equal(m.c, 800); // canal 1 sozinho: intacta
    // voz por altura: a (60) não tem outra nota 60 depois -> intacta.
    const alt = legato(notas, { voz: 'canal-altura' });
    assert.deepEqual(alt.comandos, []);
    // Seleção e limite de pausa
    assert.deepEqual(legato(notas, { ids: ['a'], gapFrames: 0 }).afetadas, ['a']);
    const lim = legato(notas, { maxExtensaoFrames: 100 });
    assert.equal(lim.avisos.some((x) => x.id === 'a'), true);
    assert.equal(lim.afetadas.includes('a'), false);
    // Nunca encurta: nota que já passa do próximo ataque fica igual.
    const sobre = [nota('x', 0, 1000, 60), nota('y', 500, 10, 60)];
    assert.equal(legato(sobre, { ids: ['x'] }).comandos.length, 0);
});

// ---------- Pedal ----------

test('gerar pedal por janelas e removê-lo; só adiciona CC64 por comando explícito', () => {
    const notas = [nota('a', 100, 50, 60), nota('b', 300, 50, 62), nota('c', 2500, 50, 64), nota('o', 100, 10, 60, { channel: 3 })];
    const g = gerarPedal(notas, { channel: 0, periodoFrames: 1000, origemFrames: 0, liberarAntesFrames: 10 });
    assert.equal(g.comandos.length, 1);
    const p = prever(notas, g);
    assert.deepEqual(p.controles.map((c) => [c.frame, c.value, c.controller, c.channel]), [[0, 127, 64, 0], [990, 0, 64, 0], [2000, 127, 64, 0], [2990, 0, 64, 0]]);
    assert.deepEqual(quadros(p.notas), quadros(notas)); // notas intactas
    assert.deepEqual(gerarPedal(notas, { ids: ['c'], channel: 0, periodoFrames: 1000 }).comandos[0].controles.map((c) => c.frame), [2000, 2999]);
    assert.deepEqual(gerarPedal(notas, { channel: 5, periodoFrames: 1000 }).comandos, []);
    assert.equal(gerarPedal(notas, { channel: 0, periodoFrames: 10, liberarAntesFrames: 10 }).erro.codigo, K.OPCAO_INVALIDA);
    const rem = removerPedal(p.controles, { channel: 0, startFrame: 1000 });
    assert.deepEqual(rem.controlesRemovidos.length, 2);
    assert.deepEqual(prever(notas, rem, p.controles).controles.map((c) => c.frame), [0, 990]);
    assert.deepEqual(removerPedal([{ id: 'v', type: 'controle', controller: 7, frame: 0, channel: 0, value: 9 }]).comandos, []); // só CC64
});

test('achatar pedal em durações: notas soltas com pedal descem até a subida', () => {
    const notas = [nota('a', 0, 100, 60), nota('b', 200, 100, 62), nota('c', 1200, 100, 64), nota('d', 50, 50, 67, { channel: 2 })];
    const ctl = [pedal('p1', 50, 127), pedal('p2', 1000, 0), pedal('p3', 1100, 127), pedal('q1', 0, 127, 2)];
    const r = achatarPedal(notas, ctl);
    const p = prever(notas, r, ctl);
    const fim = Object.fromEntries(p.notas.map((n) => [n.id, n.startFrame + n.durationFrames]));
    assert.deepEqual([fim.a, fim.b], [1000, 1000]); // soltas com o pedal em baixo
    assert.equal(fim.c, 1300); // pedal 1100 nunca sobe: não estende
    assert.equal(fim.d, 100); // canal 2 com pedal sem liberação
    assert.equal(r.avisos.filter((a) => a.codigo === K.PEDAL_SEM_LIBERACAO).length, 2);
    assert.deepEqual(p.controles, ctl); // controles intactos sem pedido explícito
    // Remoção explícita (só sem seleção).
    const com = achatarPedal(notas, ctl, { channel: 0, removerPedal: true });
    assert.deepEqual(prever(notas, com, ctl).controles.map((c) => c.id), ['q1']);
    assert.equal(achatarPedal(notas, ctl, { ids: ['a'], removerPedal: true }).erro.codigo, K.OPCAO_INVALIDA);
    assert.deepEqual(achatarPedal(notas, ctl, { ids: ['b'] }).afetadas, ['b']);
});

// ---------- Dinâmica ----------

test('dinâmica: escala, offset, compressão; neutro não gera comandos', () => {
    const notas = [nota('a', 0, 10, 60, { velocity: 40 }), nota('b', 0, 10, 62, { velocity: 80 }), nota('c', 0, 10, 64, { velocity: 120 })];
    assert.deepEqual(transformarDinamica(notas).comandos, []);
    assert.deepEqual(transformarDinamica(notas, { escala: 1, offset: 0 }).afetadas, []);
    assert.deepEqual(prever(notas, transformarDinamica(notas, { escala: 0.5 })).notas.map((n) => n.velocity), [20, 40, 60]);
    assert.deepEqual(prever(notas, transformarDinamica(notas, { offset: -10 })).notas.map((n) => n.velocity), [30, 70, 110]);
    assert.deepEqual(prever(notas, transformarDinamica(notas, { compressao: { centro: 80, razao: 0.5 } })).notas.map((n) => n.velocity), [60, 80, 100]);
    assert.deepEqual(prever(notas, transformarDinamica(notas, { ids: ['a'], offset: 5 })).notas.map((n) => n.velocity), [45, 80, 120]);
});

test('dinâmica: limite recusa listando as notas; clamp explícito reporta cada uma', () => {
    const notas = [nota('a', 0, 10, 60, { velocity: 10 }), nota('b', 0, 10, 62, { velocity: 100 }), nota('c', 0, 10, 64, { velocity: 120 })];
    const r = transformarDinamica(notas, { offset: 20 });
    assert.equal(r.ok, false);
    assert.equal(r.erro.codigo, K.LIMITADA);
    assert.deepEqual(r.ids, ['c']);
    const c = transformarDinamica(notas, { offset: 20, limite: 'clamp' });
    assert.deepEqual(c.limitadas.map((l) => [l.id, l.desejado, l.aplicado]), [['c', 140, 127]]);
    assert.equal(c.avisos.length, 1);
    assert.deepEqual(prever(notas, c).notas.map((n) => n.velocity), [30, 120, 127]);
    const baixo = transformarDinamica(notas, { offset: -50, limite: 'clamp' });
    assert.deepEqual(baixo.limitadas.map((l) => [l.id, l.desejado, l.aplicado]), [['a', -40, 1]]);
    assert.equal(transformarDinamica(notas, { limite: 'x' }).erro.codigo, K.OPCAO_INVALIDA);
});

// ---------- Monofonia ----------

test('perfil monofônico: detecta acordes e sobreposições por canal; tolerância', () => {
    const notas = [
        nota('a', 0, 100, 60), nota('b', 0, 100, 64), nota('c', 50, 100, 67), nota('d', 200, 50, 62), nota('e', 240, 50, 62), nota('f', 0, 100, 50, { channel: 1 }),
    ];
    const r = analisarMonofonia(notas);
    assert.deepEqual(r.acordes.map((x) => [x.ids, x.startFrame, x.endFrame, x.channel]), [[['a', 'b', 'c'], 0, 150, 0], [['d', 'e'], 200, 290, 0]]);
    assert.deepEqual(analisarMonofonia(notas, { toleranciaFrames: 15 }).acordes.map((x) => x.ids), [['a', 'b', 'c']]);
    assert.deepEqual(analisarMonofonia(notas, { voz: 'global' }).acordes[0].ids.sort(), ['a', 'b', 'c', 'f']);
    assert.deepEqual(analisarMonofonia(notas, { ids: ['d', 'e', 'f'] }).acordes.map((x) => x.ids), [['d', 'e']]);
});

test('escolher voz principal: aguda, grave e forte; removidas listadas e fora da seleção intactas', () => {
    const notas = [nota('a', 0, 100, 60, { velocity: 90 }), nota('b', 0, 100, 72, { velocity: 50 }), nota('c', 0, 100, 67, { velocity: 100 }), nota('s', 500, 50, 60)];
    const alta = escolherVozPrincipal(notas, { criterio: 'aguda' });
    assert.deepEqual(alta.mantidas, ['b']);
    assert.deepEqual(alta.removidas.map((r) => r.id), ['c', 'a']);
    assert.match(alta.removidas[0].motivo, /mantida "b"/);
    assert.deepEqual(prever(notas, alta).notas.map((n) => n.id), ['b', 's']);
    assert.deepEqual(escolherVozPrincipal(notas, { criterio: 'grave' }).mantidas, ['a']);
    assert.deepEqual(escolherVozPrincipal(notas, { criterio: 'forte' }).mantidas, ['c']);
    const parcial = escolherVozPrincipal(notas, { criterio: 'aguda', ids: ['a', 'c', 's'] });
    assert.deepEqual(parcial.removidas.map((r) => r.id), ['a']); // b fora da seleção: intacta
    assert.deepEqual(escolherVozPrincipal([nota('x', 0, 10, 60), nota('y', 20, 10, 62)], { criterio: 'aguda' }).comandos, []);
    assert.equal(escolherVozPrincipal(notas, { criterio: 'meio' }).erro.codigo, K.OPCAO_INVALIDA);
});

// ---------- Documento e histórico ----------

function cenario() {
    const a = incorporarAnalise(projetoExemplo(), {
        take: { sourceId: 'src-a', sourceHash: 'hash-a', startFrame: 0, endFrame: 96000, sampleRate: 48000, protocolVersion: '1', tool: 'bp', parameters: {}, origin: 'estimada' },
        score: {
            notes: [
                { id: 'n1', startFrame: 1010, durationFrames: 400, pitch: 60, velocity: 80, channel: 0 },
                { id: 'n2', startFrame: 2990, durationFrames: 400, pitch: 64, velocity: 80, channel: 0 },
                { id: 'n3', startFrame: 2990, durationFrames: 400, pitch: 72, velocity: 70, channel: 0 },
                { id: 'n4', startFrame: 6000, durationFrames: 2, pitch: 65, velocity: 80, channel: 0 },
            ],
            controls: [pedal('c1', 0, 127), pedal('c2', 5000, 0)],
        },
    }, gerar());
    const m = criarRevisaoManual(a.documento, a.scoreId, { ...gerar(), id: 'manual' });
    return { doc: m.documento, brutaId: a.scoreId };
}

test('transformação + inversa pelo histórico reconstitui a partitura; a bruta nunca muda', () => {
    const { doc, brutaId } = cenario();
    const antes = structuredClone(doc);
    const bruta = structuredClone(score(doc, brutaId));
    const notas = score(doc, 'manual').notes;
    const historico = criarHistorico({ documento: doc });
    let atual = doc;
    const passos = [
        quantizar(notas, { grade: { frames: 1000 } }),
        filtrarNotasCurtas(notas, { limiarFrames: 10 }),
        gerarPedal(notas, { channel: 0, periodoFrames: 4000 }),
    ];
    for (const t of passos) {
        const r = aplicarInterpretacao(atual, 'manual', t);
        assert.equal(r.ok, true, JSON.stringify(r.erro));
        assert.equal(r.vazio, false);
        const e = historico.executar(atual, r.direta, { rotulo: 'interpretar' });
        assert.deepEqual(e.documento, r.documento);
        atual = e.documento;
    }
    const m = score(atual, 'manual');
    assert.deepEqual(m.notes.map((n) => [n.id, n.startFrame]), [['n1', 1000], ['n2', 3000], ['n3', 3000]]);
    assert.equal(m.controls.length, 2 + 4);
    assert.deepEqual(score(atual, brutaId), bruta);
    for (let i = 0; i < passos.length; i += 1) atual = historico.desfazer(atual).documento;
    assert.deepEqual(atual, antes);
});

test('execução neutra: documento idêntico, sem entrada de histórico', () => {
    const { doc } = cenario();
    const notas = score(doc, 'manual').notes;
    for (const t of [quantizar(notas, { grade: { frames: 1000 }, forca: 0 }), filtrarNotasCurtas(notas, { limiarFrames: 0 }), transformarDinamica(notas), legato(notas, { ids: [] }), gerarPedal(notas, { ids: [], channel: 0, periodoFrames: 100 })]) {
        const r = aplicarInterpretacao(doc, 'manual', t);
        assert.equal(r.ok, true);
        assert.equal(r.vazio, true);
        assert.equal(r.documento, doc);
        assert.equal(r.direta, undefined);
    }
});

test('bruta é recusada; seleção parcial não altera externas nem controles', () => {
    const { doc, brutaId } = cenario();
    const notas = score(doc, 'manual').notes;
    const r = aplicarInterpretacao(doc, brutaId, quantizar(notas, { grade: { frames: 1000 } }));
    assert.equal(r.erro.codigo, CODIGOS_REVISAO.PARTITURA_BRUTA_IMUTAVEL);
    const ids = selecionarNotas(notas, { pitchMax: 62 });
    const ok = aplicarInterpretacao(doc, 'manual', quantizar(notas, { ids, grade: { frames: 1000 } }));
    const depois = score(ok.documento, 'manual');
    assert.deepEqual(depois.notes.filter((n) => !ids.includes(n.id)), notas.filter((n) => !ids.includes(n.id)));
    assert.deepEqual(depois.controls, score(doc, 'manual').controls);
    assert.equal(depois.notes.find((n) => n.id === 'n1').startFrame, 1000);
});

test('copia monofônica preserva a original, lista removidas e é uma só entrada de histórico', () => {
    const { doc } = cenario();
    const antes = structuredClone(doc);
    const r = criarCopiaMonofonica(doc, 'manual', { criterio: 'aguda', id: 'mono', ...gerar() });
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    assert.equal(r.scoreId, 'mono');
    assert.deepEqual(r.removidas.map((x) => x.id), ['n2']);
    assert.deepEqual(score(r.documento, 'manual'), score(doc, 'manual')); // original intacta
    assert.deepEqual(score(r.documento, 'mono').notes.map((n) => n.id), ['n1', 'n3', 'n4']);
    assert.equal(score(r.documento, 'mono').derivedFromScoreId, 'manual');
    const historico = criarHistorico({ documento: doc });
    const e = historico.executar(doc, r.direta, { rotulo: 'monofônico' });
    assert.deepEqual(e.documento, r.documento);
    assert.deepEqual(historico.desfazer(e.documento).documento, antes);
    assert.equal(criarCopiaMonofonica(doc, 'nada', { criterio: 'aguda' }).ok, false);
});
