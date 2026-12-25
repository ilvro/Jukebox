// @ts-check
// Cache verificável de resultados do processador opcional de instrumentos (IN06b).
// Adaptador com armazenamento injetável (memória por padrão), staging privado, validação de
// inventário/hashes/formato e publicação atômica. Não importa `processador.js` nem `jobs.mjs`.

import { calcularChaveDerivado, sha256Hex } from './derivados.mjs';

/** @typedef {import('./documento.mjs').Tomada} Tomada */

export const CODIGOS_CACHE = Object.freeze({
    HASH_DIVERGENTE: 'HASH_DIVERGENTE',
    ARQUIVO_INCOMPLETO: 'ARQUIVO_INCOMPLETO',
    FORMATO_INCOMPATIVEL: 'FORMATO_INCOMPATIVEL',
    INVENTARIO_INVALIDO: 'INVENTARIO_INVALIDO',
    DISCO_CHEIO: 'DISCO_CHEIO',
    ENTRADA_AUSENTE: 'ENTRADA_AUSENTE',
    STAGING_INVALIDO: 'STAGING_INVALIDO',
});

/**
 * @typedef {Object} InsumosChaveCache
 * @property {string} sourceHash
 * @property {number} startFrame
 * @property {number} endFrame
 * @property {number} sampleRate
 * @property {number} [contextBeforeFrames]
 * @property {number} [contextAfterFrames]
 * @property {string} operation
 * @property {string} protocolVersion
 * @property {string} tool
 * @property {string | null} [model]
 * @property {string | null} [weightsHash]
 * @property {Record<string, unknown>} [parameters]
 * @property {number | null} [seed]
 */

/**
 * @typedef {Object} SaidaInventario
 * @property {string} [id]
 * @property {string} [name]
 * @property {string} hash
 * @property {number} [expectedBytes]
 * @property {Uint8Array} bytes
 * @property {number} [sampleRate]
 * @property {number} [channels]
 * @property {number} [durationFrames]
 * @property {number} [frameCount]
 * @property {number} [latencyFrames]
 * @property {number} [startFrame]
 * @property {number} [endFrame]
 * @property {string} [format]
 */

/**
 * @typedef {Object} InventarioResultado
 * @property {SaidaInventario[]} outputs
 * @property {number} [sampleRate]
 * @property {number} [channels]
 * @property {number} [durationFrames]
 * @property {number} [frameCount]
 * @property {number} [latencyFrames]
 * @property {number} [startFrame]
 * @property {number} [endFrame]
 * @property {Record<string, unknown>} [metadados]
 */

/**
 * @typedef {Object} ExpectativaResultado
 * @property {number} [sampleRate]
 * @property {number} [channels]
 * @property {number} [durationFrames]
 * @property {number} [startFrame]
 * @property {number} [endFrame]
 * @property {number} [latencyFrames]
 * @property {number} [maxLatencyFrames]
 * @property {number} [toleranciaQuadros]
 * @property {number} [minOutputs]
 * @property {string[]} [requiredOutputs]
 */

/**
 * @typedef {Object} SaidaVerificada
 * @property {string} id
 * @property {string} name
 * @property {string} hash
 * @property {Uint8Array} bytes
 * @property {number} sizeBytes
 * @property {number | undefined} sampleRate
 * @property {number | undefined} channels
 * @property {number | undefined} durationFrames
 * @property {number | undefined} latencyFrames
 * @property {string | undefined} format
 */

/**
 * @typedef {{ ok: true, outputsVerificados: SaidaVerificada[] }
 *   | { ok: false, codigo: string, mensagem: string, detalhes?: Record<string, unknown> }} ResultadoValidacaoInventario
 */

/**
 * @typedef {Object} ArmazenamentoCache
 * @property {(chave: string) => unknown | null} ler
 * @property {(chave: string, valor: unknown, tamanhoBytes: number) => void} escrever
 * @property {(chave: string) => boolean} remover
 * @property {() => string[]} listarChaves
 * @property {() => number} tamanhoTotalBytes
 * @property {() => void} [limparTudo]
 */

/**
 * @typedef {Object} EntradaCachePublicada
 * @property {string} chave
 * @property {InventarioResultado} inventario
 * @property {SaidaVerificada[]} outputsVerificados
 * @property {string[]} outputHashes
 * @property {number} criadoEmMs
 * @property {number} lastAccessMs
 * @property {number} tamanhoBytes
 * @property {Record<string, unknown>} metadados
 */

/**
 * @typedef {Object} ContextoTomadaProjeto
 * @property {string} id
 * @property {string} sourceId
 * @property {string} sourceHash
 * @property {number} startFrame
 * @property {number} endFrame
 * @property {number} sampleRate
 * @property {number} [contextBeforeFrames]
 * @property {number} [contextAfterFrames]
 * @property {string} protocolVersion
 * @property {string} tool
 * @property {string} [model]
 * @property {string} [weightsHash]
 * @property {Record<string, unknown>} [parameters]
 * @property {number} [seed]
 * @property {number} [measuredCompensationFrames]
 * @property {'manual' | 'estimada'} [origin]
 * @property {'aceita' | 'rejeitada' | 'pendente'} [evaluation]
 * @property {ExpectativaResultado} [esperado]
 */

const PREFIXO_STAGING = 'staging:';
const PREFIXO_PUBLICADO = 'cache:';

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function ehObjeto(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** @param {unknown} v @returns {v is string} */
function ehTextoNaoVazio(v) {
    return typeof v === 'string' && v.trim().length > 0;
}

/** @param {unknown} v @returns {v is number} */
function ehInteiroNaoNegativo(v) {
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

/** @param {unknown} v @returns {v is number} */
function ehInteiroPositivo(v) {
    return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

/** @param {unknown} erro @returns {boolean} */
function ehErroDiscoCheio(erro) {
    if (!erro || typeof erro !== 'object') return false;
    const e = /** @type {{ code?: unknown, name?: unknown, codigo?: unknown }} */ (erro);
    return e.code === 'ENOSPC' || e.name === 'QuotaExceededError' || e.codigo === CODIGOS_CACHE.DISCO_CHEIO;
}

/**
 * Calcula a chave determinística de cache para uma operação do processador.
 * Qualquer alteração em conteúdo, intervalo/contexto, operação, versão de protocolo,
 * ferramenta, modelo, hash de pesos, parâmetros ou semente gera chave diferente.
 *
 * @param {InsumosChaveCache} insumos
 * @returns {string}
 */
export function calcularChaveCacheProcessador(insumos) {
    if (!ehObjeto(insumos)) {
        throw new TypeError('insumos deve ser um objeto.');
    }
    if (!ehTextoNaoVazio(insumos.sourceHash)) {
        throw new TypeError('sourceHash é obrigatório e deve ser uma string não vazia.');
    }
    if (!ehInteiroNaoNegativo(insumos.startFrame) || !ehInteiroNaoNegativo(insumos.endFrame) || insumos.startFrame >= insumos.endFrame) {
        throw new TypeError('Intervalo [startFrame, endFrame) inválido.');
    }
    if (!ehInteiroPositivo(insumos.sampleRate)) {
        throw new TypeError('sampleRate deve ser um inteiro seguro positivo.');
    }
    const contextBeforeFrames = insumos.contextBeforeFrames ?? 0;
    const contextAfterFrames = insumos.contextAfterFrames ?? 0;
    if (!ehInteiroNaoNegativo(contextBeforeFrames) || !ehInteiroNaoNegativo(contextAfterFrames)) {
        throw new TypeError('contextBeforeFrames e contextAfterFrames devem ser inteiros seguros >= 0.');
    }
    if (!ehTextoNaoVazio(insumos.operation)) {
        throw new TypeError('operation é obrigatório.');
    }
    if (!ehTextoNaoVazio(insumos.protocolVersion)) {
        throw new TypeError('protocolVersion é obrigatório.');
    }
    if (!ehTextoNaoVazio(insumos.tool)) {
        throw new TypeError('tool é obrigatório.');
    }
    const parameters = insumos.parameters ?? {};
    if (!ehObjeto(parameters)) {
        throw new TypeError('parameters deve ser um objeto.');
    }
    if (insumos.seed !== undefined && insumos.seed !== null && !Number.isSafeInteger(insumos.seed)) {
        throw new TypeError('seed, quando informado, deve ser um inteiro seguro.');
    }

    return calcularChaveDerivado('cache-processador', {
        sourceHash: insumos.sourceHash,
        startFrame: insumos.startFrame,
        endFrame: insumos.endFrame,
        sampleRate: insumos.sampleRate,
        contextBeforeFrames,
        contextAfterFrames,
        operation: insumos.operation,
        protocolVersion: insumos.protocolVersion,
        tool: insumos.tool,
        model: insumos.model ?? null,
        weightsHash: insumos.weightsHash ?? null,
        parameters,
        seed: insumos.seed ?? null,
    });
}

/**
 * Valida integralmente o inventário de saídas de um resultado antes de publicar ou criar tomada.
 *
 * @param {unknown} resultado
 * @param {ExpectativaResultado} [esperado]
 * @returns {ResultadoValidacaoInventario}
 */
export function validarInventarioResultado(resultado, esperado = {}) {
    if (!ehObjeto(resultado)) {
        return {
            ok: false,
            codigo: CODIGOS_CACHE.INVENTARIO_INVALIDO,
            mensagem: 'Resultado do processador deve ser um objeto com inventário de saídas.',
        };
    }

    const res = /** @type {InventarioResultado} */ (/** @type {unknown} */ (resultado));
    const minOutputs = esperado.minOutputs ?? 1;
    if (!Array.isArray(res.outputs) || res.outputs.length < minOutputs) {
        return {
            ok: false,
            codigo: CODIGOS_CACHE.INVENTARIO_INVALIDO,
            mensagem: `Inventário deve conter ao menos ${minOutputs} saída(s).`,
            detalhes: { quantidade: Array.isArray(res.outputs) ? res.outputs.length : 0, minOutputs },
        };
    }

    const duracaoEsperada = esperado.durationFrames
        ?? (esperado.startFrame !== undefined && esperado.endFrame !== undefined
            ? esperado.endFrame - esperado.startFrame
            : undefined);
    const tolerancia = esperado.toleranciaQuadros ?? 0;

    /** @type {SaidaVerificada[]} */
    const outputsVerificados = [];
    const nomesPresentes = new Set();

    for (let i = 0; i < res.outputs.length; i++) {
        const item = res.outputs[i];
        if (!ehObjeto(item)) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.INVENTARIO_INVALIDO,
                mensagem: `Saída[${i}] do inventário deve ser um objeto.`,
                detalhes: { indice: i },
            };
        }

        if (!ehTextoNaoVazio(item.hash)) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.INVENTARIO_INVALIDO,
                mensagem: `Saída[${i}] não declara hash SHA-256.`,
                detalhes: { indice: i },
            };
        }

        if (!(item.bytes instanceof Uint8Array)) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.ARQUIVO_INCOMPLETO,
                mensagem: `Saída[${i}] não possui bytes reais disponíveis.`,
                detalhes: { indice: i },
            };
        }

        if (item.expectedBytes !== undefined) {
            if (!ehInteiroNaoNegativo(item.expectedBytes)) {
                return {
                    ok: false,
                    codigo: CODIGOS_CACHE.INVENTARIO_INVALIDO,
                    mensagem: `Saída[${i}] tem expectedBytes inválido.`,
                    detalhes: { indice: i, expectedBytes: item.expectedBytes },
                };
            }
            if (item.bytes.byteLength !== item.expectedBytes) {
                return {
                    ok: false,
                    codigo: CODIGOS_CACHE.ARQUIVO_INCOMPLETO,
                    mensagem: `Saída[${i}] incompleta ou truncada: esperado ${item.expectedBytes} bytes, recebido ${item.bytes.byteLength}.`,
                    detalhes: { indice: i, expectedBytes: item.expectedBytes, actualBytes: item.bytes.byteLength },
                };
            }
        } else if (item.bytes.byteLength === 0) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.ARQUIVO_INCOMPLETO,
                mensagem: `Saída[${i}] está vazia (0 bytes).`,
                detalhes: { indice: i, actualBytes: 0 },
            };
        }

        const hashReal = sha256Hex(item.bytes);
        if (hashReal !== item.hash) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.HASH_DIVERGENTE,
                mensagem: `Hash SHA-256 divergente na saída[${i}]: esperado "${item.hash}", obtido "${hashReal}".`,
                detalhes: { indice: i, expectedHash: item.hash, actualHash: hashReal },
            };
        }

        const sampleRate = item.sampleRate ?? res.sampleRate;
        const channels = item.channels ?? res.channels;
        const durationFrames = item.durationFrames ?? item.frameCount ?? res.durationFrames ?? res.frameCount;
        const latencyFrames = item.latencyFrames ?? res.latencyFrames;
        const startFrame = item.startFrame ?? res.startFrame;
        const endFrame = item.endFrame ?? res.endFrame;

        if (esperado.sampleRate !== undefined && sampleRate !== esperado.sampleRate) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.FORMATO_INCOMPATIVEL,
                mensagem: `Taxa de amostragem incompatível na saída[${i}]: esperado ${esperado.sampleRate}, obtido ${String(sampleRate)}.`,
                detalhes: { indice: i, expectedSampleRate: esperado.sampleRate, actualSampleRate: sampleRate },
            };
        }

        if (esperado.channels !== undefined && channels !== esperado.channels) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.FORMATO_INCOMPATIVEL,
                mensagem: `Número de canais incompatível na saída[${i}]: esperado ${esperado.channels}, obtido ${String(channels)}.`,
                detalhes: { indice: i, expectedChannels: esperado.channels, actualChannels: channels },
            };
        }

        if (duracaoEsperada !== undefined) {
            if (!ehInteiroPositivo(durationFrames) || Math.abs(durationFrames - duracaoEsperada) > tolerancia) {
                return {
                    ok: false,
                    codigo: CODIGOS_CACHE.FORMATO_INCOMPATIVEL,
                    mensagem: `Duração em quadros incompatível na saída[${i}]: esperado ${duracaoEsperada} (±${tolerancia}), obtido ${String(durationFrames)}.`,
                    detalhes: { indice: i, expectedDurationFrames: duracaoEsperada, actualDurationFrames: durationFrames, tolerancia },
                };
            }
        }

        if (esperado.startFrame !== undefined && startFrame !== undefined && startFrame !== esperado.startFrame) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.FORMATO_INCOMPATIVEL,
                mensagem: `startFrame incompatível na saída[${i}]: esperado ${esperado.startFrame}, obtido ${startFrame}.`,
                detalhes: { indice: i, expectedStartFrame: esperado.startFrame, actualStartFrame: startFrame },
            };
        }

        if (esperado.endFrame !== undefined && endFrame !== undefined && endFrame !== esperado.endFrame) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.FORMATO_INCOMPATIVEL,
                mensagem: `endFrame incompatível na saída[${i}]: esperado ${esperado.endFrame}, obtido ${endFrame}.`,
                detalhes: { indice: i, expectedEndFrame: esperado.endFrame, actualEndFrame: endFrame },
            };
        }

        if (esperado.latencyFrames !== undefined && latencyFrames !== esperado.latencyFrames) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.FORMATO_INCOMPATIVEL,
                mensagem: `Alinhamento (latencyFrames) incompatível na saída[${i}]: esperado ${esperado.latencyFrames}, obtido ${String(latencyFrames)}.`,
                detalhes: { indice: i, expectedLatencyFrames: esperado.latencyFrames, actualLatencyFrames: latencyFrames },
            };
        }

        if (esperado.maxLatencyFrames !== undefined && latencyFrames !== undefined) {
            if (!Number.isSafeInteger(latencyFrames) || Math.abs(latencyFrames) > esperado.maxLatencyFrames) {
                return {
                    ok: false,
                    codigo: CODIGOS_CACHE.FORMATO_INCOMPATIVEL,
                    mensagem: `Alinhamento (latencyFrames) excede o limite na saída[${i}]: |${latencyFrames}| > ${esperado.maxLatencyFrames}.`,
                    detalhes: { indice: i, maxLatencyFrames: esperado.maxLatencyFrames, actualLatencyFrames: latencyFrames },
                };
            }
        }

        const id = ehTextoNaoVazio(item.id) ? item.id : (ehTextoNaoVazio(item.name) ? item.name : `output-${i}`);
        const name = ehTextoNaoVazio(item.name) ? item.name : id;
        nomesPresentes.add(id);
        nomesPresentes.add(name);

        outputsVerificados.push({
            id,
            name,
            hash: hashReal,
            bytes: item.bytes,
            sizeBytes: item.bytes.byteLength,
            sampleRate,
            channels,
            durationFrames,
            latencyFrames,
            format: item.format,
        });
    }

    if (Array.isArray(esperado.requiredOutputs)) {
        for (const req of esperado.requiredOutputs) {
            if (!nomesPresentes.has(req)) {
                return {
                    ok: false,
                    codigo: CODIGOS_CACHE.INVENTARIO_INVALIDO,
                    mensagem: `Saída obrigatória "${req}" ausente no inventário.`,
                    detalhes: { saidaAusente: req },
                };
            }
        }
    }

    return { ok: true, outputsVerificados };
}

/**
 * Cria um armazenamento em memória compatível com a interface de armazenamento persistente/disco,
 * com suporte a cota em bytes (simula `ENOSPC` / `QuotaExceededError` ao estourar).
 *
 * @param {{ cotaBytes?: number }} [opcoes]
 * @returns {ArmazenamentoCache}
 */
export function criarArmazenamentoMemoria(opcoes = {}) {
    const cotaBytes = opcoes.cotaBytes ?? Infinity;
    /** @type {Map<string, { valor: unknown, tamanhoBytes: number }>} */
    const registros = new Map();
    let totalBytes = 0;

    return {
        ler(chave) {
            const reg = registros.get(chave);
            return reg ? reg.valor : null;
        },
        escrever(chave, valor, tamanhoBytes) {
            const anterior = registros.get(chave);
            const delta = tamanhoBytes - (anterior ? anterior.tamanhoBytes : 0);
            if (totalBytes + delta > cotaBytes) {
                const erro = /** @type {Error & { code?: string }} */ (
                    new Error(`Cota de armazenamento excedida (${totalBytes + delta} > ${cotaBytes} bytes).`)
                );
                erro.name = 'QuotaExceededError';
                erro.code = 'ENOSPC';
                throw erro;
            }
            registros.set(chave, { valor, tamanhoBytes });
            totalBytes += delta;
        },
        remover(chave) {
            const anterior = registros.get(chave);
            if (!anterior) return false;
            totalBytes -= anterior.tamanhoBytes;
            registros.delete(chave);
            return true;
        },
        listarChaves() {
            return [...registros.keys()];
        },
        tamanhoTotalBytes() {
            return totalBytes;
        },
        limparTudo() {
            registros.clear();
            totalBytes = 0;
        },
    };
}

/**
 * Calcula o tamanho total em bytes dos buffers de um inventário.
 * @param {unknown} inventario
 * @returns {number}
 */
function calcularTamanhoInventario(inventario) {
    if (!ehObjeto(inventario) || !Array.isArray(inventario.outputs)) return 0;
    let total = 0;
    for (const out of inventario.outputs) {
        if (ehObjeto(out) && out.bytes instanceof Uint8Array) {
            total += out.bytes.byteLength;
        }
    }
    return total;
}

/**
 * Clona o inventário copiando os `Uint8Array` para isolar staging/cache de mutações externas.
 * @param {InventarioResultado} inventario
 * @returns {InventarioResultado}
 */
function clonarInventario(inventario) {
    return {
        ...inventario,
        metadados: inventario.metadados ? structuredClone(inventario.metadados) : undefined,
        outputs: Array.isArray(inventario.outputs)
            ? inventario.outputs.map((out) => (ehObjeto(out)
                ? {
                    ...out,
                    bytes: out.bytes instanceof Uint8Array ? new Uint8Array(out.bytes) : out.bytes,
                }
                : out))
            : inventario.outputs,
    };
}

/**
 * Cria o gerenciador de cache verificável com staging privado, publicação atômica e limpeza segura.
 *
 * @param {{ armazenamento?: ArmazenamentoCache, cotaBytes?: number, agora?: () => number }} [opcoes]
 */
export function criarCacheResultados(opcoes = {}) {
    const armazenamento = opcoes.armazenamento ?? criarArmazenamentoMemoria({ cotaBytes: opcoes.cotaBytes });
    const agora = opcoes.agora ?? (() => Date.now());
    let sequenciaStaging = 0;

    /**
     * Escreve um resultado candidato em área de staging privada isolada.
     * @param {string} chave
     * @param {InventarioResultado} inventario
     */
    function prepararStaging(chave, inventario) {
        if (!ehTextoNaoVazio(chave)) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.STAGING_INVALIDO,
                mensagem: 'Chave de cache deve ser uma string não vazia.',
            };
        }
        const stagingId = `stg_${++sequenciaStaging}`;
        const chaveStaging = PREFIXO_STAGING + stagingId;
        const copia = ehObjeto(inventario) ? clonarInventario(inventario) : inventario;
        const tamanhoBytes = calcularTamanhoInventario(copia);

        try {
            armazenamento.escrever(chaveStaging, {
                stagingId,
                chave,
                inventario: copia,
                tamanhoBytes,
                criadoEmMs: agora(),
            }, tamanhoBytes);
        } catch (erro) {
            armazenamento.remover(chaveStaging);
            if (ehErroDiscoCheio(erro)) {
                return {
                    ok: false,
                    codigo: CODIGOS_CACHE.DISCO_CHEIO,
                    mensagem: 'Espaço insuficiente ao gravar área de staging.',
                    detalhes: { chave, tamanhoBytes },
                };
            }
            throw erro;
        }

        return { ok: true, stagingId, chave, tamanhoBytes };
    }

    /**
     * Descarta manualmente uma área de staging.
     * @param {string} stagingId
     */
    function descartarStaging(stagingId) {
        return armazenamento.remover(PREFIXO_STAGING + stagingId);
    }

    /**
     * Valida integralmente o staging e promove atomicamente para o cache publicado.
     * Em qualquer falha (hash errado, arquivo incompleto, formato incompatível ou disco cheio),
     * o staging é descartado e nenhuma entrada anterior publicada é corrompida.
     *
     * @param {string} stagingId
     * @param {ExpectativaResultado} [esperado]
     */
    function publicarStaging(stagingId, esperado = {}) {
        const chaveStaging = PREFIXO_STAGING + stagingId;
        const registro = /** @type {{ stagingId: string, chave: string, inventario: InventarioResultado, tamanhoBytes: number, criadoEmMs: number } | null} */ (
            armazenamento.ler(chaveStaging)
        );
        if (!registro) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.STAGING_INVALIDO,
                mensagem: `Área de staging "${stagingId}" não encontrada.`,
            };
        }

        const validacao = validarInventarioResultado(registro.inventario, esperado);
        if (!validacao.ok) {
            armazenamento.remover(chaveStaging);
            return validacao;
        }

        const instante = agora();
        /** @type {EntradaCachePublicada} */
        const entrada = {
            chave: registro.chave,
            inventario: registro.inventario,
            outputsVerificados: validacao.outputsVerificados,
            outputHashes: validacao.outputsVerificados.map((o) => o.hash),
            criadoEmMs: instante,
            lastAccessMs: instante,
            tamanhoBytes: registro.tamanhoBytes,
            metadados: registro.inventario.metadados ? structuredClone(registro.inventario.metadados) : {},
        };

        try {
            armazenamento.escrever(PREFIXO_PUBLICADO + registro.chave, entrada, registro.tamanhoBytes);
        } catch (erro) {
            armazenamento.remover(chaveStaging);
            if (ehErroDiscoCheio(erro)) {
                return {
                    ok: false,
                    codigo: CODIGOS_CACHE.DISCO_CHEIO,
                    mensagem: 'Espaço insuficiente ao publicar resultado no cache.',
                    detalhes: { chave: registro.chave, tamanhoBytes: registro.tamanhoBytes },
                };
            }
            throw erro;
        }

        armazenamento.remover(chaveStaging);
        return { ok: true, chave: registro.chave, entrada };
    }

    /**
     * Obtém uma entrada publicada, revalidando integridade por padrão e atualizando `lastAccessMs`.
     * @param {string} chave
     * @param {{ revalidar?: boolean, esperado?: ExpectativaResultado }} [opcoesLeitura]
     * @returns {EntradaCachePublicada | null}
     */
    function obter(chave, opcoesLeitura = {}) {
        const entrada = /** @type {EntradaCachePublicada | null} */ (armazenamento.ler(PREFIXO_PUBLICADO + chave));
        if (!entrada) return null;

        if (opcoesLeitura.revalidar !== false) {
            const validacao = validarInventarioResultado(entrada.inventario, opcoesLeitura.esperado);
            if (!validacao.ok) return null;
        }

        entrada.lastAccessMs = agora();
        return entrada;
    }

    /**
     * Converte uma entrada do cache em payload de `Tomada` somente após verificar inventário,
     * hashes, tamanhos e alinhamento/formato contra o contexto do projeto.
     *
     * @param {string} chave
     * @param {ContextoTomadaProjeto} contextoProjeto
     * @returns {{ ok: true, tomada: Tomada, outputsVerificados: SaidaVerificada[] }
     *   | { ok: false, codigo: string, mensagem: string, detalhes?: Record<string, unknown> }}
     */
    function converterParaTomadaVerificada(chave, contextoProjeto) {
        const entrada = /** @type {EntradaCachePublicada | null} */ (armazenamento.ler(PREFIXO_PUBLICADO + chave));
        if (!entrada) {
            return {
                ok: false,
                codigo: CODIGOS_CACHE.ENTRADA_AUSENTE,
                mensagem: `Entrada de cache "${chave}" não encontrada.`,
            };
        }

        /** @type {ExpectativaResultado} */
        const esperado = {
            sampleRate: contextoProjeto.sampleRate,
            startFrame: contextoProjeto.startFrame,
            endFrame: contextoProjeto.endFrame,
            ...(contextoProjeto.esperado ?? {}),
        };

        const validacao = validarInventarioResultado(entrada.inventario, esperado);
        if (!validacao.ok) {
            return validacao;
        }

        entrada.lastAccessMs = agora();

        const latenciaMedida = contextoProjeto.measuredCompensationFrames
            ?? validacao.outputsVerificados[0]?.latencyFrames;

        /** @type {Tomada} */
        const tomada = {
            id: contextoProjeto.id,
            sourceId: contextoProjeto.sourceId,
            sourceHash: contextoProjeto.sourceHash,
            startFrame: contextoProjeto.startFrame,
            endFrame: contextoProjeto.endFrame,
            sampleRate: contextoProjeto.sampleRate,
            ...(contextoProjeto.contextBeforeFrames !== undefined ? { contextBeforeFrames: contextoProjeto.contextBeforeFrames } : {}),
            ...(contextoProjeto.contextAfterFrames !== undefined ? { contextAfterFrames: contextoProjeto.contextAfterFrames } : {}),
            protocolVersion: contextoProjeto.protocolVersion,
            tool: contextoProjeto.tool,
            ...(contextoProjeto.model !== undefined ? { model: contextoProjeto.model } : {}),
            ...(contextoProjeto.weightsHash !== undefined ? { weightsHash: contextoProjeto.weightsHash } : {}),
            parameters: structuredClone(contextoProjeto.parameters ?? {}),
            ...(contextoProjeto.seed !== undefined ? { seed: contextoProjeto.seed } : {}),
            ...(latenciaMedida !== undefined ? { measuredCompensationFrames: latenciaMedida } : {}),
            outputHashes: validacao.outputsVerificados.map((o) => o.hash),
            origin: contextoProjeto.origin ?? 'estimada',
            evaluation: contextoProjeto.evaluation ?? 'pendente',
        };

        return { ok: true, tomada, outputsVerificados: validacao.outputsVerificados };
    }

    /**
     * Lista todas as entradas publicadas atualmente no cache.
     * @returns {EntradaCachePublicada[]}
     */
    function listarEntradas() {
        /** @type {EntradaCachePublicada[]} */
        const lista = [];
        for (const k of armazenamento.listarChaves()) {
            if (!k.startsWith(PREFIXO_PUBLICADO)) continue;
            const entrada = /** @type {EntradaCachePublicada | null} */ (armazenamento.ler(k));
            if (entrada) lista.push(entrada);
        }
        return lista;
    }

    /**
     * Limpeza segura (LRU): remove entradas não protegidas, preservando resultados ligados a
     * chaves protegidas, tomadas aceitas e publicações declaradas.
     *
     * @param {{
     *   chavesProtegidas?: Iterable<string>,
     *   idsAceitos?: Iterable<string>,
     *   idsPublicados?: Iterable<string>,
     *   limiteBytes?: number,
     * }} [opcoesLimpeza]
     */
    function limpar(opcoesLimpeza = {}) {
        const chavesProt = new Set(opcoesLimpeza.chavesProtegidas ?? []);
        const aceitos = new Set(opcoesLimpeza.idsAceitos ?? []);
        const publicados = new Set(opcoesLimpeza.idsPublicados ?? []);
        const limiteBytes = opcoesLimpeza.limiteBytes ?? 0;

        const entradas = listarEntradas();
        /** @type {EntradaCachePublicada[]} */
        const removiveis = [];
        /** @type {string[]} */
        const conservadas = [];

        for (const entrada of entradas) {
            const tomadaId = typeof entrada.metadados?.tomadaId === 'string' ? entrada.metadados.tomadaId : null;
            const publicacaoId = typeof entrada.metadados?.publicacaoId === 'string' ? entrada.metadados.publicacaoId : null;
            const protegida = chavesProt.has(entrada.chave)
                || (tomadaId !== null && aceitos.has(tomadaId))
                || (publicacaoId !== null && publicados.has(publicacaoId))
                || entrada.outputHashes.some((h) => aceitos.has(h) || publicados.has(h));

            if (protegida) {
                conservadas.push(entrada.chave);
            } else {
                removiveis.push(entrada);
            }
        }

        // LRU: mais antigo acessado primeiro
        removiveis.sort((a, b) => a.lastAccessMs - b.lastAccessMs);

        let bytesRestantes = entradas.reduce((acc, e) => acc + e.tamanhoBytes, 0);
        let bytesLiberados = 0;
        /** @type {string[]} */
        const removidas = [];

        for (const candidata of removiveis) {
            if (limiteBytes > 0 && bytesRestantes <= limiteBytes) {
                conservadas.push(candidata.chave);
                continue;
            }
            if (armazenamento.remover(PREFIXO_PUBLICADO + candidata.chave)) {
                removidas.push(candidata.chave);
                bytesLiberados += candidata.tamanhoBytes;
                bytesRestantes -= candidata.tamanhoBytes;
            }
        }

        return { removidas, conservadas, bytesLiberados, bytesRestantes };
    }

    /**
     * Esvazia completamente o cache volátil (publicado e staging), sem tocar documentos ou publicações externas.
     */
    function esvaziarCacheVolatil() {
        const chaves = armazenamento.listarChaves();
        let removidas = 0;
        for (const k of chaves) {
            if (k.startsWith(PREFIXO_PUBLICADO) || k.startsWith(PREFIXO_STAGING)) {
                if (armazenamento.remover(k)) removidas++;
            }
        }
        return { removidas };
    }

    return {
        prepararStaging,
        descartarStaging,
        publicarStaging,
        obter,
        converterParaTomadaVerificada,
        listarEntradas,
        limpar,
        esvaziarCacheVolatil,
        tamanhoTotalBytes: () => armazenamento.tamanhoTotalBytes(),
    };
}
