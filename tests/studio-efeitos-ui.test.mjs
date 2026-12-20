import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { criarSessaoEdicao } from '../studio/gestos.mjs';
import { compilarPlano } from '../studio/plano-audio.mjs';
import { comandoDesativarIncompativeis, itensIncompativeis } from '../studio/render-ui.mjs';
import {
    descreverCadeia,
    planejarAdicionarEfeito,
    planejarBypassEfeito,
    planejarMoverEfeito,
    planejarParametroEfeito,
    planejarRemoverEfeito,
} from '../studio/efeitos-gestos.mjs';

const opc = { gerarId: criarGeradorIdSequencial('e'), agora: () => '2026-12-13T00:00:00.000Z' };
const efeito = (id, tipo, extra = {}) => ({ id, tipo, bypass: false, parametros: {}, ...extra });

function montar(effects = []) {
    let doc = criarProjeto({ id: 'prj', tracks: [criarPista({ id: 'p1', effects }, opc)] }, opc);
    const sessao = criarSessaoEdicao({ obterDocumento: () => doc, registrar: (d) => { doc = d; return true; }, gerarId: opc.gerarId });
    return { sessao, doc: () => doc };
}
const ids = (doc) => doc.tracks[0].effects.map((e) => e.id);

test('adicionar: habilitado entra no fim com parâmetros padrão; bloqueado é recusado com o motivo', () => {
    const { sessao, doc } = montar([efeito('a', 'lowpass', { parametros: { frequency: 2400, Q: 0.7 } })]);
    const ok = planejarAdicionarEfeito(doc(), 'p1', 'highpass');
    assert.equal(sessao.executar(ok.comando, 'Adicionar efeito').ok, true);
    assert.equal(doc().tracks[0].effects[1].tipo, 'highpass');
    assert.equal(doc().tracks[0].effects[1].parametros.frequency, 350);
    const reverb = planejarAdicionarEfeito(doc(), 'p1', 'reverb');
    assert.equal(reverb.erro.codigo, 'EFEITO_BLOQUEADO');
    assert.match(reverb.erro.mensagem, /bloqueado/);
    assert.equal(planejarAdicionarEfeito(doc(), 'p1', 'nada').ok, false);
    assert.equal(planejarAdicionarEfeito(doc(), 'zz', 'lowpass').erro.codigo, 'PISTA_INEXISTENTE');
});

test('reordenar troca a ordem de processamento, para nos limites e desfaz em um passo', () => {
    const { sessao, doc } = montar([efeito('a', 'lowpass'), efeito('b', 'highpass')]);
    assert.equal(planejarMoverEfeito(doc(), 'p1', 'a', -1).erro.codigo, 'SEM_MUDANCA');
    assert.equal(planejarMoverEfeito(doc(), 'p1', 'b', 1).erro.codigo, 'SEM_MUDANCA');
    assert.equal(sessao.executar(planejarMoverEfeito(doc(), 'p1', 'a', 1).comando).ok, true);
    assert.deepEqual(ids(doc()), ['b', 'a']);
    sessao.desfazer();
    assert.deepEqual(ids(doc()), ['a', 'b']);
});

test('bypass e remoção entram no histórico; repetir bypass é sem mudança', () => {
    const { sessao, doc } = montar([efeito('a', 'lowpass')]);
    sessao.executar(planejarBypassEfeito(doc(), 'p1', 'a', true).comando);
    assert.equal(doc().tracks[0].effects[0].bypass, true);
    assert.equal(planejarBypassEfeito(doc(), 'p1', 'a', true).erro.codigo, 'SEM_MUDANCA');
    sessao.executar(planejarRemoverEfeito(doc(), 'p1', 'a').comando);
    assert.deepEqual(ids(doc()), []);
    sessao.desfazer();
    assert.equal(doc().tracks[0].effects[0].bypass, true);
    sessao.desfazer();
    assert.equal(doc().tracks[0].effects[0].bypass, false);
    assert.equal(planejarRemoverEfeito(doc(), 'p1', 'x').erro.codigo, 'EFEITO_INEXISTENTE');
});

test('parâmetro: número aceito; fora da faixa é recusado pelo comando com a faixa, sem alterar o documento', () => {
    const { sessao, doc } = montar([efeito('a', 'lowpass', { parametros: { frequency: 2400, Q: 0.7 } })]);
    const p = planejarParametroEfeito(doc(), 'p1', 'a', 'frequency', '1000,5');
    assert.equal(p.comando.valor, 1000.5);
    assert.equal(sessao.executar(p.comando).ok, true);
    const fora = planejarParametroEfeito(doc(), 'p1', 'a', 'frequency', '999999');
    assert.equal(fora.ok, true, 'a faixa é validada pelo domínio, não pelo planejamento');
    const r = sessao.executar(fora.comando);
    assert.equal(r.ok, false);
    assert.match(r.erro.mensagem, /\[20, 20000\]/);
    assert.equal(doc().tracks[0].effects[0].parametros.frequency, 1000.5);
    for (const ruim of ['', 'abc', 'Infinity']) assert.equal(planejarParametroEfeito(doc(), 'p1', 'a', 'frequency', ruim).ok, false);
    assert.equal(planejarParametroEfeito(doc(), 'p1', 'a', 'frequency', '1000.5').erro.codigo, 'SEM_MUDANCA');
    assert.equal(aplicarComando(doc(), { ...fora.comando, parametro: 'inexistente', valor: 1 }, opc).ok, false);
});

test('resumo da cadeia ignora efeitos em bypass e bloqueados, e avisa quando a cauda é truncada', () => {
    const eco = (id, extra = {}) => efeito(id, 'echo', { parametros: { delayTime: 1, feedback: 0.95, wet: 1 }, ...extra });
    const simples = descreverCadeia([efeito('a', 'lowpass', { parametros: { frequency: 2400, Q: 0.7 } })], 48000);
    assert.equal(simples.latenciaFrames, 0);
    assert.equal(simples.aviso, null);
    assert.match(simples.texto, /Latência 0 quadros/);
    const longo = descreverCadeia([eco('a'), eco('b')], 48000);
    assert.equal(longo.caudaTruncada, true);
    assert.match(longo.aviso, /truncada/);
    assert.equal(descreverCadeia([eco('a', { bypass: true }), efeito('r', 'reverb')], 48000).caudaSegundos, 0);
});

test('desativar incompatíveis: comando em lote coloca bloqueados em bypass (um passo de desfazer) e libera o plano', () => {
    const fonte = criarFonte({ id: 'f1', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 48000 }, opc);
    const clipe = criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'f1', startFrame: 0, durationFrames: 48000 }, opc);
    let doc = criarProjeto({ id: 'prj', sources: [fonte], tracks: [criarPista({ id: 'p1', effects: [efeito('a', 'lowpass', { parametros: { frequency: 2400, Q: 0.7 } }), efeito('r', 'reverb')] }, opc)], clips: [clipe] }, opc);
    const sessao = criarSessaoEdicao({ obterDocumento: () => doc, registrar: (d) => { doc = d; return true; }, gerarId: opc.gerarId });
    const planoAntes = compilarPlano(doc, { inicioFrame: 0, fimFrame: 48000, modo: 'publicacao' });
    assert.equal(planoAntes.ok, true);
    assert.equal(planoAntes.bloqueado, true);
    const itens = itensIncompativeis(doc, planoAntes.problemas);
    assert.equal(itens.length, 1);
    assert.equal(itens[0].efeitoId, 'r');
    const cmd = comandoDesativarIncompativeis(itens);
    assert.equal(sessao.executar(cmd, 'Render').ok, true);
    assert.equal(doc.tracks[0].effects[1].bypass, true);
    const planoDepois = compilarPlano(doc, { inicioFrame: 0, fimFrame: 48000, modo: 'publicacao' });
    assert.equal(planoDepois.ok, true);
    assert.equal(planoDepois.bloqueado, false);
    sessao.desfazer();
    assert.equal(doc.tracks[0].effects[1].bypass, false);
});
