import test from 'node:test';
import assert from 'node:assert/strict';

import { criarGeradorIdSequencial, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { criarSessaoEdicao } from '../studio/gestos.mjs';
import { valorEfetivo } from '../studio/automacao.mjs';
import {
    CODIGOS_AUTOMACAO_GESTO,
    curvaVisivel,
    lerQuadroOuTempo,
    lerValorAutomacao,
    planejarApagarPontos,
    planejarCriarPonto,
    planejarInterpolacao,
    planejarMoverPontos,
    planejarPropriedadePonto,
    pontosVisiveis,
    valorParaY,
    yParaValor,
} from '../studio/automacao-gestos.mjs';

const opc = { gerarId: criarGeradorIdSequencial('g'), agora: () => '2026-12-13T00:00:00.000Z' };
const pt = (frame, valor, interpolacao = 'linear', parametro = 'gain') => ({ parametro, frame, valor, interpolacao });

function projetoCom(automation = []) {
    return criarProjeto({ id: 'prj', tracks: [criarPista({ id: 'p1', automation }, opc), criarPista({ id: 'p2' }, opc)] }, opc);
}
const aplicar = (proj, plano) => {
    assert.equal(plano.ok, true, JSON.stringify(plano));
    const r = aplicarComando(proj, plano.comando, opc);
    assert.equal(r.ok, true);
    return r;
};

test('conversão valor↔y é inversa dentro da faixa e recorta fora dela', () => {
    for (const [par, v] of [['gain', 0], ['gain', 1], ['gain', 2], ['pan', -1], ['pan', 0.25], ['pan', 1]]) {
        assert.equal(yParaValor(par, valorParaY(par, v, 64), 64), v);
    }
    assert.equal(valorParaY('gain', 1, 64), 32);
    assert.equal(valorParaY('gain', 9, 64), 0);
    assert.equal(yParaValor('gain', -50, 64), 2);
    assert.equal(yParaValor('pan', 500, 64), -1);
});

test('criar ponto valida pista, parâmetro, quadro e valor; ponto igual é sem mudança', () => {
    const proj = projetoCom([pt(100, 0.5)]);
    const base = { pistaId: 'p1', parametro: 'gain', frame: 200, valor: 0.8 };
    assert.equal(planejarCriarPonto(proj, base).comando.interpolacao, 'linear');
    for (const ruim of [
        { ...base, pistaId: 'zz' }, { ...base, parametro: 'tom' }, { ...base, frame: -1 }, { ...base, frame: 1.5 },
        { ...base, valor: -0.1 }, { ...base, parametro: 'pan', valor: 1.5 }, { ...base, interpolacao: 'spline' },
    ]) assert.equal(planejarCriarPonto(proj, ruim).ok, false);
    assert.equal(planejarCriarPonto(proj, { ...base, frame: 100, valor: 0.5 }).erro.codigo, 'SEM_MUDANCA');
    assert.equal(planejarCriarPonto(proj, { ...base, frame: 100, valor: 0.6 }).ok, true);
    assert.equal(planejarCriarPonto(proj, { ...base, pistaId: 'zz' }).erro.codigo, CODIGOS_AUTOMACAO_GESTO.PISTA_INEXISTENTE);
});

test('mover vários pontos é um lote: um desfazer restaura tudo, e o valor efetivo acompanha', () => {
    const proj = projetoCom([pt(100, 0.5), pt(200, 1), pt(900, 0.2, 'degrau')]);
    let doc = proj;
    const sessao = criarSessaoEdicao({ obterDocumento: () => doc, registrar: (d) => { doc = d; return true; } });
    const plano = planejarMoverPontos(doc, { pistaId: 'p1', parametro: 'gain', frames: [200, 100], deltaFrames: 300, deltaValor: 0.25 });
    assert.equal(plano.ok, true);
    assert.equal(plano.comando.tipo, 'lote');
    assert.deepEqual(plano.frames, [400, 500]);
    assert.equal(sessao.executar(plano.comando, 'Mover pontos').ok, true);
    const pontos = doc.tracks[0].automation;
    assert.deepEqual(pontos.map((p) => [p.frame, p.valor]), [[400, 0.75], [500, 1.25], [900, 0.2]]);
    assert.equal(valorEfetivo(pontos, 'gain', 1, 500), 1.25);
    assert.equal(sessao.tamanho().desfazer, 1);
    assert.equal(sessao.desfazer().ok, true);
    assert.deepEqual(doc.tracks[0].automation, proj.tracks[0].automation);
    assert.equal(sessao.refazer().ok, true);
    assert.equal(doc.tracks[0].automation.length, 3);
});

test('mover respeita limites (quadro 0, faixa do valor), colisão, snap e mudança nula', () => {
    const proj = projetoCom([pt(100, 0.5), pt(200, 1.9), pt(300, 0.1)]);
    const mover = (extra) => planejarMoverPontos(proj, { pistaId: 'p1', parametro: 'gain', frames: [100], deltaFrames: 0, ...extra });
    assert.equal(mover({ deltaFrames: -5000 }).frames[0], 0);
    assert.equal(mover({ deltaFrames: 100 }).erro.codigo, CODIGOS_AUTOMACAO_GESTO.COLISAO);
    assert.equal(mover({}).erro.codigo, 'SEM_MUDANCA');
    assert.equal(mover({ frames: [999] }).erro.codigo, CODIGOS_AUTOMACAO_GESTO.PONTO_INEXISTENTE);
    assert.equal(mover({ frames: [] }).erro.codigo, 'SEM_SELECAO');
    const so = mover({ frames: [200], deltaValor: 5 });
    assert.equal(so.comando.tipo, 'ponto-automacao', 'sem mudar de quadro não remove nada');
    assert.equal(so.comando.valor, 2, 'o valor não passa do máximo da faixa');
    assert.equal(mover({ frames: [200], deltaValor: -9 }).comando.valor, 0);
    const pan = planejarMoverPontos(projetoCom([pt(10, 0.9, 'linear', 'pan')]), { pistaId: 'p1', parametro: 'pan', frames: [10], deltaFrames: 0, deltaValor: 1 });
    assert.equal(pan.comando.valor, 1);
    // Snap: 148 fica a 2 quadros do alvo 150; fora da tolerância não gruda; alvo ocupado por selecionado é ignorado.
    assert.equal(mover({ deltaFrames: 48, snapAlvos: [150], toleranciaFrames: 3 }).frames[0], 150);
    assert.equal(mover({ deltaFrames: 40, snapAlvos: [150], toleranciaFrames: 3 }).frames[0], 140);
    assert.equal(mover({ deltaFrames: 48, snapAlvos: [150], toleranciaFrames: 3 }).snap, 150);
});

test('apagar e trocar interpolação em lote; interpolação igual não faz nada', () => {
    const proj = projetoCom([pt(100, 0.5), pt(200, 1, 'degrau'), pt(300, 0.2)]);
    const apagar = planejarApagarPontos(proj, 'p1', 'gain', [100, 300]);
    assert.deepEqual(aplicar(proj, apagar).documento.tracks[0].automation.map((p) => p.frame), [200]);
    assert.equal(planejarApagarPontos(proj, 'p1', 'gain', [5]).ok, false);
    assert.equal(planejarApagarPontos(proj, 'p1', 'pan', [100]).ok, false);
    const troca = planejarInterpolacao(proj, 'p1', 'gain', [100, 200], 'degrau');
    assert.equal(troca.comando.tipo, 'ponto-automacao', 'só o ponto que muda entra no comando');
    assert.deepEqual(aplicar(proj, troca).documento.tracks[0].automation.map((p) => p.interpolacao), ['degrau', 'degrau', 'linear']);
    assert.equal(planejarInterpolacao(proj, 'p1', 'gain', [200], 'degrau').erro.codigo, 'SEM_MUDANCA');
    assert.equal(planejarInterpolacao(proj, 'p1', 'gain', [200], 'curva').ok, false);
});

test('texto digitado: quadro, tempo e valor (ganho em dB)', () => {
    assert.equal(lerQuadroOuTempo('4800', 48000), 4800);
    assert.equal(lerQuadroOuTempo('1,5 s', 48000), 72000);
    assert.equal(lerQuadroOuTempo('250ms', 48000), 12000);
    assert.equal(lerQuadroOuTempo('1:02.5', 48000), 62.5 * 48000);
    for (const ruim of ['', '-3', '1.5', 'abc', '1e9', '99999999999999999999']) assert.equal(lerQuadroOuTempo(ruim, 48000), null, ruim);
    assert.equal(lerValorAutomacao('0,5', 'gain'), 0.5);
    assert.equal(lerValorAutomacao('-6 dB', 'gain'), 0.501187);
    assert.equal(lerValorAutomacao('0 dB', 'gain'), 1);
    assert.equal(lerValorAutomacao('-0.3', 'pan'), -0.3);
    for (const [t, p] of [['', 'gain'], ['-1', 'gain'], ['1.1', 'pan'], ['x', 'pan'], ['-6 dB', 'pan']]) assert.equal(lerValorAutomacao(t, p), null);
});

test('propriedade do ponto: valor substitui, quadro move; quadro ocupado é recusado', () => {
    const proj = projetoCom([pt(48000, 0.5, 'degrau'), pt(96000, 1)]);
    const ref = { pistaId: 'p1', parametro: 'gain', frame: 48000 };
    const valor = planejarPropriedadePonto(proj, ref, 'valor', '-6 dB');
    assert.equal(valor.comando.interpolacao, 'degrau');
    assert.equal(planejarPropriedadePonto(proj, ref, 'valor', '0.5').erro.codigo, 'SEM_MUDANCA');
    assert.equal(planejarPropriedadePonto(proj, ref, 'valor', '-1').ok, false);
    const mover = planejarPropriedadePonto(proj, ref, 'frame', '1.5s');
    assert.deepEqual(aplicar(proj, mover).documento.tracks[0].automation.map((p) => p.frame), [72000, 96000]);
    assert.equal(planejarPropriedadePonto(proj, ref, 'frame', '2s').erro.codigo, CODIGOS_AUTOMACAO_GESTO.COLISAO);
    assert.equal(planejarPropriedadePonto(proj, ref, 'frame', 'x').ok, false);
});

test('curva e pontos visíveis só cobrem a janela, com o valor correto nas bordas', () => {
    const pts = [pt(1000, 0.5), pt(2000, 1.5), pt(900000, 0.1), pt(5, 0.3, 'linear', 'pan')];
    const janela = { inicioFrame: 1500, fimFrame: 3000 };
    const curva = curvaVisivel(pts, 'gain', 1, janela);
    assert.equal(curva[0].frame, 1500);
    assert.equal(curva.at(-1).frame, 3000);
    for (const v of curva) assert.equal(v.valor, valorEfetivo(pts, 'gain', 1, v.frame));
    assert.ok(curva.every((v) => v.frame >= 1500 && v.frame <= 3000));
    assert.deepEqual(pontosVisiveis(pts, 'gain', janela).map((p) => p.frame), [2000]);
    assert.deepEqual(curvaVisivel([], 'pan', 0.2, janela), [{ frame: 1500, valor: 0.2 }, { frame: 3000, valor: 0.2 }]);
});
