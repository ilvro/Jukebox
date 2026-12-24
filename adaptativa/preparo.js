// @ts-check
// Adaptador de preparo das camadas: mede o PCM depois de decodificado (decodificador injetado, sem DOM).
// Não reamostra, não estica nem normaliza. MA09b (no fim): preparador com fila serial de decode, cache por hash/taxa,
// pin por execução e token por tentativa.

import { converterComprimentoEntreTaxas } from '../studio/tempo.mjs';
import { medirCanais } from './camadas.mjs';
import { chaveCache, estimarPreparoAdaptativo, politicaInicialAdaptativa } from './recursos.mjs';

/**
 * @typedef {Object} PcmDecodificado
 * @property {number} [sampleRate] Taxa resultante, quando o decodificador a informa.
 * @property {number} originalSampleRate
 * @property {number} [channels]
 * @property {number} originalFrames
 * @property {Float32Array[]} canais
 */

/**
 * @param {{
 *   decodificar: (hash: string, sampleRate: number, signal?: AbortSignal) => Promise<PcmDecodificado>,
 *   hash: string,
 *   sampleRate: number,
 *   signal?: AbortSignal,
 * }} params
 * @returns {Promise<{ ok: true, analysis: import('./documento.mjs').AnaliseCamada } | { ok: false, erro: { codigo: string, mensagem: string } }>}
 */
export async function analisarCamada({ decodificar, hash, sampleRate, signal }) {
    /** @param {string} codigo @param {string} mensagem */
    const falha = (codigo, mensagem) => ({ ok: /** @type {const} */ (false), erro: { codigo, mensagem } });
    const cancelado = () => falha('CANCELADO', 'A análise da camada foi cancelada.');
    if (signal?.aborted) return cancelado();

    /** @type {PcmDecodificado} */
    let pcm;
    try {
        pcm = await decodificar(hash, sampleRate, signal);
    } catch (e) {
        if (signal?.aborted || /** @type {any} */ (e)?.name === 'AbortError') return cancelado();
        return falha('DECODIFICACAO_FALHOU', e instanceof Error ? e.message : String(e));
    }
    if (signal?.aborted) return cancelado();

    const canais = pcm?.canais;
    if (!Array.isArray(canais) || canais.length < 1 || canais.length > 32 || !canais.every((c) => c instanceof Float32Array && c.length === canais[0].length)) {
        return falha('CANAIS_INVALIDOS', 'O decodificador devolveu canais ausentes, em excesso ou de comprimentos diferentes.');
    }
    if (pcm.channels !== undefined && pcm.channels !== canais.length) return falha('CANAIS_INVALIDOS', 'O número de canais informado difere dos canais devolvidos.');
    if (pcm.sampleRate !== undefined && pcm.sampleRate !== sampleRate) {
        return falha('TAXA_DIVERGENTE', `O decodificador devolveu ${pcm.sampleRate} Hz; o projeto usa ${sampleRate} Hz.`);
    }
    const esperado = converterComprimentoEntreTaxas(pcm.originalFrames, pcm.originalSampleRate, sampleRate);
    if (canais[0].length !== esperado) {
        return falha('TAXA_DIVERGENTE', `Os canais têm ${canais[0].length} quadros, mas ${pcm.originalFrames} quadros a ${pcm.originalSampleRate} Hz equivalem a ${esperado} a ${sampleRate} Hz.`);
    }
    const { peak, frames, channels } = medirCanais(canais);
    if (!Number.isFinite(peak)) return falha('AUDIO_INVALIDO', 'O áudio decodificado tem amostras não finitas.');
    return { ok: true, analysis: { sourceHash: hash, sampleRate, frames, channels, peak } };
}

// ---------------------------------------------------------------------------------------------------------------
// MA09b — preparador cancelável. PCM como Float32Array[] (virar AudioBuffer é do grafo). Sem DOM nem Web Audio.

/**
 * @typedef {Object} PedidoPreparo
 * @property {string} dono Execução dona dos pins.
 * @property {number} sampleRateContexto
 * @property {import('./recursos.mjs').CanalPreparo[]} canais
 * @property {{ hash: string, sampleRate: number | null, channelCount: number | null, frames: number | null, bytesComprimidos: number | null } | null} reserva
 * @property {{ bytesResidentes: number } | null} ativo
 * @property {'completo' | 'reserva'} [escolha] `'reserva'` é a escolha visível do usuário.
 */
/** @typedef {{ canais: Float32Array[], sampleRate: number, frames: number }} PcmResidente */
/** @typedef {'reserva' | 'parar-anterior'} OfertaPreparo */
/**
 * @typedef {{ ok: true, modo: 'completo' | 'reserva', pcm: Map<string, PcmResidente>, estimativa: ReturnType<typeof estimarPreparoAdaptativo>, liberar: () => void }
 *   | { ok: false, codigo: 'SEM_MEMORIA' | 'RESERVA_NECESSARIA' | 'CANAL_INVALIDO' | 'CANCELADO', ofertas: OfertaPreparo[], mensagem?: string, layerId?: string, estimativa?: ReturnType<typeof estimarPreparoAdaptativo> }} ResultadoPreparo
 */

/** @param {unknown} e */
const ehAborto = (e) => /** @type {any} */ (e)?.name === 'AbortError';

/**
 * Valida o PCM decodificado contra os metadados do canal (taxa, canais, quadros ±0, amostras finitas).
 * @param {any} pcm @param {{ sampleRate: number | null, channelCount: number | null, frames: number | null }} meta @param {number} taxaCtx
 * @returns {string | null} Motivo da falha.
 */
function verificarPcm(pcm, meta, taxaCtx) {
    const canais = pcm?.canais;
    if (!Array.isArray(canais) || canais.length < 1 || !canais.every((c) => c instanceof Float32Array && c.length === canais[0].length)) return 'Canais ausentes ou de comprimentos diferentes.';
    if (pcm.sampleRate !== undefined && pcm.sampleRate !== taxaCtx) return `O decodificador devolveu ${pcm.sampleRate} Hz; o contexto usa ${taxaCtx} Hz.`;
    if (canais.length !== meta.channelCount) return `Esperados ${meta.channelCount} canais; recebidos ${canais.length}.`;
    const esperado = converterComprimentoEntreTaxas(/** @type {number} */ (meta.frames), /** @type {number} */ (meta.sampleRate), taxaCtx);
    if (canais[0].length !== esperado) return `Esperados ${esperado} quadros; recebidos ${canais[0].length}.`;
    if (!Number.isFinite(medirCanais(canais).peak)) return 'Amostras não finitas.';
    return null;
}

/**
 * @param {{
 *   decodificar: (hash: string, sampleRate: number, signal?: AbortSignal) => Promise<{ canais: Float32Array[], sampleRate?: number }>,
 *   politica?: import('./recursos.mjs').PoliticaAdaptativa,
 *   estimar?: typeof estimarPreparoAdaptativo,
 * }} params
 */
export function criarPreparador({ decodificar, politica = politicaInicialAdaptativa(), estimar = estimarPreparoAdaptativo }) {
    /** @typedef {{ dono: string, cancelado: boolean, concluida: boolean, controle: AbortController, chaves: Set<string> }} Tentativa */
    /** @type {Map<string, PcmResidente & { bytes: number, pins: Set<Tentativa> }>} */
    const cache = new Map();
    /** @type {Map<string, Set<Tentativa>>} */
    const tentativas = new Map();
    /** @type {Map<string, Tentativa>} Tentativa em andamento por dono. */
    const emAndamento = new Map();
    let fila = Promise.resolve();
    let descartado = false;

    /** @param {Tentativa} t */
    function despinar(t) {
        for (const k of t.chaves) {
            const e = cache.get(k);
            if (!e) continue;
            e.pins.delete(t);
            if (e.pins.size === 0) cache.delete(k);
        }
        t.chaves.clear();
    }
    /** @param {Tentativa} t */
    function cancelar(t) {
        t.cancelado = true;
        t.controle.abort();
        despinar(t);
    }
    /** @template T @param {() => Promise<T>} tarefa @returns {Promise<T>} */
    function enfileirar(tarefa) {
        const r = fila.then(tarefa);
        fila = r.then(() => undefined, () => undefined);
        return r;
    }

    /** @param {PedidoPreparo} pedido @param {{ signal?: AbortSignal }} [opcoes] @returns {Promise<ResultadoPreparo>} */
    async function preparar(pedido, { signal } = {}) {
        const dono = pedido.dono;
        const anterior = emAndamento.get(dono);
        if (anterior) cancelar(anterior);
        /** @type {Tentativa} */
        const t = { dono, cancelado: false, concluida: false, controle: new AbortController(), chaves: new Set() };
        emAndamento.set(dono, t);
        if (!tentativas.has(dono)) tentativas.set(dono, new Set());
        /** @type {Set<Tentativa>} */ (tentativas.get(dono)).add(t);
        const aoAbortar = () => cancelar(t);
        if (signal?.aborted) cancelar(t);
        else signal?.addEventListener('abort', aoAbortar, { once: true });
        /** @type {ResultadoPreparo} */
        const cancelado = { ok: false, codigo: 'CANCELADO', ofertas: [] };
        let entregue = false;
        const fim = () => {
            t.concluida = true;
            if (!entregue) tentativas.get(dono)?.delete(t);
            signal?.removeEventListener('abort', aoAbortar);
            if (emAndamento.get(dono) === t) emAndamento.delete(dono);
        };
        try {
            if (descartado || t.cancelado) { cancelar(t); return cancelado; }
            const chavesCache = () => [...cache.keys()];
            const entradaEstimativa = (/** @type {{ bytesResidentes: number } | null} */ ativo) => ({
                sampleRateContexto: pedido.sampleRateContexto, canais: pedido.canais, reserva: pedido.reserva, ativo, cachePinado: { hashesPinados: chavesCache() },
            });
            const est = estimar(entradaEstimativa(pedido.ativo), politica);
            const escolheuReserva = pedido.escolha === 'reserva';
            const reservaCabe = !!est.reserva?.cabe;
            const usarReserva = escolheuReserva ? reservaCabe : est.decisao === 'reserva';
            if (est.decisao === 'erro' || (escolheuReserva && !reservaCabe)) {
                // O motivo envolve a execução anterior se, sem ela, haveria caminho possível.
                /** @type {OfertaPreparo[]} */
                let ofertas = [];
                if (pedido.ativo) {
                    const sem = estimar(entradaEstimativa(null), politica);
                    if (sem.decisao !== 'erro') ofertas = sem.reserva?.cabe ? ['reserva', 'parar-anterior'] : ['parar-anterior'];
                }
                return { ok: false, codigo: 'SEM_MEMORIA', ofertas, estimativa: est, mensagem: est.motivos.map((m) => m.mensagem).join(' ') };
            }
            if (est.decisao === 'reserva' && !escolheuReserva) return { ok: false, codigo: 'RESERVA_NECESSARIA', ofertas: ['reserva'], estimativa: est };

            /** @type {Array<{ id: string, hash: string, sampleRate: number | null, channelCount: number | null, frames: number | null }>} */
            const alvo = usarReserva
                ? [{ id: 'reserva', .../** @type {NonNullable<PedidoPreparo['reserva']>} */ (pedido.reserva) }]
                : pedido.canais.map((c) => ({ id: c.layerId, hash: c.hash, sampleRate: c.sampleRate, channelCount: c.channelCount, frames: c.frames }));
            const taxa = pedido.sampleRateContexto;
            /** @type {Map<string, PcmResidente>} */
            const pcm = new Map();
            for (const c of alvo) {
                if (t.cancelado) { cancelar(t); return cancelado; }
                const chave = chaveCache(c.hash, taxa);
                let entrada = cache.get(chave);
                if (!entrada) {
                    /** @type {string | null} */
                    let erro = null;
                    /** @type {any} */
                    let bruto = null;
                    try {
                        bruto = await enfileirar(async () => {
                            if (t.cancelado) return null; // não inicia decode de tentativa cancelada
                            return decodificar(c.hash, taxa, t.controle.signal);
                        });
                    } catch (e) {
                        if (t.cancelado || ehAborto(e)) { cancelar(t); return cancelado; }
                        erro = e instanceof Error ? e.message : String(e);
                    }
                    if (t.cancelado) { cancelar(t); return cancelado; } // conclusão tardia: nada é entregue nem cacheado
                    if (erro === null) erro = verificarPcm(bruto, c, taxa);
                    if (erro !== null) {
                        despinar(t);
                        const ofertas = !usarReserva && pedido.reserva && reservaCabe ? /** @type {OfertaPreparo[]} */ (['reserva']) : [];
                        return { ok: false, codigo: 'CANAL_INVALIDO', layerId: c.id, ofertas, mensagem: erro, estimativa: est };
                    }
                    const canais = /** @type {Float32Array[]} */ (bruto.canais);
                    // Outra tentativa pode ter inserido a mesma chave durante o await; reaproveita.
                    entrada = cache.get(chave) ?? { canais, sampleRate: taxa, frames: canais[0].length, bytes: canais.length * canais[0].length * 4, pins: new Set() };
                    cache.set(chave, entrada);
                }
                entrada.pins.add(t);
                t.chaves.add(chave);
                pcm.set(c.id, { canais: entrada.canais, sampleRate: entrada.sampleRate, frames: entrada.frames });
            }
            if (t.cancelado) { cancelar(t); return cancelado; }
            entregue = true;
            return { ok: true, modo: usarReserva ? 'reserva' : 'completo', pcm, estimativa: est, liberar: () => { despinar(t); tentativas.get(dono)?.delete(t); } };
        } finally {
            fim();
        }
    }

    /** @param {string} dono */
    function liberarDono(dono) {
        for (const t of tentativas.get(dono) ?? []) {
            if (!t.concluida) t.cancelado = true, t.controle.abort();
            despinar(t);
        }
        tentativas.delete(dono);
    }

    function estatisticas() {
        let bytesResidentes = 0;
        /** @type {Record<string, number>} */
        const pinsPorChave = {};
        for (const [k, e] of cache) {
            bytesResidentes += e.bytes;
            pinsPorChave[k] = new Set([...e.pins].map((p) => p.dono)).size;
        }
        return { entradas: cache.size, bytesResidentes, pinsPorChave };
    }

    function descartar() {
        descartado = true;
        for (const set of tentativas.values()) for (const t of set) { t.cancelado = true; t.controle.abort(); }
        tentativas.clear();
        emAndamento.clear();
        cache.clear();
    }

    return { preparar, liberarDono, estatisticas, descartar };
}
