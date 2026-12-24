// Cena de referência "Casa vazia" (docs/musica-adaptativa.md): 4 camadas, 4 estados, 120 BPM 4/4 (pulso de semínima),
// loop de 768000 quadros a 48 kHz. Ganhos em dB do plano convertidos para linear. Reuso nas fichas puras de MA.

import { criarEnvelopeAdaptativa } from '../../adaptativa/documento.mjs';
import { criarFonte, criarProjeto } from '../../studio/projeto.mjs';

export const TAXA_CASA_VAZIA = 48000;
export const QUADROS_CASA_VAZIA = 768000;
export const dbParaLinear = (/** @type {number} */ db) => 10 ** (db / 20);

export const CAMADAS_CASA_VAZIA = ['ambiente', 'caixa', 'cordas', 'bateria'];

/** Matriz em dB; `null` = silêncio (chave ausente em `gains`). */
const MATRIZ_DB = {
    exploracao: { ambiente: 0, caixa: -3, cordas: null, bateria: null },
    tensao: { ambiente: -3, caixa: -6, cordas: -3, bateria: null },
    combate: { ambiente: -6, caixa: null, cordas: 0, bateria: -3 },
    desfecho: { ambiente: -3, caixa: -3, cordas: null, bateria: null },
};
const NOMES = { exploracao: 'Exploração', tensao: 'Tensão', combate: 'Combate', desfecho: 'Desfecho' };

/** @returns {import('../../adaptativa/documento.mjs').DadosAdaptativa} */
export function dadosCasaVazia() {
    return {
        id: 'casa-vazia',
        revision: 1,
        groupId: null,
        grid: { bpm: 120, numerator: 4, denominator: 4, pulseUnit: 4, firstBeatFrame: 0 },
        markers: [{ id: 'ponte', name: 'Ponte (6 s)', frame: 288000 }],
        loop: { startFrame: 0, endFrame: QUADROS_CASA_VAZIA },
        initialStateId: 'exploracao',
        layers: CAMADAS_CASA_VAZIA.map((id) => ({
            id, name: id, sourceId: `src-${id}`, gain: 1, mode: /** @type {const} */ ('additive'), offsetFrames: 0,
            analysis: { sourceHash: `hash-${id}`, sampleRate: TAXA_CASA_VAZIA, frames: QUADROS_CASA_VAZIA, channels: 2, peak: 0.2 },
        })),
        states: Object.entries(MATRIZ_DB).map(([id, db]) => ({
            id,
            name: NOMES[/** @type {keyof typeof NOMES} */ (id)],
            icon: null,
            gains: Object.fromEntries(Object.entries(db).filter(([, v]) => v !== null).map(([c, v]) => [c, dbParaLinear(/** @type {number} */ (v))])),
        })),
        transitions: [
            { id: 'padrao', from: null, to: null, boundary: 'bar', durationPulses: 2, curve: 'linear', priority: 0 },
            { id: 'tensao-ponte', from: 'exploracao', to: 'tensao', boundary: 'marker', markerId: 'ponte', markerFallback: 'cycle', durationFrames: 48000, curve: 'potencia-constante', priority: 1 },
        ],
        exit: { stateId: 'desfecho' },
    };
}

/** Projeto com as quatro fontes de 768000 quadros e a extensão adaptativa (ou outra fornecida). */
export function projetoCasaVazia(dados = dadosCasaVazia()) {
    return criarProjeto({
        id: 'prj-casa-vazia',
        sampleRate: TAXA_CASA_VAZIA,
        sources: CAMADAS_CASA_VAZIA.map((c) => criarFonte({
            id: `src-${c}`, hash: `hash-${c}`, name: `${c}.wav`, mimeType: 'audio/wav',
            originalSampleRate: TAXA_CASA_VAZIA, channels: 2, originalFrames: QUADROS_CASA_VAZIA, projectFrames: QUADROS_CASA_VAZIA,
        })),
        extensions: { adaptativa: criarEnvelopeAdaptativa(dados) },
    });
}

/** Manifesto runtime V1 coerente com a cena. */
export function manifestoCasaVazia() {
    const d = dadosCasaVazia();
    return {
        formatVersion: 1, catalogVersion: 1, engineVersion: 1,
        compositionId: d.id, revision: d.revision, sampleRate: TAXA_CASA_VAZIA, originFrame: 0, lengthFrames: QUADROS_CASA_VAZIA,
        grid: d.grid, markers: d.markers,
        channels: CAMADAS_CASA_VAZIA.map((layerId) => ({ layerId, name: layerId, gain: 1, ref: `canais/${layerId}.wav`, hash: `hash-${layerId}`, format: 'wav-pcm', channelCount: 2, frames: QUADROS_CASA_VAZIA })),
        states: d.states,
        transitions: [
            { id: 'padrao', from: null, to: null, boundary: 'bar', durationFrames: 48000, curve: 'linear', priority: 0 },
        ],
        loop: d.loop, exit: d.exit, initialStateId: d.initialStateId,
        fallback: { ref: 'reserva.wav', hash: 'hash-reserva', stateId: 'exploracao', frames: QUADROS_CASA_VAZIA, channelCount: 2 },
    };
}
