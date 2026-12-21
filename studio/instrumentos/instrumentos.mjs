// @ts-check
// Descritor de instrumento e capacidades (IN13a): contrato puro do sampler `sampler-wav-v1`.
// Sem áudio, I/O nem armazenamento. Tempos do descritor em segundos (independem da taxa do projeto);
// o plano de síntese os converte em quadros. Amostras são identificadas por hash (nunca por URL).

import { ehObjetoSimples as ehObjetoEstrito } from '../validacao.mjs';
import { ehInteiroSeguro } from '../tempo.mjs';
import { serializarCanonico, sha256Hex } from './derivados.mjs';

export const FORMATO_SAMPLER_WAV_V1 = 'sampler-wav-v1';
/** Formatos habilitados nesta fase. SF2/SFZ ficam desabilitados (ver `docs/instrumentos-bancos.md`). */
export const FORMATOS_INSTRUMENTO = Object.freeze([FORMATO_SAMPLER_WAV_V1]);
/** Faixa máxima de pitch bend aceita num descritor (semitons). */
export const BEND_MAXIMO_SEMITONS = 24;
export const POLIFONIA_MAXIMA_DESCRITOR = 1024;

export const CODIGOS_DESCRITOR = Object.freeze({
    DESCRITOR_INVALIDO: 'DESCRITOR_INVALIDO',
    FORMATO_NAO_SUPORTADO: 'FORMATO_NAO_SUPORTADO',
    CAMPO_INVALIDO: 'CAMPO_INVALIDO',
    ZONA_INVALIDA: 'ZONA_INVALIDA',
    ZONA_DUPLICADA: 'ZONA_DUPLICADA',
    HASH_INVALIDO: 'HASH_INVALIDO',
    LOOP_INVALIDO: 'LOOP_INVALIDO',
    AMOSTRA_INCONSISTENTE: 'AMOSTRA_INCONSISTENTE',
    ENVELOPE_INVALIDO: 'ENVELOPE_INVALIDO',
    CAPACIDADE_INVALIDA: 'CAPACIDADE_INVALIDA',
    ZONA_FORA_DA_EXTENSAO: 'ZONA_FORA_DA_EXTENSAO',
    TAMANHO_EXCEDIDO: 'TAMANHO_EXCEDIDO',
});

/**
 * @typedef {Object} ProblemaDescritor
 * @property {string} codigo
 * @property {string} caminho
 * @property {string} mensagem
 */

/**
 * Zona de amostra: mapeia uma faixa de altura e de velocidade a uma amostra WAV identificada por hash.
 * @typedef {Object} ZonaAmostra
 * @property {string} id
 * @property {[number, number]} pitchRange Altura MIDI mínima e máxima, inclusivas (0-127).
 * @property {[number, number]} velocityRange Velocidade mínima e máxima, inclusivas (1-127).
 * @property {number} rootPitch Altura em que a amostra soa sem transposição.
 * @property {string} sampleHash SHA-256 hexadecimal (64 caracteres minúsculos) dos bytes da amostra (arquivo WAV importado; PCM int16 LE nos timbres procedurais).
 * @property {number} sampleRate Taxa da amostra.
 * @property {number} sampleFrames Quadros da amostra (> 0).
 * @property {number} sampleBytes Tamanho do WAV em bytes (conta no tamanho do banco).
 * @property {{ startFrame: number, endFrame: number }} [loop] Quadros da amostra, `[startFrame, endFrame)`; sem loop a voz acaba com a amostra.
 * @property {number} gain Ganho linear da zona (> 0, <= 4).
 */

/**
 * Envelope ADSR. O release começa no note-off efetivo (já considerando o pedal).
 * @typedef {Object} EnvelopeAdsr
 * @property {number} attackSeconds
 * @property {number} decaySeconds
 * @property {number} sustainLevel 0-1.
 * @property {number} releaseSeconds
 */

/**
 * Capacidades declaradas: o que excede é bloqueado, nunca descartado em silêncio.
 * @typedef {Object} CapacidadesInstrumento
 * @property {number} minPitch Extensão: menor altura tocável.
 * @property {number} maxPitch Extensão: maior altura tocável.
 * @property {number} maxPolyphony Vozes simultâneas máximas (sem roubo de voz).
 * @property {boolean} pedal Suporta sustain (CC64).
 * @property {number} [pitchBendRangeSemitones] Faixa de bend (± semitons) para o valor extremo; ausente = bend não suportado.
 * @property {number} latencySeconds Atraso entre note-on e o início audível.
 * @property {number} maxTailSeconds Cauda máxima aceita após a última liberação.
 * @property {number} maxBytes Tamanho máximo do banco (soma dos WAVs distintos).
 */

/**
 * @typedef {Object} DescritorInstrumento
 * @property {'sampler-wav-v1'} format
 * @property {string} name
 * @property {string} [description] Origem/direitos em texto livre.
 * @property {ZonaAmostra[]} zones
 * @property {EnvelopeAdsr} envelope
 * @property {CapacidadesInstrumento} capabilities
 */

const ehObjeto = /** @type {(v: unknown) => v is Record<string, any>} */ (ehObjetoEstrito);
const ehTexto = (/** @type {unknown} */ v) => typeof v === 'string' && v.trim().length > 0;
const ehNumero = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isFinite(v);
const ehInteiroEm = (/** @type {unknown} */ v, /** @type {number} */ min, /** @type {number} */ max) => ehInteiroSeguro(v) && v >= min && v <= max;
const HASH_HEX = /^[0-9a-f]{64}$/;

/**
 * Valida o descritor sem mutar. Nunca lança.
 * @param {unknown} d
 * @param {string} [base]
 * @returns {ProblemaDescritor[]}
 */
export function validarDescritorInstrumento(d, base = 'instrumento') {
    /** @type {ProblemaDescritor[]} */
    const problemas = [];
    const exigir = (/** @type {unknown} */ ok, /** @type {string} */ codigo, /** @type {string} */ caminho, /** @type {string} */ mensagem) => {
        if (!ok) problemas.push({ codigo, caminho, mensagem });
    };
    if (!ehObjeto(d)) {
        exigir(false, CODIGOS_DESCRITOR.DESCRITOR_INVALIDO, base, 'O descritor deve ser um objeto.');
        return problemas;
    }
    exigir(FORMATOS_INSTRUMENTO.includes(d.format), CODIGOS_DESCRITOR.FORMATO_NAO_SUPORTADO, `${base}.format`, `format deve ser ${FORMATOS_INSTRUMENTO.join(', ')} (SF2/SFZ não estão habilitados).`);
    exigir(ehTexto(d.name), CODIGOS_DESCRITOR.CAMPO_INVALIDO, `${base}.name`, 'name deve ser uma string não vazia.');
    if (d.description !== undefined) exigir(ehTexto(d.description), CODIGOS_DESCRITOR.CAMPO_INVALIDO, `${base}.description`, 'description deve ser uma string não vazia.');

    // Envelope.
    const e = d.envelope;
    if (!ehObjeto(e)) exigir(false, CODIGOS_DESCRITOR.ENVELOPE_INVALIDO, `${base}.envelope`, 'envelope deve ser um objeto.');
    else {
        for (const k of ['attackSeconds', 'decaySeconds', 'releaseSeconds']) {
            exigir(ehNumero(e[k]) && e[k] >= 0 && e[k] <= 60, CODIGOS_DESCRITOR.ENVELOPE_INVALIDO, `${base}.envelope.${k}`, `${k} deve ser um número entre 0 e 60.`);
        }
        exigir(ehNumero(e.sustainLevel) && e.sustainLevel >= 0 && e.sustainLevel <= 1, CODIGOS_DESCRITOR.ENVELOPE_INVALIDO, `${base}.envelope.sustainLevel`, 'sustainLevel deve ser um número entre 0 e 1.');
    }

    // Capacidades.
    const c = d.capabilities;
    /** @type {Record<string, any> | null} */
    let cap = null;
    if (!ehObjeto(c)) exigir(false, CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA, `${base}.capabilities`, 'capabilities deve ser um objeto.');
    else {
        cap = c;
        const cc = `${base}.capabilities`;
        exigir(ehInteiroEm(c.minPitch, 0, 127), CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA, `${cc}.minPitch`, 'minPitch deve ser um inteiro de 0 a 127.');
        exigir(ehInteiroEm(c.maxPitch, 0, 127), CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA, `${cc}.maxPitch`, 'maxPitch deve ser um inteiro de 0 a 127.');
        if (ehInteiroEm(c.minPitch, 0, 127) && ehInteiroEm(c.maxPitch, 0, 127)) exigir(c.minPitch <= c.maxPitch, CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA, `${cc}.maxPitch`, 'minPitch deve ser <= maxPitch.');
        exigir(ehInteiroEm(c.maxPolyphony, 1, POLIFONIA_MAXIMA_DESCRITOR), CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA, `${cc}.maxPolyphony`, `maxPolyphony deve ser um inteiro de 1 a ${POLIFONIA_MAXIMA_DESCRITOR}.`);
        exigir(typeof c.pedal === 'boolean', CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA, `${cc}.pedal`, 'pedal deve ser booleano.');
        if (c.pitchBendRangeSemitones !== undefined) {
            exigir(ehNumero(c.pitchBendRangeSemitones) && c.pitchBendRangeSemitones > 0 && c.pitchBendRangeSemitones <= BEND_MAXIMO_SEMITONS, CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA, `${cc}.pitchBendRangeSemitones`, `pitchBendRangeSemitones deve ser um número maior que 0 e até ${BEND_MAXIMO_SEMITONS} (omita para declarar que bend não é suportado).`);
        }
        exigir(ehNumero(c.latencySeconds) && c.latencySeconds >= 0 && c.latencySeconds <= 5, CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA, `${cc}.latencySeconds`, 'latencySeconds deve ser um número entre 0 e 5.');
        exigir(ehNumero(c.maxTailSeconds) && c.maxTailSeconds >= 0 && c.maxTailSeconds <= 600, CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA, `${cc}.maxTailSeconds`, 'maxTailSeconds deve ser um número entre 0 e 600.');
        exigir(ehInteiroEm(c.maxBytes, 1, Number.MAX_SAFE_INTEGER), CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA, `${cc}.maxBytes`, 'maxBytes deve ser um inteiro seguro positivo.');
    }

    // Zonas.
    if (!Array.isArray(d.zones) || d.zones.length === 0) {
        exigir(false, CODIGOS_DESCRITOR.ZONA_INVALIDA, `${base}.zones`, 'zones deve ser uma lista não vazia.');
        return problemas;
    }
    const ids = new Set();
    /** @type {Map<string, Record<string, any>>} */
    const porHash = new Map();
    let bytesTotal = 0;
    d.zones.forEach((/** @type {unknown} */ z, /** @type {number} */ i) => {
        const cz = `${base}.zones[${i}]`;
        if (!ehObjeto(z)) return exigir(false, CODIGOS_DESCRITOR.ZONA_INVALIDA, cz, 'Zona deve ser um objeto.');
        if (!ehTexto(z.id)) exigir(false, CODIGOS_DESCRITOR.ZONA_INVALIDA, `${cz}.id`, 'id da zona deve ser uma string não vazia.');
        else if (ids.has(z.id)) exigir(false, CODIGOS_DESCRITOR.ZONA_DUPLICADA, `${cz}.id`, `id de zona duplicado: "${z.id}".`);
        else ids.add(z.id);
        const faixa = (/** @type {string} */ k, /** @type {number} */ min, /** @type {number} */ max) => {
            const r = z[k];
            const ok = Array.isArray(r) && r.length === 2 && ehInteiroEm(r[0], min, max) && ehInteiroEm(r[1], min, max) && r[0] <= r[1];
            exigir(ok, CODIGOS_DESCRITOR.ZONA_INVALIDA, `${cz}.${k}`, `${k} deve ser [mín, máx] inteiros entre ${min} e ${max}, com mín <= máx.`);
            return ok ? /** @type {[number, number]} */ (r) : null;
        };
        const fp = faixa('pitchRange', 0, 127);
        faixa('velocityRange', 1, 127);
        exigir(ehInteiroEm(z.rootPitch, 0, 127), CODIGOS_DESCRITOR.ZONA_INVALIDA, `${cz}.rootPitch`, 'rootPitch deve ser um inteiro de 0 a 127.');
        exigir(ehNumero(z.gain) && z.gain > 0 && z.gain <= 4, CODIGOS_DESCRITOR.ZONA_INVALIDA, `${cz}.gain`, 'gain deve ser um número maior que 0 e até 4.');
        exigir(typeof z.sampleHash === 'string' && HASH_HEX.test(z.sampleHash), CODIGOS_DESCRITOR.HASH_INVALIDO, `${cz}.sampleHash`, 'sampleHash deve ser SHA-256 hexadecimal minúsculo (64 caracteres).');
        const okTaxa = ehInteiroEm(z.sampleRate, 1, 1_000_000);
        const okQuadros = ehInteiroEm(z.sampleFrames, 1, Number.MAX_SAFE_INTEGER);
        const okBytes = ehInteiroEm(z.sampleBytes, 1, Number.MAX_SAFE_INTEGER);
        exigir(okTaxa, CODIGOS_DESCRITOR.ZONA_INVALIDA, `${cz}.sampleRate`, 'sampleRate da amostra deve ser um inteiro positivo.');
        exigir(okQuadros, CODIGOS_DESCRITOR.ZONA_INVALIDA, `${cz}.sampleFrames`, 'sampleFrames deve ser um inteiro positivo.');
        exigir(okBytes, CODIGOS_DESCRITOR.ZONA_INVALIDA, `${cz}.sampleBytes`, 'sampleBytes deve ser um inteiro positivo.');
        if (z.loop !== undefined) {
            const l = z.loop;
            const ok = ehObjeto(l) && ehInteiroEm(l.startFrame, 0, Number.MAX_SAFE_INTEGER) && ehInteiroEm(l.endFrame, 0, Number.MAX_SAFE_INTEGER) && l.startFrame < l.endFrame && (!okQuadros || l.endFrame <= z.sampleFrames);
            exigir(ok, CODIGOS_DESCRITOR.LOOP_INVALIDO, `${cz}.loop`, 'loop deve ter startFrame < endFrame <= sampleFrames (quadros da amostra).');
        }
        if (cap && fp && ehInteiroEm(cap.minPitch, 0, 127) && ehInteiroEm(cap.maxPitch, 0, 127)) {
            exigir(fp[1] >= cap.minPitch && fp[0] <= cap.maxPitch, CODIGOS_DESCRITOR.ZONA_FORA_DA_EXTENSAO, `${cz}.pitchRange`, 'A faixa de altura da zona não toca a extensão declarada.');
        }
        if (typeof z.sampleHash === 'string' && okTaxa && okQuadros && okBytes) {
            const antes = porHash.get(z.sampleHash);
            if (!antes) {
                porHash.set(z.sampleHash, z);
                bytesTotal += z.sampleBytes;
            } else {
                exigir(antes.sampleRate === z.sampleRate && antes.sampleFrames === z.sampleFrames && antes.sampleBytes === z.sampleBytes, CODIGOS_DESCRITOR.AMOSTRA_INCONSISTENTE, cz, `A amostra ${z.sampleHash} aparece com taxa, quadros ou bytes diferentes.`);
            }
        }
    });
    if (cap && ehInteiroEm(cap.maxBytes, 1, Number.MAX_SAFE_INTEGER)) {
        exigir(bytesTotal <= cap.maxBytes, CODIGOS_DESCRITOR.TAMANHO_EXCEDIDO, `${base}.capabilities.maxBytes`, `As amostras somam ${bytesTotal} bytes, acima de maxBytes (${cap.maxBytes}).`);
    }
    return problemas;
}

/**
 * Hash do descritor (SHA-256 da serialização canônica). É o `instrument.bankHash` da receita: mudar zonas,
 * envelope ou capacidades muda o hash; ordem das chaves não.
 * @param {DescritorInstrumento} d
 * @returns {string}
 */
export function hashDescritorInstrumento(d) {
    return sha256Hex(serializarCanonico(d));
}

/**
 * Soma dos bytes dos WAVs distintos do banco.
 * @param {DescritorInstrumento} d
 */
export function bytesDoBanco(d) {
    const vistos = new Set();
    let total = 0;
    for (const z of d.zones) {
        if (vistos.has(z.sampleHash)) continue;
        vistos.add(z.sampleHash);
        total += z.sampleBytes;
    }
    return total;
}

/**
 * Hashes das amostras que o banco exige (ordenados, sem repetição): base da verificação "banco ausente" (IN13b).
 * @param {DescritorInstrumento} d
 * @returns {string[]}
 */
export function hashesDeAmostras(d) {
    return [...new Set(d.zones.map((z) => z.sampleHash))].sort();
}
