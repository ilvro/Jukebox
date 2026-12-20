// @ts-check
// ST13b: planejar, executar e reler a escrita de presets com áudio WAV/MP3; recepção com negociação de formato.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    detectarFormatoDoBlob,
    executarPlanoDePreset,
    negociarMusicaRecebida,
    nomesParaVerificar,
    planejarEscritaPreset,
    removerReferenciados,
    resolverArquivosDoItem,
} from '../studio/preset-formato.mjs';
import { codificarWavPcm16 } from '../studio/wav.mjs';

const wav = /** @type {Uint8Array} */ (/** @type {any} */ (codificarWavPcm16({ canais: [new Float32Array(8)], sampleRate: 44100 })).bytes);
const mp3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0, 0]);
const hash = 'c'.repeat(64);
const campos = { genres: ['mystery'], tags: [], folder: null, markers: [], hotkey: null, hotkeyEffects: [] };

/** @param {Partial<import('../studio/preset-formato.mjs').ItemEscrita> & { chave: string, tituloAtual: string }} p */
const item = (p) => /** @type {import('../studio/preset-formato.mjs').ItemEscrita} */ ({
    tituloPersistido: null, fileTitlePersistido: null, audioPersistido: null, audioEditado: false, formatoNovo: null, publicacao: null, campos, ...p,
});
const planejar = (/** @type {any} */ p) => {
    const r = planejarEscritaPreset(p);
    assert.ok(r.ok, r.ok ? '' : r.mensagem);
    return /** @type {Extract<typeof r, { ok: true }>} */ (r);
};

/** Pasta falsa: nomes -> bytes, com falha injetável. */
function pastaFalsa(inicial = {}, falhaEm = /** @type {string | null} */ (null)) {
    const arquivos = new Map(Object.entries(inicial));
    /** @type {string} */ let manifesto = '[]';
    const io = {
        gravarAudio: async (/** @type {any} */ i) => { if (falhaEm === i.audio.nome) throw new Error('disco cheio'); arquivos.set(i.audio.nome, 'audio'); },
        gravarImagem: async (/** @type {any} */ i) => { if (falhaEm === i.imagem.nome) throw new Error('disco cheio'); arquivos.set(i.imagem.nome, 'imagem'); },
        gravarManifesto: async (/** @type {any[]} */ e) => { if (falhaEm === 'preset_metadata.json') throw new Error('sem permissão'); manifesto = JSON.stringify(e); },
        remover: async (/** @type {string} */ n) => { arquivos.delete(n); },
    };
    return { arquivos, io, manifesto: () => JSON.parse(manifesto), existe: (/** @type {string} */ n) => arquivos.has(n) };
}

test('ST13b: reescrever preset antigo sem mudanças não grava nada e mantém o manifesto idêntico (sem midia)', () => {
    const pasta = pastaFalsa({ 'A.mp3': 'x', 'A.jpg': 'x', 'B%20c.mp3': 'x', 'B%20c.jpg': 'x' });
    const itens = [item({ chave: '1', tituloAtual: 'A', tituloPersistido: 'A', fileTitlePersistido: 'A' }), item({ chave: '2', tituloAtual: 'B%20c', tituloPersistido: 'B%20c', fileTitlePersistido: 'B%20c' })];
    const nomes = nomesParaVerificar(itens);
    assert.ok(nomes.length <= 4, 'poucas consultas ao disco por item');
    const p = planejar({ modo: 'pasta', itens, existe: pasta.existe });
    assert.deepEqual(p.gravar, []);
    assert.deepEqual(p.removerDepois, []);
    assert.deepEqual(p.itens.map((i) => i.entrada), [{ currentTitle: 'A', ...campos }, { currentTitle: 'B%20c', ...campos }]);
    assert.deepEqual(Object.keys(p.itens[0].entrada), ['currentTitle', 'genres', 'tags', 'folder', 'markers', 'hotkey', 'hotkeyEffects']);
});

test('ST13b: música MP3 nova segue legada; WAV novo ganha .wav e midia; reler resolve os mesmos arquivos', async () => {
    const pasta = pastaFalsa();
    const itens = [item({ chave: '1', tituloAtual: 'Velha', formatoNovo: 'mp3' }), item({ chave: '2', tituloAtual: 'Nova', formatoNovo: 'wav' })];
    const p = planejar({ modo: 'pasta', itens, existe: pasta.existe });
    assert.deepEqual(p.gravar.map((g) => g.nome), ['Velha.mp3', 'Velha.jpg', 'Nova.wav', 'Nova.jpg']);
    assert.equal(p.itens[0].entrada.midia, undefined);
    assert.deepEqual(p.itens[1].entrada.midia, { versao: 1, audio: { arquivo: 'Nova.wav', formato: 'wav', mime: 'audio/wav' }, imagem: { arquivo: 'Nova.jpg' } });
    const r = await executarPlanoDePreset({ plano: p, io: pasta.io });
    assert.ok(r.ok);
    // reimportar: o leitor da ST13a acha cada arquivo
    for (const entrada of pasta.manifesto()) {
        const lido = resolverArquivosDoItem({ item: entrada, titulosCandidatos: [entrada.currentTitle], temArquivo: pasta.existe });
        assert.ok(lido.ok, lido.ok ? '' : lido.mensagem);
    }
    assert.equal(/** @type {any} */ (resolverArquivosDoItem({ item: pasta.manifesto()[1], titulosCandidatos: ['Nova'], temArquivo: pasta.existe })).nomeAudio, 'Nova.wav');
    // salvar de novo sem mudanças: nada a gravar e o manifesto não muda
    const volta = pasta.manifesto();
    const itens2 = [
        item({ chave: '1', tituloAtual: 'Velha', tituloPersistido: 'Velha', fileTitlePersistido: 'Velha' }),
        item({ chave: '2', tituloAtual: 'Nova', tituloPersistido: 'Nova', fileTitlePersistido: 'Nova', audioPersistido: { arquivo: 'Nova.wav', formato: 'wav' } }),
    ];
    const p2 = planejar({ modo: 'pasta', itens: itens2, existe: pasta.existe });
    assert.deepEqual(p2.gravar, []);
    assert.deepEqual(p2.itens.map((i) => i.entrada), volta);
});

test('ST13b: publicação do Studio grava publicacaoId, versão e hash; editar o áudio descarta a identidade publicada', () => {
    const pasta = pastaFalsa({ 'Tema.wav': 'x', 'Tema.jpg': 'x' });
    const base = { chave: '1', tituloAtual: 'Tema', tituloPersistido: 'Tema', fileTitlePersistido: 'Tema', audioPersistido: /** @type {const} */ ({ arquivo: 'Tema.wav', formato: 'wav' }), publicacao: { publicacaoId: 'pub-1', versao: 3, hash } };
    const igual = planejar({ modo: 'pasta', itens: [item(base)], existe: pasta.existe });
    assert.deepEqual(igual.itens[0].entrada.midia, { versao: 1, audio: { arquivo: 'Tema.wav', formato: 'wav', mime: 'audio/wav', hash, publicacaoId: 'pub-1', publicacaoVersao: 3 }, imagem: { arquivo: 'Tema.jpg' } });
    // áudio editado vira MP3 (o editor do Jukebox codifica MP3): .mp3 novo, WAV antigo some depois, sem hash nem publicação
    const editado = planejar({ modo: 'pasta', itens: [item({ ...base, audioEditado: true, formatoNovo: 'mp3' })], existe: pasta.existe });
    assert.deepEqual(editado.gravar.map((g) => g.nome), ['Tema.mp3']);
    assert.equal(editado.itens[0].entrada.midia, undefined);
    assert.deepEqual(editado.removerDepois, ['Tema.wav']);
});

test('ST13b: renomear grava o novo nome, copia a partir do antigo e só remove o antigo se ninguém mais o usa', async () => {
    const pasta = pastaFalsa({ 'Velho.wav': 'x', 'Velho.jpg': 'x', 'Outro.mp3': 'x', 'Outro.jpg': 'x' });
    const itens = [
        item({ chave: '1', tituloAtual: 'Novo', tituloPersistido: 'Velho', fileTitlePersistido: 'Velho', audioPersistido: { arquivo: 'Velho.wav', formato: 'wav' } }),
        item({ chave: '2', tituloAtual: 'Outro', tituloPersistido: 'Outro', fileTitlePersistido: 'Outro' }),
    ];
    const p = planejar({ modo: 'pasta', itens, existe: pasta.existe });
    assert.deepEqual(p.itens[0].audio, { nome: 'Novo.wav', formato: 'wav', mime: 'audio/wav', gravar: true, copiarDe: 'Velho.wav' });
    assert.deepEqual(p.removerDepois.sort(), ['Velho.jpg', 'Velho.wav']);
    const r = await executarPlanoDePreset({ plano: p, io: pasta.io });
    assert.ok(r.ok && r.removidos.length === 2);
    assert.deepEqual([...pasta.arquivos.keys()].sort(), ['Novo.jpg', 'Novo.wav', 'Outro.jpg', 'Outro.mp3']);
    // troca A<->B: nenhum nome novo é apagado por ser "antigo" do outro item
    const troca = planejar({
        modo: 'pasta', existe: (n) => ['A.mp3', 'A.jpg', 'B.mp3', 'B.jpg'].includes(n),
        itens: [item({ chave: '1', tituloAtual: 'B', tituloPersistido: 'A', fileTitlePersistido: 'A' }), item({ chave: '2', tituloAtual: 'A', tituloPersistido: 'B', fileTitlePersistido: 'B' })],
    });
    assert.deepEqual(troca.removerDepois, []);
});

test('ST13b: apagar remove os arquivos reais (wav) depois do manifesto e preserva arquivo compartilhado', async () => {
    const pasta = pastaFalsa({ 'Sumiu.wav': 'x', 'Sumiu.jpg': 'x', 'Fica.mp3': 'x', 'Fica.jpg': 'x' });
    const itens = [item({ chave: '1', tituloAtual: 'Fica', tituloPersistido: 'Fica', fileTitlePersistido: 'Fica' })];
    const p = planejar({ modo: 'pasta', itens, existe: pasta.existe, apagados: [{ fileTitle: 'Sumiu', audio: 'Sumiu.wav', imagem: 'Sumiu.jpg' }, { fileTitle: 'Fica' }] });
    // "Fica" foi marcado como apagado por engano, mas outro item ainda o referencia: nada dele é removido
    assert.deepEqual(p.removerDepois.sort(), ['Sumiu.jpg', 'Sumiu.wav']);
    // item externo (entrou por fora) também protege seus arquivos
    assert.deepEqual(removerReferenciados(['Ext.mp3', 'Sumiu.wav'], [{ currentTitle: 'Ext' }]), ['Sumiu.wav']);
    const r = await executarPlanoDePreset({ plano: p, io: pasta.io });
    assert.ok(r.ok);
    assert.deepEqual([...pasta.arquivos.keys()].sort(), ['Fica.jpg', 'Fica.mp3']);
    // legado sem nomes explícitos: apagar usa <título>.mp3/.jpg
    const leg = planejar({ modo: 'pasta', itens: [], existe: () => true, apagados: [{ fileTitle: 'X' }] });
    assert.deepEqual(leg.removerDepois, ['X.mp3', 'X.jpg']);
});

test('ST13b: falha entre arquivos e manifesto não deixa manifesto novo nem remove nada', async () => {
    for (const falha of ['Nova.jpg', 'preset_metadata.json']) {
        const pasta = pastaFalsa({ 'Velho.mp3': 'x', 'Velho.jpg': 'x' }, falha);
        const itens = [item({ chave: '1', tituloAtual: 'Novo', tituloPersistido: 'Velho', fileTitlePersistido: 'Velho' }), item({ chave: '2', tituloAtual: 'Nova', formatoNovo: 'wav' })];
        const p = planejar({ modo: 'pasta', itens, existe: pasta.existe });
        const r = await executarPlanoDePreset({ plano: p, io: pasta.io });
        assert.equal(r.ok, false);
        if (r.ok) return;
        assert.equal(r.etapa, falha === 'preset_metadata.json' ? 'manifesto' : 'arquivo');
        assert.ok(pasta.arquivos.has('Velho.mp3') && pasta.arquivos.has('Velho.jpg'), 'arquivos antigos intactos');
        assert.deepEqual(pasta.manifesto(), [], 'manifesto não foi gravado');
        if (r.etapa === 'arquivo') assert.match(r.mensagem, /Nova/);
    }
    // falha ao remover o antigo depois do manifesto não desfaz o salvamento
    const pasta = pastaFalsa({ 'Velho.mp3': 'x', 'Velho.jpg': 'x' });
    pasta.io.remover = async () => { throw new Error('em uso'); };
    const p = planejar({ modo: 'pasta', itens: [item({ chave: '1', tituloAtual: 'Novo', tituloPersistido: 'Velho', fileTitlePersistido: 'Velho' })], existe: pasta.existe });
    const r = await executarPlanoDePreset({ plano: p, io: pasta.io });
    assert.ok(r.ok && r.falhasAoRemover.length === 2);
    assert.equal(pasta.manifesto()[0].currentTitle, 'Novo');
});

test('ST13b: fallback em zip só empacota o que falta e mantém os nomes dos arquivos já carregados', () => {
    const carregados = new Set(['A.mp3', 'A.jpg', 'T.wav', 'T.jpg']);
    const itens = [
        item({ chave: '1', tituloAtual: 'A', tituloPersistido: 'A', fileTitlePersistido: 'A' }),
        item({ chave: '2', tituloAtual: 'T', tituloPersistido: 'T', fileTitlePersistido: 'T', audioPersistido: { arquivo: 'T.wav', formato: 'wav' } }),
        item({ chave: '3', tituloAtual: 'N', formatoNovo: 'wav' }),
    ];
    const p = planejar({ modo: 'zip', itens, existe: (n) => carregados.has(n) });
    assert.deepEqual(p.gravar.map((g) => g.nome), ['N.wav', 'N.jpg']);
    assert.equal(p.itens[1].fileTitleFinal, 'T');
    assert.equal(p.itens[1].entrada.midia?.audio.arquivo, 'T.wav');
});

test('ST13b: nomes duplicados entre itens são recusados antes de escrever', () => {
    const r = planejarEscritaPreset({ modo: 'pasta', existe: () => false, itens: [item({ chave: '1', tituloAtual: 'A', formatoNovo: 'wav' }), item({ chave: '2', tituloAtual: 'A', formatoNovo: 'wav' })] });
    assert.equal(r.ok, false);
});

test('ST13b: recepção legada continua MP3; WAV só com declaração coerente com os bytes', () => {
    const item = { currentTitle: 'Taverna' };
    // legado: sem declaração, bytes MP3 ou desconhecidos
    assert.deepEqual(negociarMusicaRecebida({ dados: { item }, bytes: mp3 }), { ok: true, formato: 'mp3', mime: 'audio/mpeg', nomeAudio: 'Taverna.mp3', declarada: false });
    assert.equal(/** @type {any} */ (negociarMusicaRecebida({ dados: { item }, bytes: new Uint8Array([1, 2, 3]) })).nomeAudio, 'Taverna.mp3');
    // WAV sem declaração: recusado, com a saída para importação local
    const semDeclarar = negociarMusicaRecebida({ dados: { item }, bytes: wav });
    assert.ok(!semDeclarar.ok && /WAV/.test(semDeclarar.motivo) && /Importe o arquivo localmente/.test(semDeclarar.motivo));
    // WAV declarado (formato, mime ou nome, em qualquer combinação coerente)
    for (const dados of [{ formato: 'wav' }, { mime: 'audio/wav' }, { arquivo: 'Taverna.wav' }, { formato: 'wav', mime: 'audio/x-wav', arquivo: 'Taverna.wav' }]) {
        const r = negociarMusicaRecebida({ dados: { item, ...dados }, bytes: wav });
        assert.ok(r.ok && r.formato === 'wav' && r.mime === 'audio/wav' && r.nomeAudio === 'Taverna.wav' && r.declarada, JSON.stringify(dados));
    }
    // metadado explícito no próprio item
    const viaItem = negociarMusicaRecebida({ dados: { item: { currentTitle: 'Taverna', midia: { versao: 1, audio: { arquivo: 'Taverna.wav', formato: 'wav' } } } }, bytes: wav });
    assert.ok(viaItem.ok && viaItem.formato === 'wav');
    // mal declarado: formato x bytes, formato x mime/extensão, formato desconhecido
    for (const [dados, bytes, trecho] of /** @type {const} */ ([
        [{ formato: 'wav' }, mp3, /conteúdo é mp3/],
        [{ formato: 'mp3' }, wav, /conteúdo é wav/],
        [{ formato: 'wav', mime: 'audio/mpeg' }, wav, /não concordam/],
        [{ formato: 'wav', arquivo: 'Taverna.mp3' }, wav, /não concordam/],
        [{ formato: 'flac' }, wav, /não suportado/],
        [{ arquivo: '../x.wav' }, wav, /inválido/],
        [{ formato: 'wav' }, new Uint8Array(20), /não é um áudio reconhecido/],
    ])) {
        const r = negociarMusicaRecebida({ dados: { item, ...dados }, bytes });
        assert.ok(!r.ok && trecho.test(r.motivo), `${JSON.stringify(dados)} -> ${!r.ok ? r.motivo : 'ok'}`);
    }
    assert.equal(negociarMusicaRecebida({ dados: { item: { currentTitle: 'T', midia: { versao: 1, audio: { arquivo: 'T.mp3', formato: 'wav' } } } }, bytes: wav }).ok, false);
});

test('ST13b: detectarFormatoDoBlob lê só o começo do arquivo', async () => {
    assert.equal(await detectarFormatoDoBlob(new Blob([wav])), 'wav');
    assert.equal(await detectarFormatoDoBlob(new Blob([mp3])), 'mp3');
    assert.equal(await detectarFormatoDoBlob(new Blob([new Uint8Array(30)])), null);
});
