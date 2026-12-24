// Composição curta de verdade (PCM pequeno) para compilar, publicar e tocar pacotes nos testes.

import { criarEnvelopeAdaptativa } from '../../adaptativa/documento.mjs';
import { compilarPacote } from '../../adaptativa/pacote.js';
import { criarFonte, criarProjeto } from '../../studio/projeto.mjs';

export const TAXA_CURTA = 8000;
export const QUADROS_CURTOS = 4000;
const OFFSET_CAIXA = 20;

const CAMADAS = [
    { id: 'ambiente', canais: 2, quadros: QUADROS_CURTOS + 50, valores: [0.1, 0.2], offset: 0, gain: 1 },
    { id: 'caixa', canais: 1, quadros: QUADROS_CURTOS, valores: [0.25], offset: OFFSET_CAIXA, gain: 2 },
];

/** PCM por hash de fonte. */
export const pcmCurto = () => new Map(CAMADAS.map((c) => [`hash-${c.id}`, { sampleRate: TAXA_CURTA, canais: c.valores.map((v) => new Float32Array(c.quadros).fill(v)) }]));

export function projetoCurto({ revision = 1 } = {}) {
    // A caixa entra 20 quadros depois: só publica com o grupo IN03 aceito.
    const grupo = {
        id: 'g1', composition: 'stems', originSourceId: 'src-ambiente', sampleRate: TAXA_CURTA, lengthFrames: QUADROS_CURTOS + 50,
        members: CAMADAS.map((c) => ({ sourceId: `src-${c.id}`, role: c.id, offsetFrames: c.offset })),
        acceptance: { toleranceFrames: 0, driftFrames: {} },
    };
    const dados = {
        id: 'curta', revision, groupId: 'g1', grid: null, markers: [], loop: { startFrame: 100, endFrame: QUADROS_CURTOS }, initialStateId: 'calmo',
        layers: CAMADAS.map((c) => ({
            id: c.id, name: c.id, sourceId: `src-${c.id}`, gain: c.gain, mode: 'additive', offsetFrames: c.offset,
            analysis: { sourceHash: `hash-${c.id}`, sampleRate: TAXA_CURTA, frames: c.quadros, channels: c.canais, peak: Math.max(...c.valores) },
        })),
        states: [
            { id: 'calmo', name: 'Calmo', icon: null, gains: { ambiente: 0.5, caixa: 0.25 } },
            { id: 'tenso', name: 'Tenso', icon: null, gains: { caixa: 1 } },
        ],
        transitions: [{ id: 'padrao', from: null, to: null, boundary: 'cycle', durationFrames: 800, curve: 'linear', priority: 0 }],
        exit: null,
    };
    return criarProjeto({
        id: 'prj-curto', name: 'Curta', sampleRate: TAXA_CURTA,
        sources: CAMADAS.map((c) => criarFonte({ id: `src-${c.id}`, hash: `hash-${c.id}`, name: `${c.id}.wav`, mimeType: 'audio/wav', originalSampleRate: TAXA_CURTA, channels: c.canais, originalFrames: c.quadros, projectFrames: c.quadros })),
        extensions: {
            adaptativa: criarEnvelopeAdaptativa(/** @type {any} */ (dados)),
            instrumentos: { schemaVersion: 1, data: { groups: [grupo], takes: [], scores: [], recipes: [] } },
        },
    });
}

/** Compila a composição curta. `mudar(projeto, pcm)` altera a entrada antes. */
export async function pacoteCurto({ mudar, reserva = { stateId: 'calmo' }, signal, aoArquivo } = {}) {
    const projeto = structuredClone(projetoCurto());
    const pcm = pcmCurto();
    mudar?.(projeto, pcm);
    const arquivos = new Map();
    const r = await compilarPacote({
        projeto, reserva, signal,
        obterPcm: async (hash) => { const p = pcm.get(hash); if (!p) throw new Error('decode falhou'); return p; },
        aoArquivo: (a, papel) => { arquivos.set(a.hash, a.bytes); aoArquivo?.(a, papel); },
    });
    return { r, arquivos };
}
