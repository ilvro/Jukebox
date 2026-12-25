// Seção "Publicar para as cenas" do painel adaptativo: reserva explícita, nova versão da mesma publicação e cancelamento.
import test from 'node:test';
import assert from 'node:assert/strict';
import { instalarDomFalso } from './dom-falso.mjs';
import { criarSessaoEdicao } from '../studio/gestos.mjs';
import { criarGeradorIdSequencial } from '../studio/projeto.mjs';
import { montarPainelAdaptativa } from '../studio/adaptativa/painel.js';
import { criarArmazenamentoMemoria, criarRepositorioStudio } from '../studio/repositorio.js';
import { criarServicoPublicacoes } from '../studio/publicacao.js';
import { projetoCurto, pcmCurto } from './fixtures/adaptativa-pacote.mjs';

function achar(raiz, acao) {
    const out = [];
    const visita = (n) => { for (const c of n.children) { if (c.dataset?.studioAdaptativa === acao) out.push(c); visita(c); } };
    visita(raiz);
    return out;
}
const clicar = (b) => b.dispatchEvent({ type: 'click' });
const mudar = (c, valor) => { c.value = valor; c.dispatchEvent({ type: 'change' }); };
const esperar = async (cond) => { for (let i = 0; i < 200 && !cond(); i += 1) await new Promise((r) => setTimeout(r, 2)); };

function montar() {
    const dom = instalarDomFalso();
    const host = dom.novoContainer();
    const projeto = projetoCurto();
    const estado = { doc: projeto, msgs: [], integradas: [] };
    const servico = criarServicoPublicacoes({ repositorio: criarRepositorioStudio({ armazenamento: criarArmazenamentoMemoria() }), criarUrl: () => 'blob:x', revogarUrl: () => {} });
    const integracao = { integrar: async (id) => { estado.integradas.push(id); return { ok: true, integrada: true, cenaId: 'cena' }; } };
    const pcm = pcmCurto();
    const ac = new AbortController();
    const sessao = criarSessaoEdicao({ obterDocumento: () => estado.doc, registrar: (d) => ((estado.doc = d), true), gerarId: criarGeradorIdSequencial('n') });
    montarPainelAdaptativa({
        host, projeto, sessao, editavel: () => true, mensagem: (t, e) => estado.msgs.push({ t, e }), aoEditar: () => {}, signal: ac.signal,
        gerarId: criarGeradorIdSequencial('g'), localizarFonte: () => {},
        decodificar: async (hash) => pcm.get(hash),
        obterCatalogo: async () => ({ servico, integracao }),
    });
    return { host, estado, servico, ac };
}

test('publicar: a reserva é escolhida, a cena é registrada e a próxima publicação vira nova versão', async () => {
    const m = montar();
    try {
        assert.equal(achar(m.host, 'publicar').length, 2, 'seção e botão');
        const [, botao] = achar(m.host, 'publicar');
        assert.equal(achar(m.host, 'publicar-reserva')[0].value, 'calmo', 'padrão: o estado inicial');
        mudar(achar(m.host, 'publicar-reserva')[0], 'tenso');
        clicar(botao);
        await esperar(() => m.estado.msgs.length > 0);
        assert.match(m.estado.msgs[0].t, /Publicada como a cena “Curta” \(versão 1\)/);
        const [v1] = await m.servico.listarVersoes({ projectId: 'prj-curto' });
        assert.equal(v1.adaptativa.fallback.stateId, 'tenso');
        assert.equal(m.estado.integradas.length, 1);
        // a seção passa a oferecer nova versão da mesma publicação
        await esperar(() => achar(m.host, 'publicar-alvo').length > 0);
        assert.equal(achar(m.host, 'publicar-alvo')[0].value, v1.publicacaoId);
        clicar(achar(m.host, 'publicar')[1]);
        await esperar(() => m.estado.msgs.length > 1);
        assert.match(m.estado.msgs[1].t, /versão 2/);
        assert.deepEqual((await m.servico.listarVersoes({ projectId: 'prj-curto' })).map((v) => [v.publicacaoId, v.versao]), [[v1.publicacaoId, 1], [v1.publicacaoId, 2]]);
    } finally {
        m.ac.abort();
    }
});

test('publicar: cancelar no meio mantém a versão anterior', async () => {
    const m = montar();
    try {
        clicar(achar(m.host, 'publicar')[1]);
        await esperar(() => achar(m.host, 'publicar-cancelar').length > 0);
        clicar(achar(m.host, 'publicar-cancelar')[0]);
        await esperar(() => m.estado.msgs.length > 0);
        assert.match(m.estado.msgs[0].t, /cancelada/);
        assert.equal(m.estado.msgs[0].e, false);
        assert.deepEqual(await m.servico.listarVersoes({ projectId: 'prj-curto' }), []);
    } finally {
        m.ac.abort();
    }
});
