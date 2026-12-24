import test from 'node:test';
import assert from 'node:assert/strict';

import { criarGeradorIdSequencial, carregarDocumentoProtegido, exportarBytesProtegidos, criarFonte, criarProjeto, clonarProjeto } from '../studio/projeto.mjs';
import { criarSessaoEdicao } from '../studio/gestos.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { lerExtensaoAdaptativa } from '../adaptativa/validacao.mjs';
import { criarEnvelopeAdaptativa } from '../adaptativa/documento.mjs';
import {
    criarCamada, criarComposicao, criarEstado, definirEstadoInicial, definirFonteCamada, definirGanho, dependenciasDe,
    moverEstado, removerCamada, removerEstado, renomearEstado, definirIconeEstado,
} from '../studio/adaptativa/edicao.mjs';
import { dadosCasaVazia, projetoCasaVazia } from './fixtures/adaptativa-casa-vazia.mjs';

const OUTRA = { schemaVersion: 7, data: { x: [1, 2, { y: null }] } };

function docCasa() {
    const doc = projetoCasaVazia();
    doc.extensions.outra = OUTRA;
    return doc;
}

function sessaoDe(doc) {
    const estado = { doc };
    const sessao = criarSessaoEdicao({ obterDocumento: () => estado.doc, registrar: (d) => ((estado.doc = d), true), gerarId: criarGeradorIdSequencial('n') });
    return { estado, sessao };
}
const dados = (doc) => lerExtensaoAdaptativa(doc).envelope.data;

test('cria composição vazia, estados e camadas com IDs do gerador; nomes iguais permitidos', () => {
    const doc = projetoCasaVazia();
    delete doc.extensions.adaptativa;
    const gerarId = criarGeradorIdSequencial('g');
    const { estado, sessao } = sessaoDe(doc);
    assert.equal(sessao.executar(criarComposicao(estado.doc, { gerarId }).comando).ok, true);
    assert.equal(criarComposicao(estado.doc).ok, false);
    for (let i = 0; i < 2; i++) assert.equal(sessao.executar(criarEstado(estado.doc, { name: 'Igual', gerarId }).comando).ok, true);
    sessao.executar(criarCamada(estado.doc, { name: 'Ambiente', sourceId: 'src-ambiente', gerarId }).comando);
    const d = dados(estado.doc);
    assert.equal(d.states.length, 2);
    assert.notEqual(d.states[0].id, d.states[1].id);
    assert.equal(d.states[0].name, d.states[1].name);
    assert.ok(!d.states[0].id.includes('igual'));
    assert.equal(d.layers[0].sourceId, 'src-ambiente');
});

test('operações de estado: duplicar copia ganhos, renomear, ícone, mover, inicial, ganho null remove chave', () => {
    const doc = docCasa();
    const gerarId = criarGeradorIdSequencial('g');
    let r = criarEstado(doc, { name: 'Cópia', copiarDe: 'tensao', gerarId });
    assert.equal(r.ok, true);
    let d = dados(aplicarComando(doc, r.comando).documento);
    const copia = d.states.at(-1);
    assert.deepEqual(copia.gains, d.states.find((s) => s.id === 'tensao').gains);
    let atual = aplicarComando(doc, r.comando).documento;
    atual = aplicarComando(atual, renomearEstado(atual, 'combate', 'Luta').comando).documento;
    atual = aplicarComando(atual, definirIconeEstado(atual, 'combate', 'espada').comando).documento;
    atual = aplicarComando(atual, moverEstado(atual, 'desfecho', 0).comando).documento;
    atual = aplicarComando(atual, definirEstadoInicial(atual, 'tensao').comando).documento;
    atual = aplicarComando(atual, definirGanho(atual, 'exploracao', 'caixa', null).comando).documento;
    atual = aplicarComando(atual, definirGanho(atual, 'exploracao', 'cordas', 0.5).comando).documento;
    d = dados(atual);
    assert.equal(d.states[0].id, 'desfecho');
    assert.equal(d.states.find((s) => s.id === 'combate').name, 'Luta');
    assert.equal(d.states.find((s) => s.id === 'combate').icon, 'espada');
    assert.equal(d.initialStateId, 'tensao');
    const expl = d.states.find((s) => s.id === 'exploracao');
    assert.equal(Object.hasOwn(expl.gains, 'caixa'), false);
    assert.equal(expl.gains.cordas, 0.5);
    assert.equal(moverEstado(atual, 'combate', 99).ok, false);
    assert.equal(definirGanho(atual, 'exploracao', 'cordas', -1).erro.codigo, 'RESULTADO_INVALIDO');
    assert.equal(renomearEstado(atual, 'nada', 'x').erro.codigo, 'INEXISTENTE');
    assert.equal(definirFonteCamada(atual, 'ambiente', 'src-inexistente').ok, false);
});

test('remover estado com dependências exige confirmação e um desfazer restaura tudo', () => {
    const doc = docCasa();
    const antes = clonarProjeto(doc);
    const deps = dependenciasDe(doc, { tipo: 'estado', id: 'exploracao' });
    assert.deepEqual(deps.map((x) => x.tipo).sort(), ['estado-inicial', 'transicao']);
    const recusa = removerEstado(doc, 'exploracao');
    assert.equal(recusa.ok, false);
    assert.equal(recusa.erro.codigo, 'DEPENDENCIAS');
    assert.equal(recusa.erro.dependencias.length, 2);

    const { estado, sessao } = sessaoDe(doc);
    assert.equal(sessao.executar(removerEstado(doc, 'exploracao', { confirmado: true }).comando).ok, true);
    const d = dados(estado.doc);
    assert.equal(d.initialStateId, null);
    assert.equal(d.states.some((s) => s.id === 'exploracao'), false);
    assert.deepEqual(d.transitions.map((t) => t.id), ['padrao']);
    assert.equal(sessao.desfazer().ok, true);
    assert.deepEqual(estado.doc, antes);
    assert.equal(sessao.refazer().ok, true);
    assert.equal(dados(estado.doc).initialStateId, null);
    // saída
    assert.deepEqual(dependenciasDe(doc, { tipo: 'estado', id: 'desfecho' }).map((x) => x.tipo), ['saida']);
    assert.equal(dados(aplicarComando(doc, removerEstado(doc, 'desfecho', { confirmado: true }).comando).documento).exit, null);
});

test('remover camada limpa os ganhos dos estados em um comando e desfaz', () => {
    const doc = docCasa();
    const deps = dependenciasDe(doc, { tipo: 'camada', id: 'cordas' });
    assert.deepEqual(deps.map((x) => x.id).sort(), ['combate', 'tensao']);
    assert.equal(removerCamada(doc, 'cordas').erro.codigo, 'DEPENDENCIAS');
    const { estado, sessao } = sessaoDe(doc);
    assert.equal(sessao.executar(removerCamada(doc, 'cordas', { confirmado: true }).comando).ok, true);
    assert.ok(dados(estado.doc).states.every((s) => !('cordas' in s.gains)) && dados(estado.doc).layers.length === 3);
    sessao.desfazer();
    assert.deepEqual(estado.doc, doc);
    // camada sem dependências remove sem confirmação
    const sem = criarCamada(doc, { name: 'Nova', sourceId: null, gerarId: criarGeradorIdSequencial('g') });
    const comNova = aplicarComando(doc, sem.comando).documento;
    assert.equal(removerCamada(comNova, sem.id).ok, true);
});

test('remover fonte usada por camada é recusado; sem uso passa; detecta no lote com a camada', () => {
    const doc = docCasa();
    const r = aplicarComando(doc, { tipo: 'remover-estrutura', fontes: ['src-ambiente'] });
    assert.equal(r.ok, false);
    assert.match(JSON.stringify(r.erro), /REFERENCIA_FONTE_INEXISTENTE/);
    const livre = criarFonte({ id: 'src-livre', hash: 'h', name: 'l.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 10, projectFrames: 10 });
    const com = aplicarComando(doc, { tipo: 'inserir-estrutura', fontes: [livre] });
    assert.equal(com.ok, true);
    assert.equal(aplicarComando(com.documento, { tipo: 'remover-estrutura', fontes: ['src-livre'] }).ok, true);
    // libertando a camada antes (lote) a remoção passa
    const livreCamada = definirFonteCamada(doc, 'ambiente', null).comando;
    assert.equal(aplicarComando(doc, { tipo: 'lote', comandos: [livreCamada, { tipo: 'remover-estrutura', fontes: ['src-ambiente'] }] }).ok, true);
});

test('extensão adaptativa inválida não piora e futura recusa edição preservando dados', () => {
    const futura = docCasa();
    futura.extensions.adaptativa = { schemaVersion: 9, data: { novo: true } };
    const antes = clonarProjeto(futura);
    assert.equal(renomearEstado(futura, 'x', 'y').erro.codigo, 'SOMENTE_LEITURA');
    assert.equal(criarComposicao(futura).erro.codigo, 'SOMENTE_LEITURA');
    const r = aplicarComando(futura, { tipo: 'extensao-adaptativa', envelope: criarEnvelopeAdaptativa(dadosCasaVazia()) });
    assert.equal(r.ok, false);
    assert.deepEqual(futura, antes);
    // remover fonte com extensão futura continua possível (somente leitura não bloqueia o resto)
    assert.equal(aplicarComando(futura, { tipo: 'remover-estrutura', fontes: ['src-ambiente'] }).ok, true);

    const invalida = docCasa();
    invalida.extensions.adaptativa.data.states[0].gains.fantasma = 1;
    assert.equal(removerEstado(invalida, 'tensao').erro.codigo, 'EXTENSAO_INVALIDA');
    // comando que não toca na extensão não é bloqueado pelo problema antigo, mas um novo problema é
    assert.equal(aplicarComando(invalida, { tipo: 'mixer', ajustes: [] }).erro?.codigo === 'PROJETO_INVALIDO', false);
    assert.equal(aplicarComando(invalida, { tipo: 'remover-estrutura', fontes: ['src-ambiente'] }).ok, false);
    // envelope com problema estrutural é recusado
    const ruim = dadosCasaVazia();
    ruim.initialStateId = 'nao-existe';
    assert.equal(aplicarComando(docCasa(), { tipo: 'extensao-adaptativa', envelope: criarEnvelopeAdaptativa(ruim) }).ok, false);
    // rascunho incompleto (publicação) salva
    const rascunho = dadosCasaVazia();
    rascunho.initialStateId = null;
    rascunho.loop = null;
    assert.equal(aplicarComando(docCasa(), { tipo: 'extensao-adaptativa', envelope: criarEnvelopeAdaptativa(rascunho) }).ok, true);
});

test('editar, desfazer, refazer e reabrir preservam IDs, matriz e extensão desconhecida', () => {
    const doc = docCasa();
    const { estado, sessao } = sessaoDe(doc);
    const gerarId = criarGeradorIdSequencial('g');
    sessao.executar(criarEstado(estado.doc, { name: 'Novo', copiarDe: 'combate', gerarId }).comando);
    sessao.executar(definirGanho(estado.doc, 'tensao', 'bateria', 0.25).comando);
    sessao.executar(removerCamada(estado.doc, 'caixa', { confirmado: true }).comando);
    const editado = clonarProjeto(estado.doc);

    const reabrir = (d) => {
        const leitura = carregarDocumentoProtegido(JSON.parse(new TextDecoder().decode(exportarBytesProtegidos(carregarDocumentoProtegido(d)))));
        assert.equal(leitura.classificacao, 'suportada');
        return leitura.documento;
    };
    assert.deepEqual(reabrir(estado.doc), editado);
    assert.deepEqual(reabrir(estado.doc).extensions.outra, OUTRA);

    while (sessao.podeDesfazer()) sessao.desfazer();
    assert.deepEqual(estado.doc, doc);
    while (sessao.podeRefazer()) sessao.refazer();
    assert.deepEqual(estado.doc, editado);
    assert.deepEqual(estado.doc.extensions.outra, OUTRA);
    assert.deepEqual(dados(estado.doc).states.find((s) => s.id === 'tensao').gains.bateria, 0.25);
    assert.equal(lerExtensaoAdaptativa(reabrir(estado.doc)).estado, 'valida');
});
