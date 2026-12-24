import { test } from 'node:test';
import assert from 'node:assert/strict';
import { congelarComposicao, estadoInicialPedidos, reduzir } from '../adaptativa/pedidos.mjs';
import { ganhoEfetivo, ganhosDoEstado } from '../adaptativa/curvas.mjs';
import { dadosCasaVazia, TAXA_CASA_VAZIA as TAXA } from './fixtures/adaptativa-casa-vazia.mjs';

const s = (segundos) => Math.round(segundos * TAXA);

/** Só a regra padrão (compasso, 2 pulsos = 1 s), salvo se a fixture trouxer outra. */
function composicao(mudar = (d) => d) {
    const d = dadosCasaVazia();
    d.transitions = d.transitions.filter((t) => t.id === 'padrao');
    const r = congelarComposicao(mudar(d) ?? d, TAXA);
    assert.equal(r.ok, true);
    return r.composicao;
}
/** Aplica eventos em sequência e guarda cada redução. */
function roteiro(comp, ...eventos) {
    let estado = estadoInicialPedidos();
    const passos = eventos.map((ev) => {
        const r = reduzir(comp, estado, ev);
        estado = r.estado;
        return r;
    });
    return { estado, passos, ultimo: passos.at(-1) };
}
const INICIAR = { tipo: 'iniciar' };
const pedir = (segundos, destino, extra = {}) => ({ tipo: 'pedir', quadro: s(segundos), pedidoId: `${destino}@${segundos}`, destino, ...extra });
const em = (tipo, segundos) => ({ tipo, quadro: s(segundos) });
const ganhosEm = (comp, estado, quadro) => Object.fromEntries(comp.layers.map((c) => [c.id, ganhoEfetivo(estado.linha, c.id, quadro)]));

test('pedido de tensão em 5,3 s é agendado para 6 s e vira estado estável ao fim do fade', () => {
    const comp = composicao();
    const { estado, passos } = roteiro(comp, INICIAR, pedir(5.3, 'tensao'));
    assert.equal(passos[0].intencoes[0].tipo, 'iniciar');
    assert.deepEqual([passos[1].resultado.codigo, passos[1].resultado.fronteira.quadroExecucao], ['AGENDADO', s(6)]);
    assert.deepEqual(passos[1].intencoes.map((i) => [i.tipo, i.aPartirDe]), [['reprogramar', s(6)]]);
    assert.deepEqual([estado.fase, estado.estavel, estado.pendente.destino], ['tocando', 'exploracao', 'tensao']);

    const meio = reduzir(comp, estado, em('avancar', 6.5)).estado;
    assert.deepEqual([meio.fase, meio.estavel, meio.pendente], ['transicionando', null, null]);
    assert.deepEqual([meio.transicao.de, meio.transicao.para], ['exploracao', 'tensao']);
    const fim = reduzir(comp, meio, em('avancar', 7)).estado;
    assert.deepEqual([fim.fase, fim.estavel, fim.transicao], ['tocando', 'tensao', null]);
    assert.deepEqual(ganhosEm(comp, fim, s(7)), ganhosDoEstado(comp, 'tensao'));
});

test('antes da mesma borda só a última intenção vale', () => {
    const comp = composicao();
    const { estado, passos } = roteiro(comp, INICIAR, pedir(4.2, 'tensao'), pedir(4.6, 'combate'), pedir(5, 'desfecho'));
    assert.deepEqual(passos.slice(1).map((p) => p.resultado.codigo), ['AGENDADO', 'SUBSTITUIDO', 'SUBSTITUIDO']);
    assert.equal(estado.pendente.destino, 'desfecho');
    assert.equal(estado.linha.length, 2, 'nenhum envelope dos pedidos substituídos');
    assert.deepEqual(ganhosEm(comp, estado, s(8)), ganhosDoEstado(comp, 'desfecho'));

    // tensão → combate → volta ao atual: nada sobra
    const volta = roteiro(comp, INICIAR, pedir(4.2, 'tensao'), pedir(4.6, 'combate'), pedir(5, 'exploracao'));
    assert.equal(volta.ultimo.resultado.codigo, 'PENDENCIA_CANCELADA');
    assert.equal(volta.estado.pendente, null);
    assert.deepEqual(ganhosEm(comp, volta.estado, s(8)), ganhosDoEstado(comp, 'exploracao'));
    assert.equal(volta.ultimo.intencoes[0].aPartirDe, s(6), 'o envelope agendado é desfeito na fronteira dele');
});

test('pedido idêntico é idempotente e não reagenda', () => {
    const comp = composicao();
    const { passos, estado } = roteiro(comp, INICIAR, pedir(4.2, 'tensao'), pedir(4.6, 'tensao'), pedir(4.7, 'exploracao'), pedir(4.8, 'exploracao'));
    assert.equal(passos[2].resultado.codigo, 'JA_PENDENTE');
    assert.equal(passos[2].resultado.fronteira.quadroExecucao, s(6));
    assert.deepEqual(passos[2].intencoes, []);
    assert.deepEqual([passos[4].resultado.codigo, passos[4].intencoes.length], ['JA_NO_ESTADO', 0]);
    assert.equal(estado.pendente, null);
});

test('novo pedido durante o fade parte da mistura, com a regra do destino em curso', () => {
    const comp = composicao((d) => {
        d.transitions.push({ id: 'volta', from: 'tensao', to: 'exploracao', boundary: 'beat', durationFrames: s(0.5), curve: 'linear', priority: 0 });
    });
    const { estado, ultimo } = roteiro(comp, INICIAR, pedir(5.3, 'tensao'), pedir(6.2, 'exploracao'));
    assert.equal(ultimo.resultado.codigo, 'AGENDADO');
    assert.equal(estado.pendente.regraId, 'volta');
    assert.equal(estado.pendente.inicio, s(6.5));
    assert.equal(estado.transicao.para, 'tensao');
    const corte = s(6.5);
    assert.ok(ganhoEfetivo(estado.linha, 'cordas', corte) > 0 && ganhoEfetivo(estado.linha, 'cordas', corte) < ganhosDoEstado(comp, 'tensao').cordas);
    const meio = reduzir(comp, estado, em('avancar', 6.7)).estado;
    assert.deepEqual([meio.transicao.de, meio.transicao.para, meio.estavel], [null, 'exploracao', null]);
    const fim = reduzir(comp, meio, em('avancar', 7)).estado;
    assert.equal(fim.estavel, 'exploracao');
    // pedir o destino já em curso não agenda nada
    assert.equal(roteiro(comp, INICIAR, pedir(5.3, 'tensao'), pedir(6.2, 'tensao')).ultimo.resultado.codigo, 'JA_NO_ESTADO');
});

test('dentro da antecedência o pedido está confirmado: o seguinte o sucede em vez de trocá-lo', () => {
    const comp = composicao();
    const { estado, ultimo } = roteiro(comp, INICIAR, pedir(5.3, 'tensao'), pedir(5.95, 'combate'));
    assert.equal(estado.transicao.para, 'tensao');
    assert.deepEqual([estado.pendente.destino, estado.pendente.inicio], ['combate', s(8)]);
    assert.equal(ultimo.resultado.fronteira.motivo, 'antecedencia-insuficiente');
    assert.equal(roteiro(comp, INICIAR, pedir(5.3, 'tensao'), em('cancelar', 5.95)).ultimo.resultado.codigo, 'SEM_PENDENCIA');
});

test('cancelar e agora', () => {
    const comp = composicao();
    const c = roteiro(comp, INICIAR, pedir(4.5, 'tensao'), em('cancelar', 5));
    assert.deepEqual([c.ultimo.resultado.codigo, c.estado.pendente, c.estado.linha.length], ['PENDENCIA_CANCELADA', null, 1]);
    const a = roteiro(comp, INICIAR, pedir(4.5, 'tensao'), em('agora', 5));
    assert.deepEqual([a.ultimo.resultado.codigo, a.ultimo.resultado.fronteira.motivo], ['ANTECIPADO', 'imediata-possivel']);
    assert.equal(a.estado.pendente.inicio, s(5.1));
    assert.equal(a.estado.pendente.fim, s(6.1), 'mantém a duração da regra');
    assert.deepEqual(a.ultimo.intencoes.map((i) => i.aPartirDe), [s(5.1)]);
    assert.equal(roteiro(comp, INICIAR, em('agora', 1)).ultimo.resultado.codigo, 'SEM_PENDENCIA');
});

test('prioridade: manual vence regra; regras em conflito no mesmo instante são erro em qualquer ordem', () => {
    const comp = composicao();
    const regra = { origem: 'regra', quadroPedido: s(4.5) };
    const m = roteiro(comp, INICIAR, pedir(4.4, 'tensao'), pedir(4.5, 'combate', regra));
    assert.deepEqual([m.ultimo.resultado.codigo, m.estado.pendente.destino], ['PRIORIDADE_INFERIOR', 'tensao']);
    assert.equal(roteiro(comp, INICIAR, pedir(4.5, 'combate', regra), pedir(4.6, 'tensao')).estado.pendente.destino, 'tensao');
    for (const [x, y] of [['tensao', 'combate'], ['combate', 'tensao']]) {
        const r = roteiro(comp, INICIAR, pedir(4.5, x, regra), pedir(4.5, y, regra));
        assert.deepEqual([r.ultimo.resultado.codigo, r.estado.pendente, r.estado.linha.length], ['CONFLITO_AUTOMATICO', null, 1]);
    }
    // a mesma intenção pedida à mão passa a resistir às regras
    const assumido = roteiro(comp, INICIAR, pedir(4.5, 'combate', regra), pedir(4.6, 'combate'), pedir(4.7, 'tensao', { origem: 'regra' }));
    assert.equal(assumido.ultimo.resultado.codigo, 'PRIORIDADE_INFERIOR');
});

test('encerrar passa pelo desfecho, silencia na volta do loop e termina; saída vence pedidos comuns', () => {
    const comp = composicao();
    const r = roteiro(comp, INICIAR, pedir(4.5, 'tensao'), em('encerrar', 5), pedir(5.2, 'combate'));
    assert.equal(r.passos[2].resultado.codigo, 'ENCERRANDO');
    assert.equal(r.ultimo.resultado.codigo, 'ENCERRANDO');
    assert.equal(r.ultimo.resultado.ok, false);
    assert.deepEqual([r.estado.fase, r.estado.pendente.destino], ['encerrando', 'desfecho']);
    assert.deepEqual(ganhosEm(comp, r.estado, s(10)), ganhosDoEstado(comp, 'desfecho'));
    assert.deepEqual(r.estado.encerramento, { inicio: s(16), fim: s(18) });
    const quase = reduzir(comp, r.estado, em('avancar', 17.9)).estado;
    assert.deepEqual([quase.fase, quase.estavel], ['encerrando', 'desfecho']);
    const fim = reduzir(comp, quase, em('avancar', 18));
    assert.deepEqual([fim.estado.fase, fim.resultado.codigo, fim.intencoes], ['parado', 'ENCERRADA', [{ tipo: 'parar' }]]);

    // sem estado de saída: só o fade; dá para desistir antes dele
    const semSaida = composicao((d) => { d.exit = null; });
    const x = roteiro(semSaida, INICIAR, em('encerrar', 5), em('cancelar', 6));
    assert.equal(x.passos[1].estado.encerramento.inicio, s(16));
    assert.deepEqual([x.estado.fase, x.estado.encerramento, x.estado.linha.length], ['tocando', null, 1]);
});

test('parada vence tudo, limpa o futuro e é idempotente; depois dela só iniciar vale', () => {
    const comp = composicao();
    const r = roteiro(comp, INICIAR, em('encerrar', 5), { tipo: 'parar' }, { tipo: 'parar' }, pedir(7, 'tensao'), em('avancar', 8));
    assert.deepEqual(r.passos[2].intencoes, [{ tipo: 'parar' }]);
    assert.deepEqual([r.passos[3].resultado.codigo, r.passos[3].intencoes.length], ['JA_PARADO', 0]);
    assert.deepEqual(r.passos.slice(4).map((p) => [p.resultado.codigo, p.intencoes.length]), [['NAO_INICIADA', 0], ['NAO_INICIADA', 0]]);
    assert.deepEqual([r.estado.pendente, r.estado.encerramento, r.estado.transicao], [null, null, null]);
    assert.equal(reduzir(comp, r.estado, INICIAR).estado.fase, 'tocando');
});

test('pausa congela pendência e posição; pedir pausado muda só o que virá', () => {
    const comp = composicao();
    const r = roteiro(comp, INICIAR, pedir(5.3, 'tensao'), em('pausar', 5.5), em('avancar', 60), pedir(99, 'combate'), { tipo: 'retomar' }, em('avancar', 6.5));
    assert.deepEqual([r.passos[3].estado.fase, r.passos[3].estado.quadro, r.passos[3].estado.pendente.destino], ['pausado', s(5.5), 'tensao']);
    assert.equal(r.passos[4].estado.fase, 'pausado');
    assert.equal(r.passos[4].resultado.fronteira.quadroExecucao, s(6));
    assert.deepEqual(r.passos[5].intencoes, [{ tipo: 'retomar' }]);
    assert.equal(r.passos[5].estado.fase, 'tocando');
    assert.equal(r.estado.transicao.para, 'combate');
    assert.equal(roteiro(comp, INICIAR, { tipo: 'retomar' }).ultimo.resultado.codigo, 'NAO_PAUSADA');
});

test('recusas não mudam a pendência: estado inexistente, marcador sem visita', () => {
    const comp = composicao((d) => {
        d.loop = { startFrame: s(8), endFrame: s(16) };
        d.transitions.push({ id: 'm', from: 'exploracao', to: 'combate', boundary: 'marker', markerId: 'ponte', markerFallback: 'error', durationFrames: 0, curve: 'linear', priority: 0 });
    });
    const r = roteiro(comp, INICIAR, pedir(9, 'tensao'), pedir(9.1, 'nada'), pedir(9.2, 'combate'));
    assert.deepEqual(r.passos.slice(2).map((p) => p.resultado.codigo), ['ESTADO_INEXISTENTE', 'SEM_PROXIMA_VISITA']);
    assert.equal(r.estado.pendente.destino, 'tensao');
    // duração zero vira a rampa mínima contra clique
    const cedo = roteiro(comp, INICIAR, pedir(1, 'combate')).estado.pendente;
    assert.equal(cedo.fim - cedo.inicio, s(0.01));
});

test('a composição congelada não vê edições, e a mesma sequência dá sempre o mesmo resultado', () => {
    const d = dadosCasaVazia();
    const { composicao: comp } = congelarComposicao(d, TAXA);
    d.states[0].gains.ambiente = 0;
    d.transitions.length = 0;
    assert.equal(comp.states[0].gains.ambiente, 1);
    assert.equal(comp.transitions.length, 2);
    assert.throws(() => { comp.states[0].gains.ambiente = 2; }, TypeError);
    const eventos = [INICIAR, pedir(4.2, 'tensao'), em('agora', 4.3), pedir(4.9, 'combate'), em('encerrar', 7)];
    assert.deepEqual(roteiro(comp, ...eventos).estado, roteiro(comp, ...eventos).estado);
    assert.equal(congelarComposicao({ ...dadosCasaVazia(), loop: null }, TAXA).codigo, 'LOOP_AUSENTE');
    assert.equal(congelarComposicao({ ...dadosCasaVazia(), initialStateId: null }, TAXA).codigo, 'ESTADO_INICIAL_AUSENTE');
});
