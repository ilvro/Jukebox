// Exemplos compartilhados dos testes de instrumentos (não é um teste: fora do glob *.test.mjs).
import { criarFonte, criarGeradorIdSequencial, criarProjeto } from '../studio/projeto.mjs';
import { criarEnvelopeInstrumentos } from '../studio/instrumentos/documento.mjs';

const opcoes = { gerarId: criarGeradorIdSequencial('t'), agora: () => '2026-12-13T00:00:00.000Z' };

export function nota(id, extra = {}) {
    return { id, startFrame: 0, durationFrames: 4800, pitch: 60, velocity: 90, channel: 0, origin: 'inferida', ...extra };
}

export function dadosExemplo() {
    return {
        groups: [{
            id: 'grp-1', name: 'Cena', composition: 'stems', originSourceId: 'src-a', sampleRate: 48000, lengthFrames: 768000,
            members: [{ sourceId: 'src-a', role: 'piano', offsetFrames: 0 }, { sourceId: 'src-b', role: 'baixo', offsetFrames: -120, lengthFrames: 700000 }],
        }],
        takes: [{
            id: 'tom-1', sourceId: 'src-a', sourceHash: 'hash-a', startFrame: 0, endFrame: 96000, sampleRate: 48000,
            contextBeforeFrames: 4800, protocolVersion: '1', tool: 'basic-pitch', model: 'bp', weightsHash: 'w1',
            parameters: { limiar: 0.5 }, seed: 7, measuredCompensationFrames: -12, outputHashes: ['out-1'],
            origin: 'estimada', evaluation: 'pendente',
        }],
        scores: [
            { id: 'par-1', revision: 1, sourceTakeId: 'tom-1', sampleRate: 48000, origin: 'inferida', notes: [nota('n1', { confidence: 0.8 }), nota('n2', { startFrame: 4800, pitch: 64 })], controls: [{ id: 'c1', type: 'pitch-bend', frame: 100, channel: 0, value: -100 }], midiOrigin: { bytesBase64: 'TVRoZA==', division: { ppq: 480 }, tempoMap: [{ tick: 0, uspq: 500000 }] } },
            { id: 'par-2', revision: 1, sourceTakeId: 'tom-1', sampleRate: 48000, origin: 'manual', derivedFromScoreId: 'par-1', notes: [nota('n1', { origin: 'manual' })], controls: [] },
        ],
        recipes: [
            { id: 'rec-1', scoreId: 'par-2', scoreRevision: 1, instrument: { bankHash: 'banco-1', name: 'Sine' }, parameters: { ganho: 1 }, sampleRate: 48000, latencyFrames: 0, tailFrames: 9600, outputHashes: ['aud-1'] },
            { id: 'rec-2', scoreId: 'par-1', scoreRevision: 1, instrument: { bankHash: 'banco-1' }, parameters: {}, sampleRate: 48000, latencyFrames: 0, tailFrames: 0, outputHashes: [] },
        ],
    };
}

export function projetoExemplo(dados) {
    const fonte = (id, hash) => criarFonte({ id, hash, name: `${id}.wav`, mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 768000 }, opcoes);
    const projeto = criarProjeto({ id: 'prj-1', sources: [fonte('src-a', 'hash-a'), fonte('src-b', 'hash-b')] }, opcoes);
    if (dados) projeto.extensions.instrumentos = criarEnvelopeInstrumentos(dados);
    return projeto;
}

