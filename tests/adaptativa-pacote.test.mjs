import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arquivosDoManifesto, compilarPacote, pedidoDeSessao, verificarPacote } from '../adaptativa/pacote.js';
import { criarPreparador } from '../adaptativa/preparo.js';
import { criarSessaoAdaptativa } from '../adaptativa/sessao.js';
import { decodificarWavPcm } from '../studio/decodificacao.js';
import { lerCabecalhoWav } from '../studio/publicacao.js';
import { criarContextoFalso } from './fixtures/contexto-audio-falso.mjs';
import { pacoteCurto, projetoCurto, QUADROS_CURTOS as N, TAXA_CURTA as TAXA } from './fixtures/adaptativa-pacote.mjs';

const codigos = (r) => r.problemas.map((p) => `${p.codigo} ${p.caminho}`);

test('compila camadas alinhadas, reserva do estado escolhido e manifesto sem referência ao projeto', async () => {
    const { r, arquivos } = await pacoteCurto();
    assert.equal(r.ok, true);
    const m = r.manifesto;
    assert.deepEqual([m.originFrame, m.lengthFrames, m.sampleRate, m.revision], [0, N, TAXA, 1]);
    assert.deepEqual(m.channels.map((c) => [c.layerId, c.channelCount, c.frames]), [['ambiente', 2, N], ['caixa', 1, N]]);
    assert.deepEqual(m.fallback.stateId, 'calmo');
    assert.equal(m.fallback.frames, N - 100);
    assert.ok(m.transitions.every((t) => Number.isInteger(t.durationFrames) && t.durationPulses === undefined));
    assert.ok(!JSON.stringify(m).includes('src-'), 'nenhum sourceId do projeto');
    for (const a of arquivosDoManifesto(m)) {
        const cab = lerCabecalhoWav(arquivos.get(a.hash));
        assert.deepEqual([cab.canais, cab.quadros, cab.sampleRate], [a.channelCount, a.frames, TAXA]);
    }
    // deslocamento embutido: a caixa começa em 20
    const caixa = decodificarWavPcm(arquivos.get(m.channels[1].hash)).canais[0];
    assert.equal(caixa[19], 0);
    assert.ok(Math.abs(caixa[20] - 0.25) < 1e-4);
    // reserva = ambiente*1*0.5 + caixa(mono nos dois lados)*2*0.25, a partir do início do loop
    const reserva = decodificarWavPcm(arquivos.get(m.fallback.hash)).canais;
    assert.ok(Math.abs(reserva[0][0] - (0.1 * 0.5 + 0.25 * 0.5)) < 1e-4);
    assert.ok(Math.abs(reserva[1][0] - (0.2 * 0.5 + 0.25 * 0.5)) < 1e-4);
});

test('o mesmo projeto gera sempre os mesmos hashes', async () => {
    const a = await pacoteCurto();
    const b = await pacoteCurto();
    assert.deepEqual(a.r.manifesto, b.r.manifesto);
});

test('camada acima de 0 dBFS não é cortada: o excesso vai para o ganho', async () => {
    const { r, arquivos } = await pacoteCurto({ mudar: (p, pcm) => {
        pcm.get('hash-caixa').canais[0].fill(1.25);
        p.extensions.adaptativa.data.layers[1].analysis.peak = 1.25;
        p.extensions.adaptativa.data.layers[1].gain = 0.4;
    } });
    assert.equal(r.ok, true);
    const c = r.manifesto.channels[1];
    assert.ok(Math.abs(c.gain - 0.5) < 1e-12);
    const pcm = decodificarWavPcm(arquivos.get(c.hash)).canais[0];
    assert.ok(Math.abs(pcm[200] * c.gain - 1.25 * 0.4) < 1e-4);
});

test('reserva não escolhida, áudio curto, taxa errada, decode com erro e composição bloqueada são localizados', async () => {
    assert.deepEqual(codigos((await pacoteCurto({ reserva: null })).r), ['RESERVA_AUSENTE fallback']);
    assert.deepEqual(codigos((await pacoteCurto({ reserva: { stateId: 'sumiu' } })).r), ['RESERVA_AUSENTE fallback']);
    const curto = await pacoteCurto({ mudar: (_p, pcm) => { pcm.get('hash-caixa').canais[0] = new Float32Array(10); } });
    assert.deepEqual(codigos(curto.r), ['CANAL_INVALIDO extensions.adaptativa.data.layers[1]']);
    const taxa = await pacoteCurto({ mudar: (_p, pcm) => { pcm.get('hash-ambiente').sampleRate = 44100; } });
    assert.match(taxa.r.problemas[0].mensagem, /44100/);
    const erro = await pacoteCurto({ mudar: (_p, pcm) => pcm.delete('hash-ambiente') });
    assert.deepEqual(codigos(erro.r), ['CANAL_INVALIDO extensions.adaptativa.data.layers[0]']);
    const semLoop = await pacoteCurto({ mudar: (p) => { p.extensions.adaptativa.data.loop = null; } });
    assert.ok(codigos(semLoop.r).some((c) => c.startsWith('LOOP_AUSENTE')));
    assert.equal(semLoop.arquivos.size, 0);
    const sem = await compilarPacote({ projeto: { ...projetoCurto(), extensions: {} }, reserva: null, obterPcm: async () => { throw new Error('não'); }, aoArquivo: () => {} });
    assert.deepEqual(codigos(sem), ['COMPOSICAO_AUSENTE extensions.adaptativa.data']);
});

test('cancelar no meio não entrega pacote', async () => {
    const c = new AbortController();
    const { r } = await pacoteCurto({ signal: c.signal, aoArquivo: () => c.abort() });
    assert.equal(r.cancelado, true);
});

test('validador independente: pacote íntegro abre; falta de canal, reserva, hash trocado e versão futura são localizados', async () => {
    const { r, arquivos } = await pacoteCurto();
    const obterArquivo = async ({ hash }) => arquivos.get(hash) ?? null;
    const manifesto = JSON.parse(JSON.stringify(r.manifesto));
    assert.equal((await verificarPacote({ manifesto, obterArquivo })).ok, true);
    assert.equal((await verificarPacote({ manifesto, obterArquivo: async ({ hash }) => new Blob([arquivos.get(hash)]) })).ok, true);

    const semCanal = await verificarPacote({ manifesto, obterArquivo: async (a) => (a.hash === manifesto.channels[1].hash ? null : arquivos.get(a.hash)) });
    assert.deepEqual(codigos(semCanal), ['ARQUIVO_AUSENTE channels[1]']);
    const trocado = await verificarPacote({ manifesto, obterArquivo: async () => arquivos.get(manifesto.channels[0].hash) });
    assert.deepEqual(codigos(trocado), ['ARQUIVO_DIVERGENTE channels[1].hash']);
    assert.deepEqual(codigos(await verificarPacote({ manifesto: { ...manifesto, fallback: null }, obterArquivo })), ['RESERVA_AUSENTE fallback']);
    assert.deepEqual(codigos(await verificarPacote({ manifesto: { ...manifesto, formatVersion: 2 }, obterArquivo })), ['FORMATO_FUTURO formatVersion']);
    const semId = { ...manifesto, compositionId: '' };
    assert.deepEqual(codigos(await verificarPacote({ manifesto: semId, obterArquivo })), ['MANIFESTO_INVALIDO compositionId']);
    // hash certo com descrição errada: o hash sozinho não prova o alinhamento
    const mentira = structuredClone(manifesto);
    mentira.channels[1].channelCount = 2;
    assert.deepEqual(codigos(await verificarPacote({ manifesto: mentira, obterArquivo })), ['ARQUIVO_DIVERGENTE channels[1]']);
});

test('o pacote sozinho prepara e toca uma sessão', async () => {
    const { r, arquivos } = await pacoteCurto();
    const ctx = criarContextoFalso({ sampleRate: TAXA });
    const preparador = criarPreparador({ decodificar: async (hash) => decodificarWavPcm(arquivos.get(hash)) });
    const sessao = criarSessaoAdaptativa({ abrirSaida: () => ({ contexto: ctx, entrada: ctx.createGain() }), preparador, agendarRepeticao: () => () => {} });
    const p = await sessao.preparar(pedidoDeSessao(r.manifesto));
    assert.equal(p.ok && p.modo, 'completo');
    assert.equal((await sessao.iniciar()).ok, true);
    assert.equal(sessao.estado().ativa.estavel, 'calmo');
    assert.equal(sessao.pedirEstado('tenso').ok, true);
    sessao.descartar();
});
