// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';

import { codificarWavPcm16, analisarPicos } from '../studio/wav.mjs';
import { calcularSha256Bytes } from '../studio/midias.js';
import { criarArmazenamentoMemoria, criarRepositorioStudio, STORES_STUDIO } from '../studio/repositorio.js';
import {
    CODIGOS_PUBLICACAO,
    criarServicoPublicacoes,
    lerCabecalhoWav,
    validarManifesto,
} from '../studio/publicacao.js';

let relogio = Date.parse('2026-12-13T10:00:00.000Z');
const agora = () => new Date((relogio += 1000)).toISOString();

/** Render falso com o formato de `ResultadoRender`; o WAV vem do codificador real. */
function renderFalso(valor = 0.25, frames = 480, canaisN = 2) {
    const canais = Array.from({ length: canaisN }, () => new Float32Array(frames).fill(valor));
    const analise = analisarPicos(canais);
    return /** @type {any} */ ({
        ok: true, alvo: { tipo: 'mix' }, sampleRate: 48000, inicioFrame: 0, frames, canais, analise,
        bytesWav: 44 + frames * canaisN * 2,
        gerarWav: (/** @type {{ confirmarClipping?: boolean }} */ { confirmarClipping = false } = {}) => {
            if (analise.requerConfirmacao && !confirmarClipping) return { ok: false, codigo: 'CLIPPING_NAO_CONFIRMADO', mensagem: 'Clipping não confirmado.' };
            return codificarWavPcm16({ canais, sampleRate: 48000 });
        },
    });
}

function criar(opcoes = {}) {
    const armazenamento = /** @type {any} */ (opcoes).armazenamento ?? criarArmazenamentoMemoria();
    const repositorio = criarRepositorioStudio({ armazenamento, agora });
    /** @type {string[]} */ const criadas = [];
    /** @type {string[]} */ const revogadas = [];
    let n = 0;
    const servico = criarServicoPublicacoes({
        repositorio, agora,
        criarUrl: () => { const u = `blob:teste/${(n += 1)}`; criadas.push(u); return u; },
        revogarUrl: (u) => { revogadas.push(u); },
        gerarId: () => `pub-auto-${(n += 1)}`,
    });
    return { armazenamento, repositorio, servico, criadas, revogadas };
}

const base = { projectId: 'prj-1', projectRevision: 3, nome: 'Tema da taverna', destino: /** @type {const} */ ('faixa') };

test('ST12a: publicar grava WAV, hash e manifesto validados; reiniciar sem projeto resolve o WAV', async () => {
    const { armazenamento, servico, repositorio } = criar();
    const r = await servico.publicar({ ...base, render: renderFalso(), publicacaoId: 'pub-a' });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    const m = r.manifesto;
    assert.deepEqual([m.publicacaoId, m.versao, m.projectId, m.projectRevision, m.destino, m.formato, m.mime], ['pub-a', 1, 'prj-1', 3, 'faixa', 'wav', 'audio/wav']);
    assert.deepEqual([m.canais, m.sampleRate, m.quadros, m.bytes], [2, 48000, 480, 44 + 480 * 4]);
    assert.ok(Math.abs(m.picoAmostra - 0.25) < 1e-6);
    assert.equal(validarManifesto(m).ok, true);
    // Nenhum projeto, fonte ou derivado existe: "reiniciar" = novo repositório sobre o mesmo banco.
    assert.equal(armazenamento.inspecionar().projects.length, 0);
    assert.equal(armazenamento.inspecionar().derived.length, 0);
    repositorio.fechar();
    const reinicio = criar({ armazenamento });
    const res = await reinicio.servico.resolver({ publicacaoId: 'pub-a' });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const bytes = new Uint8Array(await res.blob.arrayBuffer());
    assert.equal(await calcularSha256Bytes(bytes), m.hash);
    const cab = lerCabecalhoWav(bytes);
    assert.deepEqual(cab, { ok: true, canais: 2, sampleRate: 48000, quadros: 480 });
    assert.equal(res.url, reinicio.criadas[0]);
});

test('ST12a: nova versão incrementa e as anteriores seguem imutáveis; resolver por versão e por hash', async () => {
    const { servico } = criar();
    const v1 = await servico.publicar({ ...base, render: renderFalso(0.1), publicacaoId: 'pub-a' });
    const v2 = await servico.publicar({ ...base, projectRevision: 4, render: renderFalso(0.2), publicacaoId: 'pub-a' });
    const outra = await servico.publicar({ ...base, destino: 'sfx', render: renderFalso(0.3) });
    assert.ok(v1.ok && v2.ok && outra.ok);
    if (!(v1.ok && v2.ok && outra.ok)) return;
    assert.deepEqual([v1.manifesto.versao, v2.manifesto.versao, outra.manifesto.versao], [1, 2, 1]);
    assert.notEqual(v1.manifesto.hash, v2.manifesto.hash);
    assert.equal((await servico.listarVersoes({ publicacaoId: 'pub-a' })).length, 2);
    const catalogo = await servico.listar();
    assert.equal(catalogo.length, 2);
    assert.equal(catalogo.find((m) => m.publicacaoId === 'pub-a')?.versao, 2);
    assert.equal((await servico.listar({ destino: 'sfx' })).length, 1);
    const ultima = await servico.resolver({ publicacaoId: 'pub-a', comUrl: false });
    assert.ok(ultima.ok && ultima.manifesto.versao === 2 && ultima.url === null);
    const antiga = await servico.resolver({ publicacaoId: 'pub-a', versao: 1, comUrl: false });
    assert.ok(antiga.ok && antiga.manifesto.hash === v1.manifesto.hash);
    const porHash = await servico.resolver({ hash: v2.manifesto.hash, comUrl: false });
    assert.ok(porHash.ok && porHash.manifesto.versao === 2);
    const nada = await servico.resolver({ publicacaoId: 'pub-a', versao: 9 });
    assert.ok(!nada.ok && nada.codigo === CODIGOS_PUBLICACAO.NAO_ENCONTRADA);
});

test('ST12a: URL nasce ao resolver e é revogada ao liberar (idempotente), sem ser persistida', async () => {
    const { servico, criadas, revogadas, armazenamento } = criar();
    await servico.publicar({ ...base, render: renderFalso(), publicacaoId: 'pub-a' });
    assert.deepEqual(criadas, []);
    const a = await servico.resolver({ publicacaoId: 'pub-a' });
    const b = await servico.resolver({ publicacaoId: 'pub-a' });
    assert.ok(a.ok && b.ok && a.url !== b.url);
    assert.equal(servico.liberar(a), true);
    assert.equal(servico.liberar(a), false);
    assert.deepEqual(revogadas, [/** @type {any} */ (a).url]);
    servico.liberarTudo();
    assert.equal(revogadas.length, 2);
    assert.ok(!JSON.stringify(armazenamento.inspecionar().publications.map((p) => ({ ...p, blob: null }))).includes('blob:teste'));
});

test('ST12a: hash errado, WAV inválido e manifesto inválido são recusados', async () => {
    const { servico, repositorio } = criar();
    const wav = /** @type {{ ok: true, bytes: Uint8Array }} */ (codificarWavPcm16({ canais: [new Float32Array(10)], sampleRate: 44100 }));
    const hashErrado = await servico.publicarWav({ ...base, bytes: wav.bytes, picoAmostra: 0, hashEsperado: 'f'.repeat(64) });
    assert.ok(!hashErrado.ok && hashErrado.codigo === CODIGOS_PUBLICACAO.HASH_DIVERGENTE);
    const truncado = await servico.publicarWav({ ...base, bytes: wav.bytes.slice(0, 30), picoAmostra: 0 });
    assert.ok(!truncado.ok && truncado.codigo === CODIGOS_PUBLICACAO.WAV_INVALIDO);
    const cortado = await servico.publicarWav({ ...base, bytes: wav.bytes.slice(0, 50), picoAmostra: 0 });
    assert.ok(!cortado.ok && cortado.codigo === CODIGOS_PUBLICACAO.WAV_INVALIDO);
    const nomeVazio = await servico.publicar({ ...base, nome: ' ', render: renderFalso() });
    assert.ok(!nomeVazio.ok && nomeVazio.codigo === CODIGOS_PUBLICACAO.ENTRADA_INVALIDA);
    const idRuim = await servico.publicarWav({ ...base, bytes: wav.bytes, picoAmostra: 0, publicacaoId: 'a@b' });
    assert.ok(!idRuim.ok && idRuim.codigo === CODIGOS_PUBLICACAO.ENTRADA_INVALIDA);
    const clip = await servico.publicar({ ...base, render: renderFalso(1.5) });
    assert.ok(!clip.ok && clip.codigo === CODIGOS_PUBLICACAO.RENDER_RECUSADO);
    assert.deepEqual(await repositorio.listarPublicacoes(), []);
    const ok = await servico.publicar({ ...base, render: renderFalso(1.5), confirmarClipping: true });
    assert.ok(ok.ok);
    // manifestos
    const m = /** @type {any} */ (ok).manifesto;
    for (const alteracao of [{ destino: 'musica' }, { hash: 'xyz' }, { bytes: m.bytes + 2 }, { versao: 0 }, { mime: 'audio/mpeg' }, { canais: 3 }, { quadros: 0 }]) {
        assert.equal(validarManifesto({ ...m, ...alteracao }).ok, false, JSON.stringify(alteracao));
    }
    assert.equal(validarManifesto(null).ok, false);
});

test('ST12a: bytes corrompidos no banco são recusados ao resolver', async () => {
    const { servico, repositorio } = criar();
    const r = await servico.publicar({ ...base, render: renderFalso(), publicacaoId: 'pub-a' });
    assert.ok(r.ok);
    const reg = /** @type {any} */ (await repositorio.obterPublicacao('pub-a@v1'));
    const bytes = new Uint8Array(await reg.blob.arrayBuffer());
    bytes[100] ^= 0xff;
    await repositorio.salvarPublicacao({ ...reg, blob: new Blob([bytes], { type: 'audio/wav' }) });
    const res = await servico.resolver({ publicacaoId: 'pub-a' });
    assert.ok(!res.ok && res.codigo === CODIGOS_PUBLICACAO.HASH_DIVERGENTE);
});

test('ST12a: quota e cancelamento mantêm a versão anterior', async () => {
    let estourar = false;
    const armazenamento = criarArmazenamentoMemoria({
        aoExecutarOperacao: ({ store, operacao }) => {
            if (estourar && store === STORES_STUDIO.PUBLICATIONS && operacao === 'put') {
                const e = new Error('cheio'); e.name = 'QuotaExceededError'; throw e;
            }
        },
    });
    const { servico } = criar({ armazenamento });
    const v1 = await servico.publicar({ ...base, render: renderFalso(0.1), publicacaoId: 'pub-a' });
    assert.ok(v1.ok);
    estourar = true;
    const cheio = await servico.publicar({ ...base, render: renderFalso(0.2), publicacaoId: 'pub-a' });
    assert.ok(!cheio.ok && cheio.codigo === CODIGOS_PUBLICACAO.QUOTA_EXCEDIDA);
    estourar = false;
    const ctrl = new AbortController();
    ctrl.abort();
    const cancelada = await servico.publicar({ ...base, render: renderFalso(0.3), publicacaoId: 'pub-a', signal: ctrl.signal });
    assert.ok(!cancelada.ok && cancelada.codigo === CODIGOS_PUBLICACAO.CANCELADO);
    const versoes = await servico.listarVersoes({ publicacaoId: 'pub-a' });
    assert.equal(versoes.length, 1);
    const res = await servico.resolver({ publicacaoId: 'pub-a', comUrl: false });
    assert.ok(res.ok && res.manifesto.hash === /** @type {any} */ (v1).manifesto.hash);
    // depois do problema, a próxima publicação ainda recebe a versão 2
    const v2 = await servico.publicar({ ...base, render: renderFalso(0.4), publicacaoId: 'pub-a' });
    assert.ok(v2.ok && v2.manifesto.versao === 2);
});

test('ST12a: excluir o projeto não remove a publicação; versão existente nunca é sobrescrita', async () => {
    const { servico, repositorio } = criar();
    const r = await servico.publicar({ ...base, render: renderFalso(), publicacaoId: 'pub-a' });
    assert.ok(r.ok);
    assert.equal(await repositorio.excluirProjeto('prj-1'), false);
    assert.equal((await servico.listar()).length, 1);
    await assert.rejects(
        repositorio.criarPublicacaoImutavel({ id: 'pub-a@v1', blob: new Blob([new Uint8Array(1)]) }),
        (e) => /** @type {any} */ (e).codigo === 'REGISTRO_EXISTENTE'
    );
    const res = await servico.resolver({ publicacaoId: 'pub-a', versao: 1, comUrl: false });
    assert.ok(res.ok && res.blob.size === 44 + 480 * 4);
});

test('ST12a: limpeza de órfãos não apaga publicações nem confunde pendências com versões', async () => {
    const { servico, repositorio } = criar();
    await servico.publicar({ ...base, render: renderFalso(), publicacaoId: 'pub-a' });
    await servico.registrarIntegracao({ publicacaoId: 'pub-a', versao: 1 });
    await repositorio.limparOrfaosSeguros();
    assert.equal((await servico.listarVersoes()).length, 1);
    assert.equal((await servico.listarIntegracoes()).length, 1);
    assert.equal((await servico.listar()).length, 1);
});

test('ST12a: integração pendente é idempotente por ID e sobrevive ao reinício', async () => {
    const { servico, armazenamento } = criar();
    await servico.publicar({ ...base, render: renderFalso(), publicacaoId: 'pub-a' });
    const semVersao = await servico.registrarIntegracao({ publicacaoId: 'pub-a', versao: 7 });
    assert.ok(!semVersao.ok && semVersao.codigo === CODIGOS_PUBLICACAO.NAO_ENCONTRADA);
    const a = await servico.registrarIntegracao({ publicacaoId: 'pub-a', versao: 1 });
    const b = await servico.registrarIntegracao({ publicacaoId: 'pub-a', versao: 1 });
    assert.ok(a.ok && b.ok);
    if (!(a.ok && b.ok)) return;
    assert.deepEqual([a.criada, b.criada], [true, false]);
    assert.deepEqual(b.integracao, a.integracao);
    assert.equal((await servico.listarIntegracoes()).length, 1);
    const outroDestino = await servico.registrarIntegracao({ publicacaoId: 'pub-a', versao: 1, destino: 'cena' });
    assert.ok(outroDestino.ok && outroDestino.criada);
    assert.equal((await servico.listarIntegracoes({ estado: 'pendente' })).length, 2);

    const reinicio = criar({ armazenamento });
    assert.equal((await reinicio.servico.listarIntegracoes({ estado: 'pendente' })).length, 2);
    const id = a.integracao.integracaoId;
    const feita = await reinicio.servico.marcarIntegrada(id, { faixaId: 'f-1' });
    assert.ok(feita.ok && feita.alterada && feita.integracao.estado === 'integrada');
    const repetida = await reinicio.servico.marcarIntegrada(id);
    assert.ok(repetida.ok && !repetida.alterada && repetida.integracao.resultado?.toString() === '[object Object]');
    const registrarDeNovo = await reinicio.servico.registrarIntegracao({ publicacaoId: 'pub-a', versao: 1 });
    assert.ok(registrarDeNovo.ok && !registrarDeNovo.criada && registrarDeNovo.integracao.estado === 'integrada');
    const invalida = await reinicio.servico.descartarIntegracao(id);
    assert.ok(!invalida.ok && invalida.codigo === CODIGOS_PUBLICACAO.TRANSICAO_INVALIDA);
    const outraId = outroDestino.integracao.integracaoId;
    assert.ok((await reinicio.servico.descartarIntegracao(outraId)).ok);
    assert.ok((await reinicio.servico.descartarIntegracao(outraId)).ok);
    const inexistente = await reinicio.servico.marcarIntegrada('nao-existe');
    assert.ok(!inexistente.ok && inexistente.codigo === CODIGOS_PUBLICACAO.NAO_ENCONTRADA);
    assert.equal((await reinicio.servico.listarIntegracoes({ estado: 'pendente' })).length, 0);
});
