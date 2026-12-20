// @ts-check
// Validação estrutural pura do documento V1 do Studio.
// Nunca corrige valores silenciosamente; distingue corrupção/erro estrutural de avisos de disponibilidade.

import { DISPONIBILIDADE_FONTE, VERSAO_ESQUEMA_ATUAL } from './projeto.mjs';
import { FORMAS_CURVA } from './curvas.mjs';
import {
    ehDuracaoQuadrosValida,
    ehInteiroSeguro,
    ehQuadroValido,
    ehTaxaAmostragemValida,
    somarQuadrosSeguros,
} from './tempo.mjs';

/** Códigos de erro estrutural retornados em `problemas`. */
export const CODIGOS_VALIDACAO = Object.freeze({
    DOCUMENTO_INVALIDO: 'DOCUMENTO_INVALIDO',
    VERSAO_ESQUEMA_INVALIDA: 'VERSAO_ESQUEMA_INVALIDA',
    VERSAO_ESQUEMA_NAO_SUPORTADA: 'VERSAO_ESQUEMA_NAO_SUPORTADA',
    ID_INVALIDO: 'ID_INVALIDO',
    ID_DUPLICADO: 'ID_DUPLICADO',
    REVISAO_INVALIDA: 'REVISAO_INVALIDA',
    NOME_INVALIDO: 'NOME_INVALIDO',
    DATA_INVALIDA: 'DATA_INVALIDA',
    TAXA_AMOSTRAGEM_INVALIDA: 'TAXA_AMOSTRAGEM_INVALIDA',
    COLECAO_INVALIDA: 'COLECAO_INVALIDA',
    ITEM_INVALIDO: 'ITEM_INVALIDO',
    HASH_INVALIDO: 'HASH_INVALIDO',
    MIME_INVALIDO: 'MIME_INVALIDO',
    CANAIS_INVALIDOS: 'CANAIS_INVALIDOS',
    QUADROS_INVALIDOS: 'QUADROS_INVALIDOS',
    QUADRO_INVALIDO: 'QUADRO_INVALIDO',
    POSICAO_NEGATIVA: 'POSICAO_NEGATIVA',
    DURACAO_INVALIDA: 'DURACAO_INVALIDA',
    OVERFLOW_QUADRO: 'OVERFLOW_QUADRO',
    CLIPE_EXCEDE_FONTE: 'CLIPE_EXCEDE_FONTE',
    GANHO_INVALIDO: 'GANHO_INVALIDO',
    PAN_INVALIDO: 'PAN_INVALIDO',
    BOOLEANO_INVALIDO: 'BOOLEANO_INVALIDO',
    FADE_INVALIDO: 'FADE_INVALIDO',
    FADE_EXCEDE_DURACAO: 'FADE_EXCEDE_DURACAO',
    CURVA_FADE_INVALIDA: 'CURVA_FADE_INVALIDA',
    REFERENCIA_INVALIDA: 'REFERENCIA_INVALIDA',
    REFERENCIA_GRUPO_INEXISTENTE: 'REFERENCIA_GRUPO_INEXISTENTE',
    REFERENCIA_PISTA_INEXISTENTE: 'REFERENCIA_PISTA_INEXISTENTE',
    REFERENCIA_FONTE_INEXISTENTE: 'REFERENCIA_FONTE_INEXISTENTE',
    GRUPO_CICLICO: 'GRUPO_CICLICO',
    DISPONIBILIDADE_INVALIDA: 'DISPONIBILIDADE_INVALIDA',
    EXTENSOES_INVALIDAS: 'EXTENSOES_INVALIDAS',
    EXTENSAO_INVALIDA: 'EXTENSAO_INVALIDA',
});

/** Códigos de aviso de disponibilidade (não representam corrupção do documento). */
export const CODIGOS_DISPONIBILIDADE = Object.freeze({
    FONTE_BLOB_AUSENTE: 'FONTE_BLOB_AUSENTE',
    FONTE_PENDENTE: 'FONTE_PENDENTE',
});

const ESTADOS_DISPONIBILIDADE_VALIDOS = new Set([
    'disponivel',
    'blob-ausente',
    'pendente',
]);

/**
 * @typedef {Object} ProblemaValidacao
 * @property {string} codigo
 * @property {string} caminho
 * @property {string} mensagem
 */

/**
 * @typedef {Object} AvisoDisponibilidade
 * @property {string} codigo
 * @property {string} caminho
 * @property {string} mensagem
 * @property {string} [sourceId]
 * @property {string} [hash]
 */

/**
 * @typedef {Object} ResultadoValidacao
 * @property {boolean} valido
 * @property {ProblemaValidacao[]} problemas
 * @property {AvisoDisponibilidade[]} avisosDisponibilidade
 */

/**
 * Verifica se o valor é um objeto simples (não nulo e não array).
 * @param {unknown} valor
 * @returns {valor is Record<string, unknown>}
 */
function ehObjetoSimples(valor) {
    return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

/**
 * Verifica se o valor é string não vazia (após trim).
 * @param {unknown} valor
 * @returns {valor is string}
 */
function ehStringNaoVazia(valor) {
    return typeof valor === 'string' && valor.trim().length > 0;
}

/**
 * Verifica se o ganho é finito e >= 0 (ganhos > 1 são permitidos e entram na análise de pico).
 * @param {unknown} valor
 * @returns {valor is number}
 */
function ehGanhoValido(valor) {
    return typeof valor === 'number' && Number.isFinite(valor) && valor >= 0;
}

/**
 * Verifica se o pan é finito e está em [-1, 1].
 * @param {unknown} valor
 * @returns {valor is number}
 */
function ehPanValido(valor) {
    return typeof valor === 'number' && Number.isFinite(valor) && valor >= -1 && valor <= 1;
}

/**
 * Valida um documento V1 do Studio sem mutá-lo nem corrigir campos silenciosamente.
 * Erros estruturais vão para `problemas` (`valido: false`).
 * Fontes declaradas com blob temporariamente ausente ou pendente vão para `avisosDisponibilidade`
 * sem invalidar a estrutura do documento (`valido: true` se não houver problemas estruturais).
 *
 * @param {unknown} documento
 * @returns {ResultadoValidacao}
 */
export function validarProjeto(documento) {
    /** @type {ProblemaValidacao[]} */
    const problemas = [];
    /** @type {AvisoDisponibilidade[]} */
    const avisosDisponibilidade = [];

    /**
     * @param {string} codigo
     * @param {string} caminho
     * @param {string} mensagem
     */
    function adicionarProblema(codigo, caminho, mensagem) {
        problemas.push({ codigo, caminho, mensagem });
    }

    if (!ehObjetoSimples(documento)) {
        adicionarProblema(
            CODIGOS_VALIDACAO.DOCUMENTO_INVALIDO,
            '$',
            'O documento do projeto deve ser um objeto JSON.'
        );
        return { valido: false, problemas, avisosDisponibilidade };
    }

    // 1. Cabeçalho do documento V1
    if (!ehInteiroSeguro(documento.schemaVersion) || documento.schemaVersion < 1) {
        adicionarProblema(
            CODIGOS_VALIDACAO.VERSAO_ESQUEMA_INVALIDA,
            'schemaVersion',
            'schemaVersion deve ser um inteiro seguro maior ou igual a 1.'
        );
    } else if (documento.schemaVersion > VERSAO_ESQUEMA_ATUAL) {
        adicionarProblema(
            CODIGOS_VALIDACAO.VERSAO_ESQUEMA_NAO_SUPORTADA,
            'schemaVersion',
            `Versão de esquema ${documento.schemaVersion} não é suportada por esta versão (suportada: ${VERSAO_ESQUEMA_ATUAL}).`
        );
    }

    if (!ehStringNaoVazia(documento.id)) {
        adicionarProblema(CODIGOS_VALIDACAO.ID_INVALIDO, 'id', 'id do projeto deve ser uma string não vazia.');
    }

    if (!ehInteiroSeguro(documento.revision) || documento.revision < 0) {
        adicionarProblema(
            CODIGOS_VALIDACAO.REVISAO_INVALIDA,
            'revision',
            'revision deve ser um inteiro seguro maior ou igual a 0.'
        );
    }

    if (typeof documento.name !== 'string') {
        adicionarProblema(CODIGOS_VALIDACAO.NOME_INVALIDO, 'name', 'name do projeto deve ser uma string.');
    }

    if (!ehTaxaAmostragemValida(documento.sampleRate)) {
        adicionarProblema(
            CODIGOS_VALIDACAO.TAXA_AMOSTRAGEM_INVALIDA,
            'sampleRate',
            'sampleRate deve ser um inteiro seguro positivo.'
        );
    }

    if (!ehStringNaoVazia(documento.createdAt)) {
        adicionarProblema(CODIGOS_VALIDACAO.DATA_INVALIDA, 'createdAt', 'createdAt deve ser uma string de data não vazia.');
    }

    if (!ehStringNaoVazia(documento.updatedAt)) {
        adicionarProblema(CODIGOS_VALIDACAO.DATA_INVALIDA, 'updatedAt', 'updatedAt deve ser uma string de data não vazia.');
    }

    const sourcesValido = Array.isArray(documento.sources);
    const tracksValido = Array.isArray(documento.tracks);
    const clipsValido = Array.isArray(documento.clips);
    const markersValido = Array.isArray(documento.markers);
    const groupsValido = Array.isArray(documento.groups);

    if (!sourcesValido) {
        adicionarProblema(CODIGOS_VALIDACAO.COLECAO_INVALIDA, 'sources', 'sources deve ser um array.');
    }
    if (!tracksValido) {
        adicionarProblema(CODIGOS_VALIDACAO.COLECAO_INVALIDA, 'tracks', 'tracks deve ser um array.');
    }
    if (!clipsValido) {
        adicionarProblema(CODIGOS_VALIDACAO.COLECAO_INVALIDA, 'clips', 'clips deve ser um array.');
    }
    if (!markersValido) {
        adicionarProblema(CODIGOS_VALIDACAO.COLECAO_INVALIDA, 'markers', 'markers deve ser um array.');
    }
    if (!groupsValido) {
        adicionarProblema(CODIGOS_VALIDACAO.COLECAO_INVALIDA, 'groups', 'groups deve ser um array.');
    }

    // 2. Fontes (sources)
    /** @type {Map<string, Record<string, unknown>>} */
    const fontesPorId = new Map();

    if (sourcesValido) {
        const sources = /** @type {unknown[]} */ (documento.sources);
        for (let i = 0; i < sources.length; i += 1) {
            const base = `sources[${i}]`;
            const fonte = sources[i];
            if (!ehObjetoSimples(fonte)) {
                adicionarProblema(CODIGOS_VALIDACAO.ITEM_INVALIDO, base, 'Fonte deve ser um objeto.');
                continue;
            }

            if (!ehStringNaoVazia(fonte.id)) {
                adicionarProblema(CODIGOS_VALIDACAO.ID_INVALIDO, `${base}.id`, 'id da fonte deve ser uma string não vazia.');
            } else if (fontesPorId.has(fonte.id)) {
                adicionarProblema(CODIGOS_VALIDACAO.ID_DUPLICADO, `${base}.id`, `id de fonte duplicado: "${fonte.id}".`);
            } else {
                fontesPorId.set(fonte.id, fonte);
            }

            if (!ehStringNaoVazia(fonte.hash)) {
                adicionarProblema(CODIGOS_VALIDACAO.HASH_INVALIDO, `${base}.hash`, 'hash da fonte deve ser uma string não vazia.');
            }

            if (typeof fonte.name !== 'string') {
                adicionarProblema(CODIGOS_VALIDACAO.NOME_INVALIDO, `${base}.name`, 'name da fonte deve ser uma string.');
            }

            if (!ehStringNaoVazia(fonte.mimeType)) {
                adicionarProblema(CODIGOS_VALIDACAO.MIME_INVALIDO, `${base}.mimeType`, 'mimeType da fonte deve ser uma string não vazia.');
            }

            if (!ehTaxaAmostragemValida(fonte.originalSampleRate)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.TAXA_AMOSTRAGEM_INVALIDA,
                    `${base}.originalSampleRate`,
                    'originalSampleRate da fonte deve ser um inteiro seguro positivo.'
                );
            }

            if (!ehInteiroSeguro(fonte.channels) || fonte.channels <= 0) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.CANAIS_INVALIDOS,
                    `${base}.channels`,
                    'channels da fonte deve ser um inteiro seguro positivo.'
                );
            }

            if (!ehDuracaoQuadrosValida(fonte.originalFrames)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.QUADROS_INVALIDOS,
                    `${base}.originalFrames`,
                    'originalFrames da fonte deve ser um inteiro seguro positivo.'
                );
            }

            if (!ehDuracaoQuadrosValida(fonte.projectFrames)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.QUADROS_INVALIDOS,
                    `${base}.projectFrames`,
                    'projectFrames da fonte deve ser um inteiro seguro positivo.'
                );
            }

            if (fonte.availability !== undefined) {
                if (typeof fonte.availability !== 'string' || !ESTADOS_DISPONIBILIDADE_VALIDOS.has(/** @type {any} */ (fonte.availability))) {
                    adicionarProblema(
                        CODIGOS_VALIDACAO.DISPONIBILIDADE_INVALIDA,
                        `${base}.availability`,
                        'availability da fonte deve ser "disponivel", "blob-ausente" ou "pendente".'
                    );
                } else if (fonte.availability === DISPONIBILIDADE_FONTE.BLOB_AUSENTE) {
                    avisosDisponibilidade.push({
                        codigo: CODIGOS_DISPONIBILIDADE.FONTE_BLOB_AUSENTE,
                        caminho: base,
                        mensagem: `Fonte "${ehStringNaoVazia(fonte.id) ? fonte.id : i}" está com blob temporariamente ausente.`,
                        sourceId: ehStringNaoVazia(fonte.id) ? fonte.id : undefined,
                        hash: ehStringNaoVazia(fonte.hash) ? fonte.hash : undefined,
                    });
                } else if (fonte.availability === DISPONIBILIDADE_FONTE.PENDENTE) {
                    avisosDisponibilidade.push({
                        codigo: CODIGOS_DISPONIBILIDADE.FONTE_PENDENTE,
                        caminho: base,
                        mensagem: `Fonte "${ehStringNaoVazia(fonte.id) ? fonte.id : i}" ainda está pendente de preparação.`,
                        sourceId: ehStringNaoVazia(fonte.id) ? fonte.id : undefined,
                        hash: ehStringNaoVazia(fonte.hash) ? fonte.hash : undefined,
                    });
                }
            }
        }
    }

    // 3. Grupos (groups) — primeiro coleta IDs e valida campos, depois valida referências e ciclos
    /** @type {Map<string, Record<string, unknown>>} */
    const gruposPorId = new Map();
    /** @type {Array<{ indice: number, grupo: Record<string, unknown> }>} */
    const gruposValidos = [];

    if (groupsValido) {
        const groups = /** @type {unknown[]} */ (documento.groups);
        for (let i = 0; i < groups.length; i += 1) {
            const base = `groups[${i}]`;
            const grupo = groups[i];
            if (!ehObjetoSimples(grupo)) {
                adicionarProblema(CODIGOS_VALIDACAO.ITEM_INVALIDO, base, 'Grupo deve ser um objeto.');
                continue;
            }

            if (!ehStringNaoVazia(grupo.id)) {
                adicionarProblema(CODIGOS_VALIDACAO.ID_INVALIDO, `${base}.id`, 'id do grupo deve ser uma string não vazia.');
            } else if (gruposPorId.has(grupo.id)) {
                adicionarProblema(CODIGOS_VALIDACAO.ID_DUPLICADO, `${base}.id`, `id de grupo duplicado: "${grupo.id}".`);
            } else {
                gruposPorId.set(grupo.id, grupo);
            }

            if (typeof grupo.name !== 'string') {
                adicionarProblema(CODIGOS_VALIDACAO.NOME_INVALIDO, `${base}.name`, 'name do grupo deve ser uma string.');
            }

            if (!ehGanhoValido(grupo.gain)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.GANHO_INVALIDO,
                    `${base}.gain`,
                    'gain do grupo deve ser um número finito maior ou igual a 0.'
                );
            }

            if (typeof grupo.muted !== 'boolean') {
                adicionarProblema(CODIGOS_VALIDACAO.BOOLEANO_INVALIDO, `${base}.muted`, 'muted do grupo deve ser booleano.');
            }

            if (grupo.parentGroupId !== null && !ehStringNaoVazia(grupo.parentGroupId)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.REFERENCIA_INVALIDA,
                    `${base}.parentGroupId`,
                    'parentGroupId do grupo deve ser null ou um id de grupo não vazio.'
                );
            }

            gruposValidos.push({ indice: i, grupo });
        }

        // Referências de parentGroupId e detecção de ciclos diretos e indiretos
        for (const { indice, grupo } of gruposValidos) {
            const base = `groups[${indice}]`;
            const parentId = grupo.parentGroupId;
            if (!ehStringNaoVazia(parentId)) continue;

            if (!gruposPorId.has(parentId)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.REFERENCIA_GRUPO_INEXISTENTE,
                    `${base}.parentGroupId`,
                    `Grupo pai inexistente: "${parentId}".`
                );
                continue;
            }

            if (!ehStringNaoVazia(grupo.id)) continue;

            const idOrigem = grupo.id;
            /** @type {Set<string>} */
            const visitados = new Set();
            /** @type {string | null} */
            let atual = parentId;

            while (atual !== null) {
                if (atual === idOrigem) {
                    adicionarProblema(
                        CODIGOS_VALIDACAO.GRUPO_CICLICO,
                        `${base}.parentGroupId`,
                        `Hierarquia cíclica detectada no grupo "${idOrigem}".`
                    );
                    break;
                }
                if (visitados.has(atual)) {
                    // Chegou a um ciclo em ancestrais que não contém idOrigem; os nós do ciclo serão reportados na própria iteração.
                    break;
                }
                visitados.add(atual);
                const proximoGrupo = gruposPorId.get(atual);
                atual = proximoGrupo && ehStringNaoVazia(proximoGrupo.parentGroupId)
                    ? proximoGrupo.parentGroupId
                    : null;
            }
        }
    }

    // 4. Pistas (tracks)
    /** @type {Map<string, Record<string, unknown>>} */
    const pistasPorId = new Map();

    if (tracksValido) {
        const tracks = /** @type {unknown[]} */ (documento.tracks);
        for (let i = 0; i < tracks.length; i += 1) {
            const base = `tracks[${i}]`;
            const pista = tracks[i];
            if (!ehObjetoSimples(pista)) {
                adicionarProblema(CODIGOS_VALIDACAO.ITEM_INVALIDO, base, 'Pista deve ser um objeto.');
                continue;
            }

            if (!ehStringNaoVazia(pista.id)) {
                adicionarProblema(CODIGOS_VALIDACAO.ID_INVALIDO, `${base}.id`, 'id da pista deve ser uma string não vazia.');
            } else if (pistasPorId.has(pista.id)) {
                adicionarProblema(CODIGOS_VALIDACAO.ID_DUPLICADO, `${base}.id`, `id de pista duplicado: "${pista.id}".`);
            } else {
                pistasPorId.set(pista.id, pista);
            }

            if (typeof pista.name !== 'string') {
                adicionarProblema(CODIGOS_VALIDACAO.NOME_INVALIDO, `${base}.name`, 'name da pista deve ser uma string.');
            }

            if (!ehGanhoValido(pista.gain)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.GANHO_INVALIDO,
                    `${base}.gain`,
                    'gain da pista deve ser um número finito maior ou igual a 0.'
                );
            }

            if (!ehPanValido(pista.pan)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.PAN_INVALIDO,
                    `${base}.pan`,
                    'pan da pista deve ser um número finito no intervalo [-1, 1].'
                );
            }

            if (typeof pista.muted !== 'boolean') {
                adicionarProblema(CODIGOS_VALIDACAO.BOOLEANO_INVALIDO, `${base}.muted`, 'muted da pista deve ser booleano.');
            }

            if (pista.parentGroupId !== null) {
                if (!ehStringNaoVazia(pista.parentGroupId)) {
                    adicionarProblema(
                        CODIGOS_VALIDACAO.REFERENCIA_INVALIDA,
                        `${base}.parentGroupId`,
                        'parentGroupId da pista deve ser null ou um id de grupo não vazio.'
                    );
                } else if (!gruposPorId.has(pista.parentGroupId)) {
                    adicionarProblema(
                        CODIGOS_VALIDACAO.REFERENCIA_GRUPO_INEXISTENTE,
                        `${base}.parentGroupId`,
                        `Grupo inexistente referenciado pela pista: "${pista.parentGroupId}".`
                    );
                }
            }

            if (!Array.isArray(pista.automation)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.COLECAO_INVALIDA,
                    `${base}.automation`,
                    'automation da pista deve ser um array.'
                );
            }

            if (!Array.isArray(pista.effects)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.COLECAO_INVALIDA,
                    `${base}.effects`,
                    'effects da pista deve ser um array.'
                );
            }
        }
    }

    // 5. Clipes (clips)
    /** @type {Set<string>} */
    const idsClipes = new Set();

    if (clipsValido) {
        const clips = /** @type {unknown[]} */ (documento.clips);
        for (let i = 0; i < clips.length; i += 1) {
            const base = `clips[${i}]`;
            const clipe = clips[i];
            if (!ehObjetoSimples(clipe)) {
                adicionarProblema(CODIGOS_VALIDACAO.ITEM_INVALIDO, base, 'Clipe deve ser um objeto.');
                continue;
            }

            if (!ehStringNaoVazia(clipe.id)) {
                adicionarProblema(CODIGOS_VALIDACAO.ID_INVALIDO, `${base}.id`, 'id do clipe deve ser uma string não vazia.');
            } else if (idsClipes.has(clipe.id)) {
                adicionarProblema(CODIGOS_VALIDACAO.ID_DUPLICADO, `${base}.id`, `id de clipe duplicado: "${clipe.id}".`);
            } else {
                idsClipes.add(clipe.id);
            }

            if (!ehStringNaoVazia(clipe.trackId)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.REFERENCIA_INVALIDA,
                    `${base}.trackId`,
                    'trackId do clipe deve ser uma string não vazia.'
                );
            } else if (!pistasPorId.has(clipe.trackId)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.REFERENCIA_PISTA_INEXISTENTE,
                    `${base}.trackId`,
                    `Pista inexistente referenciada pelo clipe: "${clipe.trackId}".`
                );
            }

            /** @type {Record<string, unknown> | undefined} */
            let fonteReferenciada;
            if (!ehStringNaoVazia(clipe.sourceId)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.REFERENCIA_INVALIDA,
                    `${base}.sourceId`,
                    'sourceId do clipe deve ser uma string não vazia.'
                );
            } else {
                fonteReferenciada = fontesPorId.get(clipe.sourceId);
                if (!fonteReferenciada) {
                    adicionarProblema(
                        CODIGOS_VALIDACAO.REFERENCIA_FONTE_INEXISTENTE,
                        `${base}.sourceId`,
                        `Fonte inexistente no manifesto referenciada pelo clipe: "${clipe.sourceId}".`
                    );
                }
            }

            const startValido = ehQuadroValido(clipe.startFrame);
            if (!ehInteiroSeguro(clipe.startFrame)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.QUADRO_INVALIDO,
                    `${base}.startFrame`,
                    'startFrame do clipe deve ser um inteiro seguro.'
                );
            } else if (clipe.startFrame < 0) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.POSICAO_NEGATIVA,
                    `${base}.startFrame`,
                    'startFrame do clipe não pode ser negativo.'
                );
            }

            const offsetValido = ehQuadroValido(clipe.sourceOffsetFrame);
            if (!ehInteiroSeguro(clipe.sourceOffsetFrame)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.QUADRO_INVALIDO,
                    `${base}.sourceOffsetFrame`,
                    'sourceOffsetFrame do clipe deve ser um inteiro seguro.'
                );
            } else if (clipe.sourceOffsetFrame < 0) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.POSICAO_NEGATIVA,
                    `${base}.sourceOffsetFrame`,
                    'sourceOffsetFrame do clipe não pode ser negativo.'
                );
            }

            const duracaoValida = ehDuracaoQuadrosValida(clipe.durationFrames);
            if (!ehInteiroSeguro(clipe.durationFrames)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.QUADRO_INVALIDO,
                    `${base}.durationFrames`,
                    'durationFrames do clipe deve ser um inteiro seguro.'
                );
            } else if (clipe.durationFrames <= 0) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.DURACAO_INVALIDA,
                    `${base}.durationFrames`,
                    'durationFrames do clipe deve ser maior que zero.'
                );
            }

            if (startValido && duracaoValida) {
                const fimTimeline = somarQuadrosSeguros(
                    /** @type {number} */ (clipe.startFrame),
                    /** @type {number} */ (clipe.durationFrames)
                );
                if (fimTimeline === null) {
                    adicionarProblema(
                        CODIGOS_VALIDACAO.OVERFLOW_QUADRO,
                        `${base}.durationFrames`,
                        'startFrame + durationFrames excede Number.MAX_SAFE_INTEGER.'
                    );
                }
            }

            if (offsetValido && duracaoValida) {
                const offset = /** @type {number} */ (clipe.sourceOffsetFrame);
                const duracao = /** @type {number} */ (clipe.durationFrames);
                const fimNaFonte = somarQuadrosSeguros(offset, duracao);

                if (fimNaFonte === null) {
                    adicionarProblema(
                        CODIGOS_VALIDACAO.OVERFLOW_QUADRO,
                        `${base}.sourceOffsetFrame`,
                        'sourceOffsetFrame + durationFrames excede Number.MAX_SAFE_INTEGER.'
                    );
                } else if (fonteReferenciada && ehDuracaoQuadrosValida(fonteReferenciada.projectFrames)) {
                    const limiteFonte = fonteReferenciada.projectFrames;
                    if (offset >= limiteFonte) {
                        adicionarProblema(
                            CODIGOS_VALIDACAO.CLIPE_EXCEDE_FONTE,
                            `${base}.sourceOffsetFrame`,
                            `sourceOffsetFrame (${offset}) excede o comprimento da fonte (${limiteFonte} quadros).`
                        );
                    } else if (fimNaFonte > limiteFonte) {
                        adicionarProblema(
                            CODIGOS_VALIDACAO.CLIPE_EXCEDE_FONTE,
                            `${base}.durationFrames`,
                            `Clipe [${offset}, ${fimNaFonte}) excede o comprimento da fonte (${limiteFonte} quadros).`
                        );
                    }
                }
            }

            if (!ehGanhoValido(clipe.gain)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.GANHO_INVALIDO,
                    `${base}.gain`,
                    'gain do clipe deve ser um número finito maior ou igual a 0.'
                );
            }

            for (const campo of /** @type {const} */ (['fadeInCurve', 'fadeOutCurve'])) {
                const forma = clipe[campo];
                if (forma !== undefined && !(typeof forma === 'string' && Object.hasOwn(FORMAS_CURVA, forma))) {
                    adicionarProblema(
                        CODIGOS_VALIDACAO.CURVA_FADE_INVALIDA,
                        `${base}.${campo}`,
                        `${campo} deve ser uma das formas: ${Object.keys(FORMAS_CURVA).join(', ')}.`
                    );
                }
            }

            const fadeInValido = ehQuadroValido(clipe.fadeIn);
            if (!fadeInValido) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.FADE_INVALIDO,
                    `${base}.fadeIn`,
                    'fadeIn do clipe deve ser um inteiro seguro maior ou igual a 0.'
                );
            }

            const fadeOutValido = ehQuadroValido(clipe.fadeOut);
            if (!fadeOutValido) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.FADE_INVALIDO,
                    `${base}.fadeOut`,
                    'fadeOut do clipe deve ser um inteiro seguro maior ou igual a 0.'
                );
            }

            if (duracaoValida) {
                const duracao = /** @type {number} */ (clipe.durationFrames);
                const fadeInExcede = fadeInValido && /** @type {number} */ (clipe.fadeIn) > duracao;
                const fadeOutExcede = fadeOutValido && /** @type {number} */ (clipe.fadeOut) > duracao;

                if (fadeInExcede) {
                    adicionarProblema(
                        CODIGOS_VALIDACAO.FADE_EXCEDE_DURACAO,
                        `${base}.fadeIn`,
                        'fadeIn não pode exceder durationFrames do clipe.'
                    );
                }
                if (fadeOutExcede) {
                    adicionarProblema(
                        CODIGOS_VALIDACAO.FADE_EXCEDE_DURACAO,
                        `${base}.fadeOut`,
                        'fadeOut não pode exceder durationFrames do clipe.'
                    );
                }
                if (fadeInValido && fadeOutValido && !fadeInExcede && !fadeOutExcede) {
                    const somaFades = somarQuadrosSeguros(
                        /** @type {number} */ (clipe.fadeIn),
                        /** @type {number} */ (clipe.fadeOut)
                    );
                    if (somaFades === null || somaFades > duracao) {
                        adicionarProblema(
                            CODIGOS_VALIDACAO.FADE_EXCEDE_DURACAO,
                            `${base}.fadeOut`,
                            'A soma fadeIn + fadeOut não pode exceder durationFrames do clipe.'
                        );
                    }
                }
            }
        }
    }

    // 6. Marcadores (markers)
    /** @type {Set<string>} */
    const idsMarcadores = new Set();

    if (markersValido) {
        const markers = /** @type {unknown[]} */ (documento.markers);
        for (let i = 0; i < markers.length; i += 1) {
            const base = `markers[${i}]`;
            const marcador = markers[i];
            if (!ehObjetoSimples(marcador)) {
                adicionarProblema(CODIGOS_VALIDACAO.ITEM_INVALIDO, base, 'Marcador deve ser um objeto.');
                continue;
            }

            if (!ehStringNaoVazia(marcador.id)) {
                adicionarProblema(CODIGOS_VALIDACAO.ID_INVALIDO, `${base}.id`, 'id do marcador deve ser uma string não vazia.');
            } else if (idsMarcadores.has(marcador.id)) {
                adicionarProblema(CODIGOS_VALIDACAO.ID_DUPLICADO, `${base}.id`, `id de marcador duplicado: "${marcador.id}".`);
            } else {
                idsMarcadores.add(marcador.id);
            }

            if (typeof marcador.name !== 'string') {
                adicionarProblema(CODIGOS_VALIDACAO.NOME_INVALIDO, `${base}.name`, 'name do marcador deve ser uma string.');
            }

            if (!ehInteiroSeguro(marcador.frame)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.QUADRO_INVALIDO,
                    `${base}.frame`,
                    'frame do marcador deve ser um inteiro seguro.'
                );
            } else if (marcador.frame < 0) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.POSICAO_NEGATIVA,
                    `${base}.frame`,
                    'frame do marcador não pode ser negativo.'
                );
            }
        }
    }

    // 7. Extensões versionadas opacas (extensions)
    if (!ehObjetoSimples(documento.extensions)) {
        adicionarProblema(
            CODIGOS_VALIDACAO.EXTENSOES_INVALIDAS,
            'extensions',
            'extensions deve ser um objeto mapeando namespaces para envelopes versionados.'
        );
    } else {
        for (const [namespace, envelope] of Object.entries(documento.extensions)) {
            const base = `extensions.${namespace}`;
            if (!ehStringNaoVazia(namespace)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.EXTENSAO_INVALIDA,
                    'extensions',
                    'Namespace de extensão deve ser uma string não vazia.'
                );
                continue;
            }
            if (!ehObjetoSimples(envelope)) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.EXTENSAO_INVALIDA,
                    base,
                    `Extensão "${namespace}" deve ser um envelope objeto com schemaVersion e data.`
                );
                continue;
            }
            if (!ehInteiroSeguro(envelope.schemaVersion) || envelope.schemaVersion < 1) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.EXTENSAO_INVALIDA,
                    `${base}.schemaVersion`,
                    `schemaVersion da extensão "${namespace}" deve ser um inteiro seguro >= 1.`
                );
            }
            if (!Object.prototype.hasOwnProperty.call(envelope, 'data')) {
                adicionarProblema(
                    CODIGOS_VALIDACAO.EXTENSAO_INVALIDA,
                    `${base}.data`,
                    `Extensão "${namespace}" deve conter a propriedade opaca data.`
                );
            }
        }
    }

    return {
        valido: problemas.length === 0,
        problemas,
        avisosDisponibilidade,
    };
}
