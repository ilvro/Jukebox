import test from 'node:test';
import assert from 'node:assert/strict';

import { criarGeradorIdSequencial } from '../studio/projeto.mjs';
import { criarHistorico } from '../studio/historico.mjs';
import { lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';
import { CODIGOS_REVISAO, criarRevisaoManual, incorporarAnalise } from '../studio/instrumentos/revisoes.mjs';
import {
    CODIGOS_COMANDO_NOTAS as C,
    aplicarComandosAsNotas,
    aplicarComandosNotas,
    cmd,
    encontrarDuplicatas,
    selecionarNotas,
} from '../studio/instrumentos/notas-comandos.mjs';
import { projetoExemplo } from './instrumentos-exemplos.mjs';

const gerar = () => ({ gerarId: criarGeradorIdSequencial('g') });
const dados = (doc) => lerExtensaoInstrumentos(doc).dados;
const score = (doc, id) => dados(doc).scores.find((p) => p.id === id);
const nota = (id, startFrame, durationFrames, pitch, extra = {}) => ({ id, startFrame, durationFrames, pitch, velocity: 90, channel: 0, origin: 'manual', ...extra });

/** Projeto com a inferência bruta (3 notas + bend/CC64) e uma revisão manual copiada dela. */
function cenario() {
    const a = incorporarAnalise(projetoExemplo(), {
        take: { sourceId: 'src-a', sourceHash: 'hash-a', startFrame: 0, endFrame: 96000, sampleRate: 48000, protocolVersion: '1', tool: 'bp', parameters: {}, origin: 'estimada' },
        score: {
            notes: [
                { id: 'n1', startFrame: 0, durationFrames: 24000, pitch: 48, velocity: 80, channel: 0, confidence: 0.7 },
                { id: 'n2', startFrame: 24000, durationFrames: 24000, pitch: 64, velocity: 90, channel: 0 },
                { id: 'n3', startFrame: 24000, durationFrames: 24000, pitch: 64, velocity: 90, channel: 0 },
            ],
            controls: [{ id: 'c1', type: 'controle', controller: 64, frame: 0, channel: 0, value: 127 }, { id: 'c2', type: 'pitch-bend', frame: 100, channel: 0, value: -500 }],
        },
    }, { ...gerar(), });
    assert.equal(a.ok, true, JSON.stringify(a.erro));
    const m = criarRevisaoManual(a.documento, a.scoreId, { ...gerar(), id: 'manual' });
    assert.equal(m.ok, true);
    return { doc: m.documento, brutaId: a.scoreId };
}

// ---------- Núcleo puro ----------

test('corrigir oitava: transpor ±12 mantém IDs, marca manual e não toca nas outras', () => {
    const base = [nota('a', 0, 100, 48, { origin: 'inferida', confidence: 0.6 }), nota('b', 0, 100, 60, { origin: 'inferida' })];
    const r = aplicarComandosAsNotas(base, [cmd.transpor(['a'], 12)]);
    assert.equal(r.ok, true);
    assert.deepEqual(r.notas[0], { id: 'a', startFrame: 0, durationFrames: 100, pitch: 60, velocity: 90, channel: 0, origin: 'manual', confidence: 0.6 });
    assert.equal(r.notas[1].origin, 'inferida'); // fora do comando: intacta
    assert.deepEqual([r.alteradas, r.criadas, r.removidas], [['a'], [], []]);
    assert.equal(base[0].pitch, 48); // entrada não mutada
    assert.equal(aplicarComandosAsNotas(r.notas, [cmd.transpor(['a'], -12)]).notas[0].pitch, 48);
});

test('duplicata: encontrar e apagar uma de duas notas idênticas', () => {
    const base = [nota('a', 10, 100, 60), nota('b', 10, 100, 60), nota('c', 10, 100, 61)];
    assert.deepEqual(encontrarDuplicatas(base), [['a', 'b']]);
    const r = aplicarComandosAsNotas(base, [cmd.apagar(['b'])]);
    assert.deepEqual(r.notas.map((n) => n.id), ['a', 'c']);
    assert.deepEqual(r.removidas, ['b']);
    assert.deepEqual(encontrarDuplicatas(r.notas), []);
});

test('nota ausente: desenhar com ID dado, determinístico ou via gerarId', () => {
    const r = aplicarComandosAsNotas([nota('a', 0, 10, 60)], [cmd.adicionar([{ id: 'x', startFrame: 50, durationFrames: 20, pitch: 62, velocity: 70, channel: 1 }, { startFrame: 80, durationFrames: 5, pitch: 63, velocity: 70, channel: 1 }])]);
    assert.equal(r.ok, true);
    assert.deepEqual(r.notas.map((n) => [n.id, n.origin]), [['a', 'manual'], ['x', 'manual'], ['nota-3', 'manual']]);
    assert.deepEqual(r.criadas, ['x', 'nota-3']);
    const g = aplicarComandosAsNotas([], [cmd.adicionar([{ startFrame: 0, durationFrames: 1, pitch: 60, velocity: 1, channel: 0 }])], gerar());
    assert.match(g.notas[0].id, /g-/);
    assert.equal(aplicarComandosAsNotas([nota('a', 0, 10, 60)], [cmd.adicionar([{ id: 'a', startFrame: 0, durationFrames: 1, pitch: 60, velocity: 1, channel: 0 }])]).erro.codigo, C.ID_DUPLICADO);
});

test('mover por delta de quadros e semitons', () => {
    const r = aplicarComandosAsNotas([nota('a', 100, 50, 60)], [cmd.mover(['a'], { deltaFrames: -40, deltaPitch: 2 })]);
    assert.deepEqual([r.notas[0].startFrame, r.notas[0].pitch], [60, 62]);
    assert.equal(aplicarComandosAsNotas([nota('a', 100, 50, 60)], [cmd.mover(['a'], { deltaFrames: -101 })]).erro.codigo, C.QUADRO_INVALIDO);
    assert.equal(aplicarComandosAsNotas([nota('a', 100, 50, 125)], [cmd.transpor(['a'], 3)]).erro.codigo, C.ALTURA_FORA_DA_FAIXA);
    assert.equal(aplicarComandosAsNotas([nota('a', 100, 50, 1)], [cmd.transpor(['a'], -2)]).erro.codigo, C.ALTURA_FORA_DA_FAIXA);
});

test('dividir e unir: ida e volta restaura a nota original', () => {
    const original = nota('a', 1000, 4000, 60, { velocity: 77, origin: 'inferida' });
    const d = aplicarComandosAsNotas([original], [cmd.dividir('a', 2500)]);
    assert.equal(d.ok, true);
    assert.deepEqual(d.notas.map((n) => [n.id, n.startFrame, n.durationFrames, n.velocity, n.origin]), [['a', 1000, 1500, 77, 'manual'], ['a-d1', 2500, 2500, 77, 'manual']]);
    assert.deepEqual([d.criadas, d.alteradas], [['a-d1'], ['a']]);
    const u = aplicarComandosAsNotas(d.notas, [cmd.unir(['a-d1', 'a'])]);
    assert.equal(u.ok, true);
    assert.deepEqual(u.notas, [{ ...original, origin: 'manual' }]);
    assert.deepEqual(u.removidas, ['a-d1']);
    // Dividir de novo não colide com IDs existentes.
    const dd = aplicarComandosAsNotas(d.notas, [cmd.dividir('a', 1200)]);
    assert.deepEqual(dd.notas.map((n) => n.id), ['a', 'a-d2', 'a-d1']);
});

test('dividir fora da nota é erro (extremos incluídos)', () => {
    const base = [nota('a', 100, 100, 60)];
    for (const f of [100, 200, 50, 250, 150.5]) assert.equal(aplicarComandosAsNotas(base, [cmd.dividir('a', f)]).erro.codigo, C.DIVISAO_FORA_DA_NOTA, String(f));
});

test('unir: contíguas e sobrepostas; lacuna, altura/canal diferentes e conversão explícita', () => {
    const base = [nota('a', 0, 100, 60, { velocity: 50, confidence: 0.5 }), nota('b', 100, 50, 60), nota('c', 120, 100, 60), nota('d', 500, 10, 60), nota('e', 0, 10, 61), nota('f', 0, 10, 60, { channel: 3 })];
    const ok = aplicarComandosAsNotas(base, [cmd.unir(['c', 'a', 'b'])]);
    assert.deepEqual(ok.notas.find((n) => n.id === 'a'), { id: 'a', startFrame: 0, durationFrames: 220, pitch: 60, velocity: 50, channel: 0, origin: 'manual' }); // confiança removida
    assert.deepEqual(ok.removidas.sort(), ['b', 'c']);
    assert.equal(aplicarComandosAsNotas(base, [cmd.unir(['a', 'd'])]).erro.codigo, C.UNIAO_COM_LACUNA);
    assert.equal(aplicarComandosAsNotas(base, [cmd.unir(['a', 'e'])]).erro.codigo, C.UNIAO_INCOMPATIVEL);
    assert.equal(aplicarComandosAsNotas(base, [cmd.unir(['a', 'f'])]).erro.codigo, C.UNIAO_INCOMPATIVEL);
    assert.equal(aplicarComandosAsNotas(base, [cmd.unir(['a'])]).erro.codigo, C.SELECAO_VAZIA);
    const conv = aplicarComandosAsNotas(base, [cmd.unir(['a', 'e', 'f'], { pitch: 60, channel: 0 })]);
    assert.equal(conv.ok, true);
    assert.deepEqual(conv.notas.find((n) => n.id === 'a').durationFrames, 100);
    assert.equal(aplicarComandosAsNotas(base, [cmd.unir(['a', 'e'], { pitch: 200 })]).erro.codigo, C.ALTURA_FORA_DA_FAIXA);
});

test('editar velocidade e duração: absoluto, relativo e sem clamp silencioso', () => {
    const base = [nota('a', 0, 100, 60, { velocity: 100 }), nota('b', 0, 100, 61, { velocity: 10 })];
    const r = aplicarComandosAsNotas(base, [cmd.editar(['a'], { velocity: 64, deltaDurationFrames: 20 })]);
    assert.deepEqual([r.notas[0].velocity, r.notas[0].durationFrames], [64, 120]);
    assert.equal(aplicarComandosAsNotas(base, [cmd.editar(['a', 'b'], { deltaVelocity: 30 })]).erro.codigo, C.VELOCIDADE_FORA_DA_FAIXA); // a iria a 130
    assert.equal(aplicarComandosAsNotas(base, [cmd.editar(['b'], { deltaVelocity: -10 })]).erro.codigo, C.VELOCIDADE_FORA_DA_FAIXA); // 0
    assert.equal(aplicarComandosAsNotas(base, [cmd.editar(['a'], { durationFrames: 0 })]).erro.codigo, C.DURACAO_INVALIDA);
    assert.equal(aplicarComandosAsNotas(base, [cmd.editar(['a'], { deltaDurationFrames: -100 })]).erro.codigo, C.DURACAO_INVALIDA);
    assert.equal(aplicarComandosAsNotas(base, [cmd.editar(['a'], { velocity: 5, deltaVelocity: 1 })]).erro.codigo, C.COMANDO_INVALIDO);
    assert.equal(aplicarComandosAsNotas(base, [cmd.editar(['a'], {})]).erro.codigo, C.COMANDO_INVALIDO);
});

test('editar canal: absoluto, preserva id e confiança, recusa fora de 0-15', () => {
    const base = [nota('a', 0, 100, 60, { origin: 'inferida', confidence: 0.7 }), nota('b', 0, 100, 61)];
    const r = aplicarComandosAsNotas(base, [cmd.editar(['a'], { channel: 9 })]);
    assert.equal(r.ok, true);
    assert.deepEqual(r.notas.find((n) => n.id === 'a'), { ...base[0], channel: 9, origin: 'manual' });
    assert.equal(r.notas.find((n) => n.id === 'b').channel, 0);
    assert.equal(aplicarComandosAsNotas(base, [cmd.editar(['a'], { channel: 16 })]).erro.codigo, C.CANAL_INVALIDO);
    assert.equal(aplicarComandosAsNotas(base, [cmd.editar(['a'], { channel: -1 })]).erro.codigo, C.CANAL_INVALIDO);
});

test('lote: um erro no meio não deixa efeito parcial e o caminho aponta o comando', () => {
    const base = [nota('a', 0, 100, 60), nota('b', 0, 100, 62)];
    const copia = JSON.stringify(base);
    const r = aplicarComandosAsNotas(base, [cmd.transpor(['a'], 1), cmd.apagar(['b']), cmd.mover(['b'], { deltaPitch: 1 })]);
    assert.equal(r.ok, false);
    assert.equal(r.erro.caminho, 'comandos[2]');
    assert.equal(r.erro.codigo, C.NOTA_INEXISTENTE); // b já foi apagado pelo comando anterior
    assert.equal(JSON.stringify(base), copia);
    assert.equal(aplicarComandosAsNotas(base, []).ok, false);
    assert.equal(aplicarComandosAsNotas(base, [{ tipo: 'xyz' }]).erro.codigo, C.COMANDO_INVALIDO);
    assert.equal(aplicarComandosAsNotas(base, [cmd.apagar([])]).erro.codigo, C.SELECAO_VAZIA);
    // Comandos seguintes enxergam os anteriores.
    const ok = aplicarComandosAsNotas(base, [cmd.dividir('a', 50), cmd.transpor(['a-d1'], 12)]);
    assert.deepEqual(ok.notas.map((n) => [n.id, n.pitch]), [['a', 60], ['a-d1', 72], ['b', 62]]);
});

test('seleção por altura, faixa de tempo, canal e velocidade; só devolve IDs ordenados', () => {
    const base = [nota('a', 0, 100, 60), nota('b', 100, 100, 72), nota('c', 150, 100, 60, { channel: 2, velocity: 20 }), nota('d', 300, 10, 48)];
    assert.deepEqual(selecionarNotas(base, { pitchMin: 60, pitchMax: 72 }), ['a', 'c', 'b'].sort((x, y) => base.find((n) => n.id === x).startFrame - base.find((n) => n.id === y).startFrame));
    assert.deepEqual(selecionarNotas(base, { startFrame: 90, endFrame: 160 }), ['a', 'b', 'c']);
    assert.deepEqual(selecionarNotas(base, { startFrame: 100, endFrame: 150 }), ['b']);
    assert.deepEqual(selecionarNotas(base, { startFrame: 90, endFrame: 260, modo: 'dentro' }), ['b', 'c']);
    assert.deepEqual(selecionarNotas(base, { startFrame: 90, endFrame: 260, modo: 'inicio' }), ['b', 'c']);
    assert.deepEqual(selecionarNotas(base, { channel: 2 }), ['c']);
    assert.deepEqual(selecionarNotas(base, { velocityMax: 50 }), ['c']);
    assert.deepEqual(selecionarNotas(base, { pitch: undefined, ids: ['d', 'a'] }), ['a', 'd']);
    assert.deepEqual(selecionarNotas(base, { pitchMin: 100 }), []);
});

// ---------- Documento, histórico e partitura bruta ----------

test('partitura inferida bruta é imutável e orienta criar revisão manual', () => {
    const { doc, brutaId } = cenario();
    const r = aplicarComandosNotas(doc, brutaId, [cmd.apagar(['n1'])]);
    assert.equal(r.ok, false);
    assert.equal(r.erro.codigo, CODIGOS_REVISAO.PARTITURA_BRUTA_IMUTAVEL);
    assert.match(r.erro.mensagem, /criarRevisaoManual/);
    assert.equal(aplicarComandosNotas(doc, 'nada', [cmd.apagar(['n1'])]).erro.codigo, CODIGOS_REVISAO.INEXISTENTE);
});

test('lote vira uma entrada de histórico: desfazer/refazer restauram notas e controles sem tocar a bruta', () => {
    const { doc, brutaId } = cenario();
    const antes = structuredClone(doc);
    const bruta = structuredClone(score(doc, brutaId));
    const controles = structuredClone(score(doc, 'manual').controls);
    const r = aplicarComandosNotas(doc, 'manual', [
        cmd.transpor(['n1'], 12), cmd.apagar(['n3']), cmd.adicionar([{ id: 'novo', startFrame: 48000, durationFrames: 12000, pitch: 67, velocity: 85, channel: 0 }]), cmd.dividir('n2', 36000),
    ], gerar());
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    const m = score(r.documento, 'manual');
    assert.deepEqual(m.controls, controles); // CC64 e bend intactos
    assert.equal(m.revision, 2);
    assert.deepEqual(r.alteradas.sort(), ['n1', 'n2']);
    assert.deepEqual(score(r.documento, brutaId), bruta); // bruta intacta (inclusive revisão)
    assert.equal(m.notes.find((n) => n.id === 'n1').pitch, 60);
    assert.equal(m.notes.every((n) => n.origin === 'manual'), true);

    const historico = criarHistorico({ documento: doc });
    const e = historico.executar(doc, r.direta, { rotulo: 'corrigir notas' });
    assert.equal(e.ok, true, JSON.stringify(e.erro));
    assert.deepEqual(e.documento, r.documento);
    const d = historico.desfazer(e.documento);
    assert.deepEqual(d.documento, antes);
    assert.equal(historico.desfazer(d.documento).ok, false); // uma única entrada para o lote inteiro
    const f = historico.refazer(d.documento);
    assert.deepEqual(f.documento, r.documento);
});

test('seleção parcial: só as notas selecionadas mudam', () => {
    const { doc } = cenario();
    const ids = selecionarNotas(score(doc, 'manual').notes, { pitchMax: 50 });
    assert.deepEqual(ids, ['n1']);
    const r = aplicarComandosNotas(doc, 'manual', [cmd.transpor(ids, 12)]);
    const antes = score(doc, 'manual').notes;
    const depois = score(r.documento, 'manual').notes;
    assert.deepEqual(depois.filter((n) => n.id !== 'n1'), antes.filter((n) => n.id !== 'n1'));
    assert.equal(depois.find((n) => n.id === 'n1').pitch, 60);
});

test('erro de validação no documento não gera comandos nem documento novo', () => {
    const { doc } = cenario();
    const r = aplicarComandosNotas(doc, 'manual', [cmd.transpor(['n1'], 12), cmd.editar(['n2'], { velocity: 200 })]);
    assert.equal(r.ok, false);
    assert.equal(r.documento, undefined);
    assert.equal(r.direta, undefined);
    assert.equal(r.erro.caminho, 'comandos[1]');
    assert.deepEqual(score(doc, 'manual').notes.find((n) => n.id === 'n1').pitch, 48);
});

test('comandos de controle: adicionar/remover validam e só rodam quando explícitos', () => {
    const ctl = [{ id: 'c1', type: 'controle', controller: 64, frame: 0, channel: 0, value: 127 }];
    const r = aplicarComandosAsNotas([], [cmd.adicionarControles([{ type: 'pitch-bend', frame: 10, channel: 0, value: -100 }]), cmd.removerControles(['c1'])], { controles: ctl });
    assert.equal(r.ok, true);
    assert.deepEqual(r.controles.map((c) => c.id), ['ctl-2']);
    assert.deepEqual([r.controlesCriados, r.controlesRemovidos], [['ctl-2'], ['c1']]);
    assert.equal(aplicarComandosAsNotas([], [cmd.adicionarControles([{ type: 'pitch-bend', frame: 10, channel: 0, value: 9000 }])]).erro.codigo, C.CONTROLE_INVALIDO);
    assert.equal(aplicarComandosAsNotas([], [cmd.removerControles(['x'])]).erro.codigo, C.CONTROLE_INEXISTENTE);
    assert.equal(aplicarComandosAsNotas([], [cmd.adicionarControles([{ id: 'c1', type: 'programa', frame: 0, channel: 0, value: 1 }])], { controles: ctl }).erro.codigo, C.ID_DUPLICADO);
    assert.deepEqual(aplicarComandosAsNotas([nota('a', 0, 10, 60)], [cmd.transpor(['a'], 1)], { controles: ctl }).controles, ctl);
});
