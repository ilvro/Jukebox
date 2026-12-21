// @ts-check
// Banco local de instrumentos por hash (IN13b): descritor `sampler-wav-v1` + amostras PCM identificadas por SHA-256.
// Em memória e sem rede/CDN. Os timbres de referência são gerados em código (`timbres-referencia.mjs`).
// Importar banco do usuário: aqui só o REGISTRO (descritor validado + amostras já decodificadas e conferidas);
// a UI de importação, a leitura de WAV e as guardas ST03 de decodificação entram com IN11b/IN14.

import { LIMITE_BYTES_TRABALHO_PCM } from '../recursos.mjs';
import { hashDescritorInstrumento, hashesDeAmostras, validarDescritorInstrumento } from './instrumentos.mjs';
import { IDS_TIMBRES_REFERENCIA, gerarTimbreReferencia } from './timbres-referencia.mjs';

/** @typedef {import('./instrumentos.mjs').DescritorInstrumento} DescritorInstrumento */
/** @typedef {import('./timbres-referencia.mjs').AmostraPcm} AmostraPcm */

export const CODIGOS_BANCO = Object.freeze({
    BANCO_AUSENTE: 'BANCO_AUSENTE',
    AMOSTRA_AUSENTE: 'AMOSTRA_AUSENTE',
    DESCRITOR_INVALIDO: 'DESCRITOR_INVALIDO',
    AMOSTRA_INCONSISTENTE: 'AMOSTRA_INCONSISTENTE',
    LIMITE_EXCEDIDO: 'LIMITE_EXCEDIDO',
});

/** Teto de PCM float32 mantido pelo banco (mesmo teto de trabalho PCM do Studio). */
export const LIMITE_BYTES_BANCOS_PADRAO = LIMITE_BYTES_TRABALHO_PCM;

/**
 * @typedef {{ ok: true, bankHash: string }
 *   | { ok: false, codigo: string, mensagem: string, hashes?: string[], problemas?: Array<{ codigo: string, caminho: string, mensagem: string }> }} ResultadoBanco
 */

/** @param {AmostraPcm} a */
const bytesAmostra = (a) => a.canais.reduce((s, c) => s + c.byteLength, 0);

/**
 * @param {{ limiteBytes?: number }} [opcoes]
 */
export function criarBancoLocal(opcoes = {}) {
    const limiteBytes = opcoes.limiteBytes ?? LIMITE_BYTES_BANCOS_PADRAO;
    /** @type {Map<string, { descritor: DescritorInstrumento, amostras: Map<string, AmostraPcm>, bytes: number }>} */
    const bancos = new Map();

    const bytesTotais = () => [...bancos.values()].reduce((s, b) => s + b.bytes, 0);

    /**
     * Registra um banco (idempotente por `bankHash`). Exige que todas as amostras do descritor estejam presentes
     * e coerentes (taxa e quadros); amostras extras são recusadas, nada é descartado em silêncio.
     * @param {DescritorInstrumento} descritor
     * @param {ReadonlyMap<string, AmostraPcm>} amostras Por `sampleHash`.
     * @returns {ResultadoBanco}
     */
    function registrar(descritor, amostras) {
        const problemas = validarDescritorInstrumento(descritor);
        if (problemas.length) return { ok: false, codigo: CODIGOS_BANCO.DESCRITOR_INVALIDO, mensagem: 'Descritor inválido: ' + problemas.map((p) => p.mensagem).join(' '), problemas };
        const bankHash = hashDescritorInstrumento(descritor);
        if (bancos.has(bankHash)) return { ok: true, bankHash };
        const exigidos = hashesDeAmostras(descritor);
        const faltando = exigidos.filter((h) => !amostras.has(h));
        if (faltando.length) return { ok: false, codigo: CODIGOS_BANCO.AMOSTRA_AUSENTE, mensagem: `Faltam ${faltando.length} amostras do banco: ${faltando.join(', ')}.`, hashes: faltando };
        const extras = [...amostras.keys()].filter((h) => !exigidos.includes(h)).sort();
        if (extras.length) return { ok: false, codigo: CODIGOS_BANCO.AMOSTRA_INCONSISTENTE, mensagem: `Amostras que o descritor não usa: ${extras.join(', ')}.`, hashes: extras };
        /** @type {Map<string, AmostraPcm>} */
        const guardadas = new Map();
        let bytes = 0;
        for (const z of descritor.zones) {
            const a = /** @type {AmostraPcm} */ (amostras.get(z.sampleHash));
            const coerente = a.sampleRate === z.sampleRate && a.frames === z.sampleFrames && a.canais.length > 0 && a.canais.every((c) => c.length === a.frames);
            if (!coerente) return { ok: false, codigo: CODIGOS_BANCO.AMOSTRA_INCONSISTENTE, mensagem: `A amostra ${z.sampleHash} não confere com a zona "${z.id}" (taxa ou quadros).`, hashes: [z.sampleHash] };
            if (!guardadas.has(z.sampleHash)) { guardadas.set(z.sampleHash, a); bytes += bytesAmostra(a); }
        }
        if (bytesTotais() + bytes > limiteBytes) return { ok: false, codigo: CODIGOS_BANCO.LIMITE_EXCEDIDO, mensagem: `O banco exigiria ${bytesTotais() + bytes} bytes de PCM, acima do limite de ${limiteBytes}. Remova bancos não usados.` };
        bancos.set(bankHash, { descritor: structuredClone(descritor), amostras: guardadas, bytes });
        return { ok: true, bankHash };
    }

    /**
     * Gera e registra um timbre de referência (piano, caixa de música ou cordas de teste).
     * @param {string} id
     * @returns {ResultadoBanco & { descritor?: DescritorInstrumento }}
     */
    function registrarTimbreReferencia(id) {
        const t = gerarTimbreReferencia(id);
        const r = registrar(t.descritor, t.amostras);
        return r.ok ? { ...r, descritor: t.descritor } : r;
    }

    /**
     * Resolve um banco por hash: descritor e amostras, ou erro explícito com os hashes que faltam.
     * @param {string} bankHash
     * @returns {{ ok: true, descritor: DescritorInstrumento, amostras: ReadonlyMap<string, AmostraPcm> }
     *   | { ok: false, codigo: string, mensagem: string, hashes: string[] }}
     */
    function resolver(bankHash) {
        const b = bancos.get(bankHash);
        if (!b) return { ok: false, codigo: CODIGOS_BANCO.BANCO_AUSENTE, mensagem: `O banco ${bankHash} não está no armazenamento local.`, hashes: [bankHash] };
        return { ok: true, descritor: b.descritor, amostras: b.amostras };
    }

    return {
        registrar,
        registrarTimbreReferencia,
        resolver,
        tem: (/** @type {string} */ bankHash) => bancos.has(bankHash),
        remover: (/** @type {string} */ bankHash) => bancos.delete(bankHash),
        listar: () => [...bancos.keys()].sort(),
        bytes: bytesTotais,
        limparTudo: () => bancos.clear(),
    };
}

/** Banco com os três timbres de referência registrados. Devolve também os `bankHash` por id. */
export function criarBancoComTimbresReferencia(/** @type {{ limiteBytes?: number }} */ opcoes = {}) {
    const banco = criarBancoLocal(opcoes);
    /** @type {Record<string, string>} */
    const bankHashes = {};
    for (const id of IDS_TIMBRES_REFERENCIA) {
        const r = banco.registrarTimbreReferencia(id);
        if (!r.ok) throw new Error(`Timbre de referência "${id}" não pôde ser registrado: ${r.mensagem}`);
        bankHashes[id] = r.bankHash;
    }
    return { banco, bankHashes };
}
