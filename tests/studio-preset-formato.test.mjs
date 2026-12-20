// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    CODIGOS_PRESET_FORMATO as C,
    conferirCabecalhoDoItem,
    conferirHashDoItem,
    detectarFormatoPorBytes,
    lerMidiaDoItem,
    nomesEstaticosDoItem,
    resolverArquivosDoItem,
} from '../studio/preset-formato.mjs';
import { codificarWavPcm16 } from '../studio/wav.mjs';

const wavBytes = /** @type {Uint8Array} */ (/** @type {any} */ (codificarWavPcm16({ canais: [new Float32Array(8)], sampleRate: 44100 })).bytes);
const mp3Id3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0, 0]);
const mp3Sync = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0]);
const tem = (/** @type {string[]} */ nomes) => (/** @type {string} */ n) => nomes.includes(n);
const hash = 'a'.repeat(64);

const wavExplicito = (extra = {}) => ({
    currentTitle: 'Taverna',
    midia: { versao: 1, audio: { arquivo: 'Taverna.wav', formato: 'wav', mime: 'audio/wav', hash, publicacaoId: 'pub-1', publicacaoVersao: 2, ...extra } },
});

test('ST13a: item antigo (sem midia) resolve exatamente como o legado, sem exigir metadados novos', () => {
    const item = { currentTitle: 'Sombras', genres: ['mystery'] };
    assert.deepEqual(lerMidiaDoItem(item), { ok: true, explicita: false });
    const r = resolverArquivosDoItem({ item, titulosCandidatos: ['Sombras'], temArquivo: tem(['Sombras.mp3', 'Sombras.jpg']) });
    assert.deepEqual(r, { ok: true, explicita: false, formato: 'mp3', mime: 'audio/mpeg', fileTitle: 'Sombras', nomeAudio: 'Sombras.mp3', nomeImagem: 'Sombras.jpg', hash: null, publicacaoId: null, publicacaoVersao: null });
    // a ordem dos candidatos de título é preservada: o primeiro que tem mp3 E jpg
    const drive = resolverArquivosDoItem({ item: { currentTitle: 'A%20B' }, titulosCandidatos: ['A_20B', 'A%20B', 'A B'], temArquivo: tem(['A_20B.mp3', 'A%20B.mp3', 'A%20B.jpg']) });
    assert.ok(drive.ok && drive.fileTitle === 'A%20B');
    // legado ainda não aceita só .wav: falta mp3, é falha com o item indicado
    const semMp3 = resolverArquivosDoItem({ item, titulosCandidatos: ['Sombras'], temArquivo: tem(['Sombras.wav', 'Sombras.jpg']) });
    assert.ok(!semMp3.ok && semMp3.codigo === C.ARQUIVO_AUSENTE && semMp3.item === 'Sombras');
});

test('ST13a: item novo com WAV resolve pelos nomes declarados e mantém extensão e MIME', () => {
    const r = resolverArquivosDoItem({ item: wavExplicito(), titulosCandidatos: ['Taverna'], temArquivo: tem(['Taverna.wav', 'Taverna.jpg']) });
    assert.deepEqual(r, { ok: true, explicita: true, formato: 'wav', mime: 'audio/wav', fileTitle: 'Taverna', nomeAudio: 'Taverna.wav', nomeImagem: 'Taverna.jpg', hash, publicacaoId: 'pub-1', publicacaoVersao: 2 });
    const comImagem = resolverArquivosDoItem({
        item: { currentTitle: 'T', midia: { versao: 1, audio: { arquivo: 'faixa-7.wav', formato: 'wav' }, imagem: { arquivo: 'capa-7.jpg' } } },
        titulosCandidatos: ['T'], temArquivo: tem(['faixa-7.wav', 'capa-7.jpg']),
    });
    assert.ok(comImagem.ok && comImagem.nomeImagem === 'capa-7.jpg' && comImagem.hash === null && comImagem.mime === 'audio/wav');
    // mime x-wav é aceito, o canônico é audio/wav
    const x = lerMidiaDoItem(wavExplicito({ mime: 'audio/x-wav' }));
    assert.ok(x.ok && x.explicita && x.mime === 'audio/wav');
    // explícito não cai no legado: falta o declarado, mesmo que exista Taverna.mp3
    const falta = resolverArquivosDoItem({ item: wavExplicito(), titulosCandidatos: ['Taverna'], temArquivo: tem(['Taverna.mp3', 'Taverna.jpg']) });
    assert.ok(!falta.ok && falta.codigo === C.ARQUIVO_AUSENTE && /Taverna\.wav/.test(falta.mensagem));
});

test('ST13a: títulos iguais com arquivos diferentes resolvem cada um o seu', () => {
    const arquivos = tem(['Taverna.mp3', 'Taverna.jpg', 'Taverna (Studio).wav', 'Taverna (Studio).jpg']);
    const antigo = resolverArquivosDoItem({ item: { currentTitle: 'Taverna' }, titulosCandidatos: ['Taverna'], temArquivo: arquivos });
    const novo = resolverArquivosDoItem({
        item: { currentTitle: 'Taverna', midia: { versao: 1, audio: { arquivo: 'Taverna (Studio).wav', formato: 'wav' } } },
        titulosCandidatos: ['Taverna'], temArquivo: arquivos,
    });
    assert.ok(antigo.ok && novo.ok);
    assert.deepEqual([antigo.nomeAudio, antigo.formato], ['Taverna.mp3', 'mp3']);
    assert.deepEqual([novo.nomeAudio, novo.formato, novo.fileTitle, novo.nomeImagem], ['Taverna (Studio).wav', 'wav', 'Taverna (Studio)', 'Taverna (Studio).jpg']);
});

test('ST13a: extensão, MIME, formato e nomes incompatíveis são recusados com o item indicado', () => {
    const casos = [
        [wavExplicito({ arquivo: 'Taverna.mp3' }), C.EXTENSAO_INCOMPATIVEL],
        [wavExplicito({ arquivo: 'Taverna' }), C.EXTENSAO_INCOMPATIVEL],
        [wavExplicito({ mime: 'audio/mpeg' }), C.MIME_INCOMPATIVEL],
        [wavExplicito({ formato: 'flac' }), C.FORMATO_DESCONHECIDO],
        [wavExplicito({ arquivo: '../Taverna.wav' }), C.NOME_INVALIDO],
        [wavExplicito({ arquivo: 'sub/Taverna.wav' }), C.NOME_INVALIDO],
        [wavExplicito({ hash: 'curto' }), C.MIDIA_INVALIDA],
        [{ currentTitle: 'Taverna', midia: { versao: 9, audio: {} } }, C.MIDIA_INVALIDA],
        [{ currentTitle: 'Taverna', midia: 'wav' }, C.MIDIA_INVALIDA],
        [{ currentTitle: 'Taverna', midia: { versao: 1 } }, C.MIDIA_INVALIDA],
    ];
    for (const [item, codigo] of casos) {
        const r = lerMidiaDoItem(item);
        assert.ok(!r.ok, JSON.stringify(item));
        assert.equal(r.codigo, codigo, JSON.stringify(item));
        assert.equal(r.item, 'Taverna');
        assert.match(r.mensagem, /Taverna/);
    }
});

test('ST13a: cabeçalho RIFF/WAVE contra ID3/quadro MPEG; nunca converte nem renomeia', () => {
    assert.equal(detectarFormatoPorBytes(wavBytes), 'wav');
    assert.equal(detectarFormatoPorBytes(mp3Id3), 'mp3');
    assert.equal(detectarFormatoPorBytes(mp3Sync), 'mp3');
    assert.equal(detectarFormatoPorBytes(new Uint8Array([1, 2, 3])), null);
    assert.equal(detectarFormatoPorBytes(new Uint8Array(0)), null);
    assert.equal(detectarFormatoPorBytes(new TextEncoder().encode('RIFF\0\0\0\0AVI ')), null);
    const item = { currentTitle: 'Taverna' };
    assert.deepEqual(conferirCabecalhoDoItem({ item, nomeArquivo: 'Taverna.wav', formato: 'wav', bytes: wavBytes.slice(0, 16) }), { ok: true });
    assert.deepEqual(conferirCabecalhoDoItem({ item, nomeArquivo: 'Taverna.mp3', formato: 'mp3', bytes: mp3Id3 }), { ok: true });
    const wavDizendoMp3 = conferirCabecalhoDoItem({ item, nomeArquivo: 'Taverna.mp3', formato: 'mp3', bytes: wavBytes });
    assert.ok(!wavDizendoMp3.ok && wavDizendoMp3.codigo === C.CABECALHO_INCOMPATIVEL && /conteúdo é wav/.test(wavDizendoMp3.mensagem) && wavDizendoMp3.item === 'Taverna');
    const mp3DizendoWav = conferirCabecalhoDoItem({ item, nomeArquivo: 'Taverna.wav', formato: 'wav', bytes: mp3Sync });
    assert.ok(!mp3DizendoWav.ok && /conteúdo é mp3/.test(mp3DizendoWav.mensagem));
    const lixo = conferirCabecalhoDoItem({ item, nomeArquivo: 'Taverna.wav', formato: 'wav', bytes: new Uint8Array(16) });
    assert.ok(!lixo.ok && /RIFF\/WAVE/.test(lixo.mensagem));
});

test('ST13a: hash declarado é conferido só quando existe', () => {
    const item = { currentTitle: 'Taverna' };
    assert.deepEqual(conferirHashDoItem({ item, nomeArquivo: 'a.wav', hashDeclarado: null, hashCalculado: hash }), { ok: true });
    assert.deepEqual(conferirHashDoItem({ item, nomeArquivo: 'a.wav', hashDeclarado: hash, hashCalculado: hash.toUpperCase() }), { ok: true });
    const r = conferirHashDoItem({ item, nomeArquivo: 'a.wav', hashDeclarado: hash, hashCalculado: 'b'.repeat(64) });
    assert.ok(!r.ok && r.codigo === C.HASH_DIVERGENTE);
});

test('ST13a: nomes estáticos (presets padrão) e leitura sem tocar áudio nem servidor', () => {
    assert.deepEqual(nomesEstaticosDoItem({ currentTitle: 'Chuva' }), { ok: true, audio: 'Chuva.mp3', imagem: 'Chuva.jpg', formato: 'mp3', explicita: false });
    assert.deepEqual(nomesEstaticosDoItem(wavExplicito()), { ok: true, audio: 'Taverna.wav', imagem: 'Taverna.jpg', formato: 'wav', explicita: true });
    assert.equal(nomesEstaticosDoItem(wavExplicito({ mime: 'audio/mpeg' })).ok, false);
    // fixture antiga real: o metadado do preset de exemplo continua legado
    for (const item of [{ currentTitle: 'x', genres: [], tags: [], hotkey: null, markers: [] }, { currentTitle: 'y', midia: undefined }]) {
        assert.equal(/** @type {any} */ (lerMidiaDoItem(item)).explicita, false);
    }
});
