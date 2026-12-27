import test from 'node:test';
import assert from 'node:assert/strict';

import { instalarDomFalso } from './dom-falso.mjs';
import { criarFonte, criarGeradorIdSequencial, criarProjeto } from '../studio/projeto.mjs';
import { criarSessaoEdicao } from '../studio/gestos.mjs';
import { lerExtensaoAdaptativa } from '../adaptativa/validacao.mjs';
import { montarPainelAdaptativa } from '../studio/adaptativa/painel.js';
import { statusDaCamada } from '../studio/adaptativa/camadas.js';

const TAXA = 48000;
const fonte = (id, extra = {}) => criarFonte({ id, hash: `h-${id}`, name: `${id}.wav`, mimeType: 'audio/wav', originalSampleRate: TAXA, channels: 1, originalFrames: 480, projectFrames: 480, ...extra });

function achar(raiz, acao, filtro = () => true) {
    const out = [];
    const visita = (n) => { for (const c of n.children) { if (c.dataset?.studioAdaptativa === acao && filtro(c)) out.push(c); visita(c); } };
    visita(raiz);
    return out;
}
const clicar = (b) => b.dispatchEvent({ type: 'click' });
const mudar = (c, valor) => { c.value = valor; c.dispatchEvent({ type: 'change' }); };
const dados = (doc) => lerExtensaoAdaptativa(doc).envelope.data;
const tick = () => new Promise((r) => setImmediate(r));

function montar({ projeto, editavel = true, decodificar } = {}) {
    const dom = instalarDomFalso();
    const host = dom.novoContainer();
    const estado = { doc: projeto, msgs: [], localizados: [] };
    const sessao = criarSessaoEdicao({ obterDocumento: () => estado.doc, registrar: (d) => ((estado.doc = d), true), gerarId: criarGeradorIdSequencial('n') });
    const ac = new AbortController();
    const painel = montarPainelAdaptativa({
        host, projeto, sessao, editavel: () => editavel, mensagem: (t, e) => estado.msgs.push({ t, e }),
        aoEditar: (d) => painel.atualizarProjeto(d), signal: ac.signal, gerarId: criarGeradorIdSequencial('g'),
        localizarFonte: (id) => estado.localizados.push(id),
        decodificar: decodificar ?? (async () => ({ sampleRate: TAXA, originalSampleRate: TAXA, channels: 1, originalFrames: 480, canais: [new Float32Array(480).fill(0.5)] })),
    });
    return { dom, host, estado, sessao, ac, painel };
}

test('painel: criar composição, 3 camadas, renomear, analisar, trocar fonte e localizar', async () => {
    const projeto = criarProjeto({ id: 'p', sampleRate: TAXA, sources: [fonte('a'), fonte('b'), fonte('c'), fonte('d')] });
    const { dom, host, estado, ac } = montar({ projeto });
    try {
        clicar(achar(host, 'criar-composicao')[0]);
        assert.equal(lerExtensaoAdaptativa(estado.doc).estado, 'valida');
        for (const id of ['a', 'b', 'c']) {
            mudar(achar(host, 'fonte-nova')[0], id);
            clicar(achar(host, 'adicionar-camada')[0]);
        }
        let d = dados(estado.doc);
        assert.deepEqual(d.layers.map((c) => c.sourceId), ['a', 'b', 'c']);
        assert.equal(achar(host, 'nome').length, 3);

        mudar(achar(host, 'nome')[0], 'Ambiente');
        assert.equal(dados(estado.doc).layers[0].name, 'Ambiente');

        assert.match(achar(host, 'status')[0].textContent, /Não analisada/);
        clicar(achar(host, 'analisar')[0]);
        await tick(); await tick();
        d = dados(estado.doc);
        assert.deepEqual(d.layers[0].analysis, { sourceHash: 'h-a', sampleRate: TAXA, frames: 480, channels: 1, peak: 0.5 });
        assert.match(achar(host, 'status')[0].textContent, /^OK: 0\.01 s, pico -6\.0 dB/);

        // trocar fonte: a antiga permanece no projeto, análise removida
        mudar(achar(host, 'fonte')[0], 'd');
        d = dados(estado.doc);
        assert.equal(d.layers[0].sourceId, 'd');
        assert.equal(d.layers[0].analysis, undefined);
        assert.ok(estado.doc.sources.some((f) => f.id === 'a'));
        assert.match(achar(host, 'status')[0].textContent, /Não analisada/);

        clicar(achar(host, 'localizar')[0]);
        assert.deepEqual(estado.localizados, ['d']);

        // modo exclusivo ganha grupo; campo de grupo aparece
        mudar(achar(host, 'modo')[0], 'exclusive');
        assert.equal(dados(estado.doc).layers[0].mode, 'exclusive');
        assert.equal(achar(host, 'grupo-exclusivo').length, 1);
    } finally {
        ac.abort();
        dom.restaurar();
    }
});

test('painel: remover camada com dependência pede confirmação inline e desfazer restaura', async () => {
    const { criarEstado, criarCamada, definirGanho, criarComposicao } = await import('../studio/adaptativa/edicao.mjs');
    let doc = criarProjeto({ id: 'p', sampleRate: TAXA, sources: [fonte('a')] });
    const gerarId = criarGeradorIdSequencial('x');
    for (const op of [(d) => criarComposicao(d, { gerarId }), (d) => criarEstado(d, { name: 'E', gerarId }), (d) => criarCamada(d, { name: 'C', sourceId: 'a', gerarId })]) {
        doc = { ...doc, extensions: { ...doc.extensions, adaptativa: op(doc).comando.envelope } };
    }
    const g = dados(doc);
    doc = { ...doc, extensions: { adaptativa: definirGanho(doc, g.states[0].id, g.layers[0].id, 1).comando.envelope } };
    const { dom, host, estado, sessao, ac, painel } = montar({ projeto: doc });
    try {
        clicar(achar(host, 'remover')[0]);
        assert.equal(dados(estado.doc).layers.length, 1, 'ainda não removeu');
        const caixa = achar(host, 'confirmacao');
        assert.equal(caixa.length, 1);
        assert.match(caixa[0].textContent, /Ganho no estado "E"/);
        clicar(achar(host, 'cancelar-remocao')[0]);
        assert.equal(achar(host, 'confirmacao').length, 0);
        clicar(achar(host, 'remover')[0]);
        clicar(achar(host, 'confirmar-remocao')[0]);
        assert.equal(dados(estado.doc).layers.length, 0);
        assert.equal(Object.keys(dados(estado.doc).states[0].gains).length, 0);
        assert.equal(sessao.desfazer().ok, true);
        painel.atualizarProjeto(estado.doc);
        assert.equal(dados(estado.doc).layers.length, 1);
        assert.equal(Object.keys(dados(estado.doc).states[0].gains).length, 1);
        assert.equal(achar(host, 'nome').length, 1);
    } finally {
        ac.abort();
        dom.restaurar();
    }
});

test('painel: fonte indisponível e análise desatualizada aparecem marcadas; problemas de camada são mostrados', async () => {
    const { criarComposicao, criarCamada } = await import('../studio/adaptativa/edicao.mjs');
    let doc = criarProjeto({ id: 'p', sampleRate: TAXA, sources: [fonte('a', { availability: 'blob-ausente' }), fonte('b')] });
    const gerarId = criarGeradorIdSequencial('x');
    for (const op of [(d) => criarComposicao(d, { gerarId }), (d) => criarCamada(d, { name: 'A', sourceId: 'a', gerarId }), (d) => criarCamada(d, { name: 'B', sourceId: 'b', gerarId })]) {
        doc = { ...doc, extensions: { adaptativa: op(doc).comando.envelope } };
    }
    doc.extensions.adaptativa.data.layers[1].analysis = { sourceHash: 'velho', sampleRate: TAXA, frames: 480, channels: 1, peak: 0.1 };
    doc.extensions.adaptativa.data.layers[1].offsetFrames = 100;
    const { dom, host, ac } = montar({ projeto: doc });
    try {
        const status = achar(host, 'status').map((n) => n.textContent);
        assert.match(status[0], /Fonte indisponível/);
        assert.match(status[1], /desatualizada/);
        assert.equal(achar(host, 'analisar')[0].disabled, true, 'não analisa fonte indisponível');
        assert.ok(achar(host, 'problema').some((p) => p.dataset.codigo === 'CAMADA_DESALINHADA'));
        assert.equal(statusDaCamada({ sourceId: null }, doc).codigo, 'sem-fonte');
    } finally {
        ac.abort();
        dom.restaurar();
    }
});

test('painel: versão futura é só leitura, extensão inválida lista problemas, somente leitura desabilita ações', () => {
    const base = () => criarProjeto({ id: 'p', sampleRate: TAXA, sources: [fonte('a')] });
    const futuro = base();
    futuro.extensions = { adaptativa: { schemaVersion: 9, data: { x: 1 } } };
    let m = montar({ projeto: futuro });
    assert.equal(achar(m.host, 'futura').length, 1);
    assert.equal(achar(m.host, 'criar-composicao').length, 0);
    m.ac.abort(); m.dom.restaurar();

    const ruim = base();
    ruim.extensions = { adaptativa: { schemaVersion: 1, data: { id: 5 } } };
    m = montar({ projeto: ruim });
    assert.ok(achar(m.host, 'problemas-estruturais')[0].children.length > 0);
    m.ac.abort(); m.dom.restaurar();

    m = montar({ projeto: base(), editavel: false });
    assert.equal(achar(m.host, 'criar-composicao')[0].disabled, true);
    m.ac.abort(); m.dom.restaurar();
});

test('painel: cancelar ao desmontar descarta a análise em andamento', async () => {
    const { criarComposicao, criarCamada } = await import('../studio/adaptativa/edicao.mjs');
    let doc = criarProjeto({ id: 'p', sampleRate: TAXA, sources: [fonte('a')] });
    const gerarId = criarGeradorIdSequencial('x');
    for (const op of [(d) => criarComposicao(d, { gerarId }), (d) => criarCamada(d, { name: 'A', sourceId: 'a', gerarId })]) doc = { ...doc, extensions: { adaptativa: op(doc).comando.envelope } };
    let sinalRecebido;
    const { dom, host, estado, ac } = montar({
        projeto: doc,
        decodificar: (h, t, sinal) => { sinalRecebido = sinal; return new Promise((_, rej) => sinal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' })))); },
    });
    try {
        clicar(achar(host, 'analisar')[0]);
        await tick();
        ac.abort();
        await tick();
        assert.equal(sinalRecebido.aborted, true);
        assert.equal(dados(estado.doc).layers[0].analysis, undefined);
        assert.equal(estado.msgs.length, 0);
    } finally {
        dom.restaurar();
    }
});
