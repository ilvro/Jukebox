import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarGrupo, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { criarGerenciadorRender } from '../studio/render-job.mjs';
import {
    TEXTO_PUBLICAR_INDISPONIVEL,
    avaliarPublicacao,
    descreverPendencia,
    interpretarResultadoPublicacao,
    linhasConfirmacaoPublicacao,
    publicacoesDoProjeto,
    validarNomePublicacao,
    formatarTamanho,
    iniciarRender,
    montarPedidoRender,
    nomeArquivoWav,
    resumoResultado,
    textoEstimativa,
    textoEtapa,
} from '../studio/render-ui.mjs';

const TAXA = 48000;
const opc = { gerarId: criarGeradorIdSequencial('u'), agora: () => '2026-12-13T00:00:00.000Z' };

function projeto() {
    return criarProjeto({
        id: 'prj',
        name: 'Minha Música Ç',
        sources: [criarFonte({ id: 'a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: TAXA, channels: 2, originalFrames: 10000 }, opc)],
        tracks: [criarPista({ id: 'p1', name: 'Voz' }, opc), criarPista({ id: 'p2', name: 'Baixo' }, opc), criarPista({ id: 'p3', name: 'Vazia' }, opc)],
        groups: [criarGrupo({ id: 'g1', name: 'Cordas' }, opc)],
        clips: [
            criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, durationFrames: 5000 }),
            criarClipe({ id: 'c2', trackId: 'p2', sourceId: 'a', startFrame: 1000, durationFrames: 4000 }),
        ],
    }, opc);
}

test('pedido: projeto inteiro vai até o fim dos clipes; seleção ausente é recusada com texto', () => {
    const p = projeto();
    const ok = montarPedidoRender({ projeto: p, tipo: 'mix', usarSelecao: false, selecaoRegua: null });
    assert.deepEqual([ok.ok, ok.inicioFrame, ok.fimFrame, ok.origemIntervalo], [true, 0, 5000, 'projeto']);
    const sem = montarPedidoRender({ projeto: p, tipo: 'mix', usarSelecao: true, selecaoRegua: null });
    assert.equal(sem.ok, false);
    assert.match(sem.mensagem, /seleção/);
    const sel = montarPedidoRender({ projeto: p, tipo: 'mix', usarSelecao: true, selecaoRegua: { inicioFrame: 100, fimFrame: 900 } });
    assert.deepEqual([sel.inicioFrame, sel.fimFrame, sel.origemIntervalo], [100, 900, 'regua']);
    const sug = montarPedidoRender({ projeto: p, tipo: 'mix', usarSelecao: false, selecaoRegua: null, intervaloSugerido: { inicioFrame: 10, fimFrame: 20 } });
    assert.deepEqual([sug.inicioFrame, sug.fimFrame, sug.origemIntervalo], [10, 20, 'sugestao']);
});

test('pedido: alvos de pista, grupo e stems (só pistas com áudio no intervalo)', () => {
    const p = projeto();
    assert.deepEqual(montarPedidoRender({ projeto: p, tipo: 'pista', alvoId: 'p2', usarSelecao: false, selecaoRegua: null }).alvos, [{ tipo: 'pista', id: 'p2' }]);
    assert.equal(montarPedidoRender({ projeto: p, tipo: 'pista', alvoId: 'nao', usarSelecao: false, selecaoRegua: null }).ok, false);
    assert.deepEqual(montarPedidoRender({ projeto: p, tipo: 'grupo', alvoId: 'g1', usarSelecao: false, selecaoRegua: null }).alvos, [{ tipo: 'grupo', id: 'g1' }]);
    const st = montarPedidoRender({ projeto: p, tipo: 'stems', usarSelecao: false, selecaoRegua: null });
    assert.equal(st.stems, true);
    assert.deepEqual(st.alvos.map((a) => a.id), ['p1', 'p2']);
    assert.equal(montarPedidoRender({ projeto: p, tipo: 'stems', usarSelecao: true, selecaoRegua: { inicioFrame: 9000, fimFrame: 9500 } }).ok, false);
    assert.equal(montarPedidoRender({ projeto: p, tipo: 'xyz', usarSelecao: false, selecaoRegua: null }).ok, false);
});

test('textos: tamanho, etapas sem percentual, estimativa e recusa com sugestão', () => {
    assert.equal(formatarTamanho(512), '512 B');
    assert.equal(formatarTamanho(1536), '1,5 KiB');
    assert.equal(formatarTamanho(5 * 1024 * 1024), '5,0 MiB');
    const t = textoEtapa({ estado: 'renderizando', etapaIndice: 2, totalEtapas: 6 }, { indice: 1, total: 3 });
    assert.match(t, /Stem 2 de 3/);
    assert.match(t, /etapa 3 de 6/);
    assert.ok(!/%/.test(t));
    assert.equal(textoEtapa({ estado: 'cancelado', etapaIndice: 0, totalEtapas: 6 }), 'Cancelado');
    const ok = textoEstimativa({ ok: true, estimativa: { bytesTotal: 2048, limite: 4096, bytesWav: 1024, frames: TAXA } }, TAXA);
    assert.equal(ok.ok, true);
    assert.match(ok.texto, /2,0 KiB de 4,0 KiB/);
    const rec = textoEstimativa({ ok: false, codigo: 'ORCAMENTO_EXCEDIDO', mensagem: 'Memória insuficiente.', sugestao: { inicioFrame: 0, fimFrame: 48000, frames: 48000 } }, TAXA);
    assert.equal(rec.ok, false);
    assert.match(rec.texto, /Sugestão/);
    assert.deepEqual(rec.sugestao, { inicioFrame: 0, fimFrame: 48000, frames: 48000 });
    const sem = textoEstimativa({ ok: false, codigo: 'ORCAMENTO_EXCEDIDO', mensagem: 'Memória insuficiente.', sugestao: null, motivoSemSugestao: 'x' }, TAXA);
    assert.match(sem.texto, /Nenhuma seleção menor/);
    assert.equal(sem.sugestao, null);
    assert.match(TEXTO_PUBLICAR_INDISPONIVEL, /disponível em breve/);
});

test('nome do arquivo é seguro e resumo traz formato, tamanho, revisão, pico e clipping', () => {
    const p = projeto();
    p.revision = 4;
    assert.equal(nomeArquivoWav(p, { tipo: 'mix' }), 'Minha-Musica-C-mix-rev4.wav');
    assert.equal(nomeArquivoWav(p, { tipo: 'pista', id: 'p1' }), 'Minha-Musica-C-pista-Voz-rev4.wav');
    const r = resumoResultado({ projeto: p, alvo: { tipo: 'mix' }, revisao: 4, render: { frames: TAXA, sampleRate: TAXA, bytesWav: 1536, analise: { picoAmostra: 0.5, amostrasClipping: 0, amostrasNaoFinitas: 0 } } });
    const m = Object.fromEntries(r.map((x) => [x.rotulo, x.valor]));
    assert.match(m.Formato, /WAV PCM 16-bit/);
    assert.equal(m.Tamanho, '1,5 KiB');
    assert.equal(m['Revisão'], '4');
    assert.match(m['Pico de amostra'], /-6,0 dBFS/);
    assert.equal(m.Clipping, 'Nenhum');
    const c = resumoResultado({ projeto: p, alvo: { tipo: 'mix' }, revisao: 4, render: { frames: 10, sampleRate: TAXA, bytesWav: 10, analise: { picoAmostra: 1.5, amostrasClipping: 3, amostrasNaoFinitas: 0 } } });
    assert.match(c.find((x) => x.rotulo === 'Clipping').valor, /3 amostra/);
});

// ---- laço de jobs com renderizador falso ----
const diferido = () => { let resolver; const promessa = new Promise((r) => { resolver = r; }); return { promessa, resolver }; };
const tick = () => new Promise((r) => setImmediate(r));
function renderizadorFalso(respostas) {
    const chamadas = [];
    return {
        chamadas,
        estimar: (p) => ({ ok: true, estimativa: { frames: p.fimFrame - p.inicioFrame } }),
        renderizar(p) {
            const d = diferido();
            chamadas.push({ p, ...d });
            p.aoEtapa?.('renderizando');
            const i = chamadas.length - 1;
            if (respostas[i]) d.resolver(respostas[i]);
            return d.promessa;
        },
    };
}
const sucesso = (clip = false) => ({
    ok: true, frames: 100, sampleRate: TAXA, bytesWav: 244,
    canais: [new Float32Array(100), new Float32Array(100)],
    analise: { requerConfirmacao: clip, amostrasClipping: clip ? 2 : 0, amostrasNaoFinitas: 0, picoAmostra: clip ? 1.2 : 0.5 },
    gerarWav: ({ confirmarClipping = false } = {}) => (clip && !confirmarClipping ? { ok: false, codigo: 'WAV_CLIPPING_NAO_CONFIRMADO', mensagem: 'x' } : { ok: true, bytes: new Uint8Array([1, 2, 3]) }),
});

test('stems rodam um por vez e entregam cada WAV na ordem', async () => {
    const p = projeto();
    const rf = renderizadorFalso([sucesso(), sucesso()]);
    const entregas = [];
    const pedido = montarPedidoRender({ projeto: p, tipo: 'stems', usarSelecao: false, selecaoRegua: null });
    const ex = iniciarRender({
        projeto: p, pedido, gerenciador: criarGerenciadorRender({ renderizador: rf }),
        decidirClipping: async () => 'pular',
        aoResultado: (e) => { entregas.push([e.nome, e.indice, e.total, e.bytes.length]); },
    });
    const fim = await ex.concluido;
    assert.equal(fim.ok, true);
    assert.equal(fim.entregues, 2);
    assert.deepEqual(entregas.map((e) => e[1]), [0, 1]);
    assert.match(entregas[0][0], /pista-Voz/);
    assert.match(entregas[1][0], /pista-Baixo/);
    assert.equal(rf.chamadas.length, 2);
});

test('clipping exige confirmação: sem "gerar" nenhum WAV sai; com "gerar" sai o WAV', async () => {
    const p = projeto();
    const pedido = montarPedidoRender({ projeto: p, tipo: 'mix', usarSelecao: false, selecaoRegua: null });
    const pergunta = [];
    const entregas = [];
    const ex1 = iniciarRender({
        projeto: p, pedido, gerenciador: criarGerenciadorRender({ renderizador: renderizadorFalso([sucesso(true)]) }),
        decidirClipping: async (i) => { pergunta.push(i.analise.amostrasClipping); return 'pular'; },
        aoResultado: (e) => { entregas.push(e); },
    });
    const f1 = await ex1.concluido;
    assert.deepEqual([f1.entregues, f1.pulados, entregas.length, pergunta], [0, 1, 0, [2]]);
    const ex2 = iniciarRender({
        projeto: p, pedido, gerenciador: criarGerenciadorRender({ renderizador: renderizadorFalso([sucesso(true)]) }),
        decidirClipping: async () => 'gerar',
        aoResultado: (e) => { entregas.push(e); },
    });
    const f2 = await ex2.concluido;
    assert.equal(f2.entregues, 1);
    assert.deepEqual([...entregas[0].bytes], [1, 2, 3]);
    assert.match(entregas[0].resumo.find((r) => r.rotulo === 'Clipping').valor, /2 amostra/);
});

test('cancelar durante o render encerra o laço sem entregar nada', async () => {
    const p = projeto();
    const rf = renderizadorFalso([]);
    const entregas = [];
    const pedido = montarPedidoRender({ projeto: p, tipo: 'stems', usarSelecao: false, selecaoRegua: null });
    const ex = iniciarRender({
        projeto: p, pedido, gerenciador: criarGerenciadorRender({ renderizador: rf }),
        decidirClipping: async () => 'gerar',
        aoResultado: (e) => { entregas.push(e); },
    });
    await tick();
    ex.cancelar();
    rf.chamadas[0].resolver(sucesso());
    const fim = await ex.concluido;
    assert.equal(fim.cancelado, true);
    assert.equal(entregas.length, 0);
    assert.equal(rf.chamadas.length, 1);
});

test('erro do job devolve código, mensagem e sugestão', async () => {
    const p = projeto();
    const rf = {
        estimar: () => ({ ok: false, codigo: 'ORCAMENTO_EXCEDIDO', mensagem: 'Sem memória.', sugestao: { inicioFrame: 0, fimFrame: 10, frames: 10 } }),
        renderizar: () => { throw new Error('não deveria renderizar'); },
    };
    const pedido = montarPedidoRender({ projeto: p, tipo: 'mix', usarSelecao: false, selecaoRegua: null });
    const fim = await iniciarRender({ projeto: p, pedido, gerenciador: criarGerenciadorRender({ renderizador: rf }), decidirClipping: async () => 'gerar', aoResultado: () => {} }).concluido;
    assert.equal(fim.ok, false);
    assert.equal(fim.erro.codigo, 'ORCAMENTO_EXCEDIDO');
    assert.deepEqual(fim.sugestao, { inicioFrame: 0, fimFrame: 10, frames: 10 });
});

test('publicação: só a mix completa publica; stems e pista só baixam', () => {
    assert.equal(avaliarPublicacao({ alvo: { tipo: 'mix' } }, false).ok, true);
    const st = avaliarPublicacao({ alvo: { tipo: 'pista', id: 'p1' } }, true);
    assert.equal(st.ok, false);
    assert.match(st.motivo, /Stems/);
    assert.equal(avaliarPublicacao({ alvo: { tipo: 'pista', id: 'p1' } }, false).ok, false);
});

test('publicação: nova versão oferece só publicações do mesmo projeto, na última versão', () => {
    const v = [
        { publicacaoId: 'a', versao: 1, projectId: 'prj', nome: 'A', destino: 'faixa' },
        { publicacaoId: 'a', versao: 2, projectId: 'prj', nome: 'A2', destino: 'faixa' },
        { publicacaoId: 'b', versao: 1, projectId: 'outro', nome: 'B', destino: 'sfx' },
    ];
    assert.deepEqual(publicacoesDoProjeto(v, 'prj'), [{ publicacaoId: 'a', nome: 'A2', versao: 2, destino: 'faixa' }]);
    assert.match(validarNomePublicacao('  '), /nome/);
    assert.equal(validarNomePublicacao('ok'), null);
});

test('confirmação mostra nome, destino, duração, formato, tamanho, revisão e pico', () => {
    const resumo = [{ rotulo: 'Duração', valor: '0:01' }, { rotulo: 'Formato', valor: 'WAV' }, { rotulo: 'Tamanho', valor: '1 KiB' }, { rotulo: 'Revisão', valor: '4' }, { rotulo: 'Pico de amostra', valor: '-6 dBFS' }];
    const l = linhasConfirmacaoPublicacao({ nome: ' Meu SFX ', destino: 'sfx', resumo });
    const m = Object.fromEntries(l.map((x) => [x.rotulo, x.valor]));
    assert.equal(m.Nome, 'Meu SFX');
    assert.equal(m.Destino, 'Efeito SFX');
    assert.equal(m['Publicação'], 'nova publicação');
    assert.equal(m['Pico de amostra'], '-6 dBFS');
    const v = linhasConfirmacaoPublicacao({ nome: 'x', destino: 'cena', publicacaoId: 'a', resumo });
    assert.match(v.find((x) => x.rotulo === 'Publicação').valor, /nova versão/);
});

test('resultado da publicação: êxito só com integrada true; pendência e confirmação têm ação', () => {
    const manifesto = { nome: 'Faixa', versao: 2 };
    const ok = interpretarResultadoPublicacao({ ok: true, integrada: true, manifesto, integracao: { integracaoId: 'i1' } });
    assert.equal(ok.tipo, 'sucesso');
    assert.match(interpretarResultadoPublicacao({ ok: true, integrada: true, aplicadaAgora: false, manifesto }).texto, /quando ela parar/);
    const pend = interpretarResultadoPublicacao({ ok: true, integrada: false, estado: 'pendente', manifesto, pendencia: 'cena sem espaço', integracao: { integracaoId: 'i2' } });
    assert.equal(pend.tipo, 'pendencia');
    assert.equal(pend.podeRepetir, true);
    assert.match(pend.texto, /cena sem espaço/);
    const conf = interpretarResultadoPublicacao({ ok: true, integrada: false, aguardandoConfirmacao: true, versaoEmUso: 1, integracao: { integracaoId: 'i3' } });
    assert.equal(conf.tipo, 'confirmar');
    assert.equal(conf.podeUsarNovaVersao, true);
    assert.match(conf.texto, /mantém a versão que iniciou/);
    const sem = interpretarResultadoPublicacao({ ok: true, integrada: false, pendencia: 'x' });
    assert.equal(sem.podeRepetir, false);
    const erro = interpretarResultadoPublicacao({ ok: false, codigo: 'X', mensagem: 'Falhou.' });
    assert.deepEqual([erro.tipo, erro.texto], ['erro', 'Falhou.']);
    assert.equal(interpretarResultadoPublicacao({ ok: true, integrada: false, estado: 'pendente' }).tipo, 'pendencia');
});

test('pendência descrita com o nome da versão', () => {
    assert.equal(descreverPendencia({ integracaoId: 'i', publicacaoId: 'a', versao: 1, destino: 'cena' }, [{ publicacaoId: 'a', versao: 1, nome: 'Tema' }]), 'Tema (v1) para Cena');
});

test('aoResultado entrega render, revisão e se o clipping foi confirmado (base da publicação)', async () => {
    const p = projeto();
    const pedido = montarPedidoRender({ projeto: p, tipo: 'mix', usarSelecao: false, selecaoRegua: null });
    const entregas = [];
    await iniciarRender({
        projeto: p, pedido, gerenciador: criarGerenciadorRender({ renderizador: renderizadorFalso([sucesso(true)]) }),
        decidirClipping: async () => 'gerar', aoResultado: (e) => { entregas.push(e); },
    }).concluido;
    assert.equal(entregas[0].confirmouClipping, true);
    assert.equal(typeof entregas[0].render.gerarWav, 'function');
    assert.equal(entregas[0].revisao, p.revision);
});
