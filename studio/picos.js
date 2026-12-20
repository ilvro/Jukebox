// @ts-check
// Serviço de picos do Studio (ST05b): fila de uma análise pesada por vez, priorizando o que está
// visível, com recusa por orçamento ANTES de decodificar ou alocar, cache de pirâmides por chave
// (hash/taxa/versão) e descarte de resultados atrasados. O PCM vem de `midias.js`/`decodificacao.js`;
// nada é decodificado ao montar a tela, só fontes de clipes visíveis, uma por vez.

import {
    BLOCO_BASE_QUADROS,
    QUADROS_POR_PASSO,
    bytesDaPiramide,
    criarChavePicos,
    criarNivelBase,
    estimarOrcamentoPicos,
    finalizarPiramide,
    preencherNivelBase,
} from './picos.mjs';
import { CODIGOS_RECURSO, estimarBytesPcm, estimarOrcamentoDecode } from './recursos.mjs';

/** Teto de memória das pirâmides em cache (LRU). Cada pirâmide custa ~1/128 do PCM. */
export const LIMITE_BYTES_CACHE_PICOS = 16 * 1024 * 1024;

/** Estados observáveis de uma fonte na UI. */
export const ESTADO_PICOS = Object.freeze({
    AUSENTE: /** @type {const} */ ('ausente'),
    NA_FILA: /** @type {const} */ ('na-fila'),
    ANALISANDO: /** @type {const} */ ('analisando'),
    PRONTO: /** @type {const} */ ('pronto'),
    BLOQUEADO: /** @type {const} */ ('bloqueado'),
    INDISPONIVEL: /** @type {const} */ ('indisponivel'),
    ERRO: /** @type {const} */ ('erro'),
});

/**
 * Pedido de picos de uma fonte, com os metadados do documento (nunca o PCM).
 * @typedef {Object} PedidoPicos
 * @property {string} hash
 * @property {number} sampleRate Taxa do projeto.
 * @property {number} originalFrames
 * @property {number} originalSampleRate
 * @property {number} channels
 * @property {number} projectFrames
 */

/**
 * @typedef {Object} EstadoPicos
 * @property {typeof ESTADO_PICOS[keyof typeof ESTADO_PICOS]} estado
 * @property {string | null} motivo
 * @property {import('./picos.mjs').PiramidePicos | null} piramide
 */

/**
 * @typedef {Object} ExecutorPicos
 * @property {string} nome
 * @property {boolean} copiaPcm Verdadeiro se o executor precisa de uma cópia do PCM (worker).
 * @property {(entrada: { canais: Float32Array[], quadros: number, signal: AbortSignal }) => Promise<{ piramide: import('./picos.mjs').PiramidePicos, bytesCopiados: number, bytesTransferidos: number, maiorPassoMs: number }>} executar
 */

/** @param {AbortSignal | undefined} signal */
function verificarAborto(signal) {
    if (signal?.aborted) {
        const erro = new Error('Análise de picos cancelada.');
        erro.name = 'AbortError';
        throw erro;
    }
}

/** @param {unknown} erro */
function ehAborto(erro) {
    return Boolean(erro && typeof erro === 'object' && /** @type {any} */ (erro).name === 'AbortError') ||
        /** @type {any} */ (erro)?.codigo === 'ABORTADO';
}

/** Cede o fio principal entre passos da varredura. */
function cederFio() {
    return new Promise((resolver) => setTimeout(resolver, 0));
}

/**
 * Executor que varre o PCM no lugar, em passos de ~1 Mi quadros com cessão entre eles.
 * Não copia nem transfere buffers.
 * @param {{ ceder?: () => Promise<unknown>, agora?: () => number }} [opcoes]
 * @returns {ExecutorPicos}
 */
export function criarExecutorNoLugar(opcoes = {}) {
    const ceder = opcoes.ceder ?? cederFio;
    const agora = opcoes.agora ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    return {
        nome: 'no-lugar',
        copiaPcm: false,
        async executar({ canais, quadros, signal }) {
            verificarAborto(signal);
            const base = criarNivelBase(quadros, canais.length);
            const blocosPorPasso = Math.max(1, Math.floor(QUADROS_POR_PASSO / BLOCO_BASE_QUADROS));
            let maiorPassoMs = 0;
            for (let b = 0; b < base.blocos; b += blocosPorPasso) {
                const t0 = agora();
                preencherNivelBase(base, canais, quadros, b, b + blocosPorPasso);
                maiorPassoMs = Math.max(maiorPassoMs, agora() - t0);
                if (b + blocosPorPasso < base.blocos) {
                    await ceder();
                    verificarAborto(signal);
                }
            }
            const t1 = agora();
            const piramide = finalizarPiramide(base, quadros);
            maiorPassoMs = Math.max(maiorPassoMs, agora() - t1);
            return { piramide, bytesCopiados: 0, bytesTransferidos: 0, maiorPassoMs };
        },
    };
}

/**
 * Executor com Worker de módulo. Copia cada canal (o buffer original continua com o dono, ex. o
 * transporte) e transfere só a cópia; cancelar encerra o worker e descarta o resultado.
 * @param {{ criarWorker?: () => Worker }} [opcoes]
 * @returns {ExecutorPicos}
 */
export function criarExecutorWorker(opcoes = {}) {
    const criarWorker = opcoes.criarWorker ?? (() => new Worker(new URL('./picos-worker.js', import.meta.url), { type: 'module' }));
    return {
        nome: 'worker',
        copiaPcm: true,
        executar({ canais, quadros, signal }) {
            return new Promise((resolver, rejeitar) => {
                try {
                    verificarAborto(signal);
                } catch (erro) {
                    rejeitar(erro);
                    return;
                }
                const worker = criarWorker();
                const copias = canais.map((c) => c.slice(0, quadros));
                const bytesCopiados = copias.reduce((s, c) => s + c.byteLength, 0);
                const encerrar = () => {
                    signal.removeEventListener('abort', aoAbortar);
                    worker.terminate();
                };
                const aoAbortar = () => {
                    encerrar();
                    const erro = new Error('Análise de picos cancelada.');
                    erro.name = 'AbortError';
                    rejeitar(erro);
                };
                signal.addEventListener('abort', aoAbortar, { once: true });
                worker.onmessage = (evento) => {
                    encerrar();
                    if (evento.data?.erro) {
                        rejeitar(new Error(evento.data.erro));
                        return;
                    }
                    const piramide = evento.data.piramide;
                    resolver({ piramide, bytesCopiados, bytesTransferidos: bytesCopiados + bytesDaPiramide(piramide), maiorPassoMs: 0 });
                };
                worker.onerror = (evento) => {
                    encerrar();
                    rejeitar(new Error(evento.message || 'Falha no worker de picos.'));
                };
                worker.postMessage({ id: 1, canais: copias }, copias.map((c) => c.buffer));
            });
        },
    };
}

/**
 * Cria o serviço de picos.
 * @param {{
 *   registroMidias: ReturnType<typeof import('./midias.js').criarRegistroMidias>,
 *   decodificador: ReturnType<typeof import('./decodificacao.js').criarDecodificadorStudio>,
 *   executor?: ExecutorPicos | null,
 *   executorReserva?: ExecutorPicos | null,
 *   limiteBytesCache?: number,
 *   limiteBytesTrabalho?: number,
 * }} opcoes
 */
export function criarServicoPicos(opcoes) {
    const { registroMidias, decodificador } = opcoes;
    const executorReserva = opcoes.executorReserva ?? criarExecutorNoLugar();
    const executorPrincipal = opcoes.executor === undefined
        ? (typeof Worker === 'function' ? criarExecutorWorker() : executorReserva)
        : (opcoes.executor ?? executorReserva);
    const limiteBytesCache = opcoes.limiteBytesCache ?? LIMITE_BYTES_CACHE_PICOS;
    const limiteBytesTrabalho = opcoes.limiteBytesTrabalho ?? registroMidias.obterLimiteBytesTrabalhoPcm();

    /** @type {Map<string, EstadoPicos>} */
    const estados = new Map();
    /** @type {Map<string, { piramide: import('./picos.mjs').PiramidePicos, bytes: number }>} */
    const cache = new Map();
    /** @type {Map<string, { chave: string, pedido: PedidoPicos }>} */
    const pendentes = new Map();
    /** @type {{ chave: string, pedido: PedidoPicos, abort: AbortController, token: number } | null} */
    let rodando = null;
    /** @type {string[]} */
    let ordemVisiveis = [];
    let proximoToken = 1;
    let destruido = false;
    /** @type {Set<() => void>} */
    const ouvintes = new Set();
    const estatisticas = {
        analisesConcluidas: 0,
        analisesDescartadas: 0,
        recusasPorOrcamento: 0,
        bytesCopiados: 0,
        bytesTransferidos: 0,
        maiorPassoMs: 0,
    };

    /** @type {EstadoPicos} */
    const ESTADO_VAZIO = { estado: ESTADO_PICOS.AUSENTE, motivo: null, piramide: null };

    /** @param {string} chave @param {EstadoPicos} novo */
    function definirEstado(chave, novo) {
        const atual = estados.get(chave);
        if (atual && atual.estado === novo.estado && atual.motivo === novo.motivo && atual.piramide === novo.piramide) return;
        estados.set(chave, novo);
        for (const fn of [...ouvintes]) {
            try { fn(); } catch { /* ouvinte da UI não derruba a fila */ }
        }
    }

    /** @param {string} chave */
    function esquecer(chave) {
        if (estados.delete(chave)) {
            for (const fn of [...ouvintes]) {
                try { fn(); } catch { /* idem */ }
            }
        }
    }

    /** @param {string} chave @param {import('./picos.mjs').PiramidePicos} piramide */
    function guardarNoCache(chave, piramide) {
        const bytes = bytesDaPiramide(piramide);
        cache.delete(chave);
        cache.set(chave, { piramide, bytes });
        let total = 0;
        for (const item of cache.values()) total += item.bytes;
        for (const [k, item] of cache) {
            if (total <= limiteBytesCache || k === chave) break;
            cache.delete(k);
            total -= item.bytes;
            estados.delete(k);
        }
    }

    /** @param {PedidoPicos} pedido */
    function chaveDe(pedido) {
        return criarChavePicos({ hash: pedido.hash, sampleRate: pedido.sampleRate });
    }

    /**
     * Estado atual de uma fonte (promove a pirâmide no LRU quando pronta).
     * @param {PedidoPicos | { hash: string, sampleRate: number }} pedido
     * @returns {EstadoPicos}
     */
    function obterEstado(pedido) {
        const chave = chaveDe(/** @type {PedidoPicos} */ (pedido));
        const item = cache.get(chave);
        if (item) {
            cache.delete(chave);
            cache.set(chave, item);
            return { estado: ESTADO_PICOS.PRONTO, motivo: null, piramide: item.piramide };
        }
        return estados.get(chave) ?? ESTADO_VAZIO;
    }

    /**
     * Decide a ordem de trabalho: só o que está visível. Pendentes que saíram da tela são
     * descartados; a análise em curso de uma fonte que saiu da tela é cancelada e seu resultado
     * ignorado. Chamar de novo com o mesmo conjunto não cria trabalho (pan/zoom é barato).
     * @param {PedidoPicos[]} pedidos Em ordem de prioridade (o mais importante primeiro).
     */
    function definirVisiveis(pedidos) {
        if (destruido) return;
        ordemVisiveis = pedidos.map(chaveDe);
        const visiveis = new Set(ordemVisiveis);
        for (const chave of [...pendentes.keys()]) {
            if (!visiveis.has(chave)) {
                pendentes.delete(chave);
                esquecer(chave);
            }
        }
        if (rodando && !visiveis.has(rodando.chave)) rodando.abort.abort();
        for (const pedido of pedidos) {
            const chave = chaveDe(pedido);
            if (cache.has(chave) || pendentes.has(chave) || rodando?.chave === chave) continue;
            const atual = estados.get(chave);
            if (atual && (atual.estado === ESTADO_PICOS.BLOQUEADO || atual.estado === ESTADO_PICOS.ERRO)) continue;
            if (!registroMidias.obterPorHash(pedido.hash)) {
                definirEstado(chave, { estado: ESTADO_PICOS.INDISPONIVEL, motivo: 'Mídia não carregada neste navegador.', piramide: null });
                continue;
            }
            pendentes.set(chave, { chave, pedido });
            definirEstado(chave, { estado: ESTADO_PICOS.NA_FILA, motivo: null, piramide: null });
        }
        void bombear();
    }

    async function bombear() {
        if (rodando || destruido) return;
        const chave = ordemVisiveis.find((k) => pendentes.has(k));
        if (!chave) return;
        const item = /** @type {{ chave: string, pedido: PedidoPicos }} */ (pendentes.get(chave));
        pendentes.delete(chave);
        const job = { chave, pedido: item.pedido, abort: new AbortController(), token: proximoToken++ };
        rodando = job;
        definirEstado(chave, { estado: ESTADO_PICOS.ANALISANDO, motivo: null, piramide: null });
        try {
            await executarJob(job);
        } finally {
            if (rodando === job) rodando = null;
            if (!destruido) void bombear();
        }
    }

    /**
     * @param {{ chave: string, pedido: PedidoPicos, abort: AbortController, token: number }} job
     */
    async function executarJob(job) {
        const { chave, pedido, abort } = job;
        const { signal } = abort;
        const donoPin = `picos-${job.token}`;
        const ref = { hash: pedido.hash, sampleRate: pedido.sampleRate };
        let pinou = false;
        /** @param {string} motivo */
        const bloquear = (motivo) => {
            estatisticas.recusasPorOrcamento += 1;
            definirEstado(chave, { estado: ESTADO_PICOS.BLOQUEADO, motivo, piramide: null });
        };
        try {
            const resumo = registroMidias.obterResumoCachePcm();
            let variante = registroMidias.obterDerivadoPcm(ref);
            if (!variante) {
                // Recusa ANTES de ler o blob ou alocar PCM: só metadados do documento e do registro.
                const entrada = registroMidias.obterPorHash(pedido.hash);
                if (!entrada) {
                    definirEstado(chave, { estado: ESTADO_PICOS.INDISPONIVEL, motivo: 'Mídia não carregada neste navegador.', piramide: null });
                    return;
                }
                const orcamento = estimarOrcamentoDecode({
                    bytesArquivo: entrada.tamanhoBytes,
                    quadros: pedido.originalFrames,
                    canais: pedido.channels,
                    sampleRate: pedido.originalSampleRate,
                    sampleRateAlvo: pedido.sampleRate,
                    mimeType: entrada.mimeType,
                    bytesResidentes: resumo.bytesUsados,
                    bytesResidentesPinados: resumo.bytesPinados,
                    limiteBytesTrabalho,
                });
                if (!orcamento.admitido) {
                    bloquear(orcamento.mensagem ?? 'Fonte acima das guardas de memória: forma de onda indisponível.');
                    return;
                }
            }

            // Orçamento da própria análise (cópia para o worker + pirâmide), também antes de alocar.
            const bytesPcm = estimarBytesPcm(pedido.projectFrames, pedido.channels) ?? 0;
            let executor = executorPrincipal;
            let orcPicos = estimarOrcamentoPicos({
                quadros: pedido.projectFrames,
                canais: pedido.channels,
                bytesCopia: executor.copiaPcm ? bytesPcm : 0,
                bytesResidentesPinados: resumo.bytesPinados,
                limiteBytesTrabalho,
            });
            if (!orcPicos.admitido && executor.copiaPcm) {
                executor = executorReserva;
                orcPicos = estimarOrcamentoPicos({
                    quadros: pedido.projectFrames,
                    canais: pedido.channels,
                    bytesCopia: 0,
                    bytesResidentesPinados: resumo.bytesPinados,
                    limiteBytesTrabalho,
                });
            }
            if (!orcPicos.admitido) {
                bloquear(orcPicos.motivo ?? 'Análise de picos acima do orçamento.');
                return;
            }

            if (!variante) {
                const preparada = await decodificador.prepararFonte({
                    hash: pedido.hash,
                    sampleRateAlvo: pedido.sampleRate,
                    donoPin,
                    signal,
                });
                variante = preparada.variante;
                pinou = true;
            } else {
                pinou = registroMidias.pinarDerivadoPcm(ref, donoPin);
            }
            verificarAborto(signal);

            /** @type {Awaited<ReturnType<ExecutorPicos['executar']>>} */
            let resultado;
            try {
                resultado = await executor.executar({ canais: variante.canais, quadros: variante.convertedFrames, signal });
            } catch (erro) {
                if (ehAborto(erro) || executor === executorReserva) throw erro;
                resultado = await executorReserva.executar({ canais: variante.canais, quadros: variante.convertedFrames, signal });
            }

            // Resultado atrasado: cancelado ou superado depois de pronto é descartado sem tocar no cache.
            if (signal.aborted || destruido || rodando !== job) {
                estatisticas.analisesDescartadas += 1;
                esquecer(chave);
                return;
            }
            estatisticas.analisesConcluidas += 1;
            estatisticas.bytesCopiados += resultado.bytesCopiados;
            estatisticas.bytesTransferidos += resultado.bytesTransferidos;
            estatisticas.maiorPassoMs = Math.max(estatisticas.maiorPassoMs, resultado.maiorPassoMs);
            guardarNoCache(chave, resultado.piramide);
            definirEstado(chave, { estado: ESTADO_PICOS.PRONTO, motivo: null, piramide: resultado.piramide });
        } catch (erro) {
            if (signal.aborted || ehAborto(erro)) {
                estatisticas.analisesDescartadas += 1;
                esquecer(chave);
                return;
            }
            const codigo = /** @type {any} */ (erro)?.codigo;
            const porGuarda = typeof codigo === 'string' && codigo in CODIGOS_RECURSO;
            const mensagem = erro instanceof Error ? erro.message : 'Falha ao analisar a fonte.';
            if (porGuarda) bloquear(mensagem);
            else definirEstado(chave, { estado: ESTADO_PICOS.ERRO, motivo: mensagem, piramide: null });
        } finally {
            if (pinou) registroMidias.despinarDerivadoPcm(ref, donoPin);
        }
    }

    /**
     * Inscreve um ouvinte de mudança de estado.
     * @param {() => void} fn
     * @returns {() => void}
     */
    function aoMudar(fn) {
        ouvintes.add(fn);
        return () => { ouvintes.delete(fn); };
    }

    /** Cancela tudo e libera caches. */
    function destruir() {
        destruido = true;
        pendentes.clear();
        rodando?.abort.abort();
        cache.clear();
        estados.clear();
        ouvintes.clear();
    }

    return Object.freeze({
        definirVisiveis,
        obterEstado,
        aoMudar,
        destruir,
        obterEstatisticas: () => ({ ...estatisticas, emCache: cache.size, pendentes: pendentes.size, rodando: rodando !== null }),
    });
}

/** @typedef {ReturnType<typeof criarServicoPicos>} ServicoPicos */
