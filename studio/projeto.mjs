// @ts-check
// Modelo de documento V1 do Studio (domínio puro: sem DOM, Web Audio ou armazenamento).

import {
    TAXA_AMOSTRAGEM_PADRAO,
    converterComprimentoEntreTaxas,
    ehDuracaoQuadrosValida,
    ehInteiroSeguro,
    ehTaxaAmostragemValida,
} from './tempo.mjs';
import { validarProjeto } from './validacao.mjs';

/** Versão atual do esquema do documento do Studio. */
export const VERSAO_ESQUEMA_ATUAL = 1;

/** Classificação resultante da leitura protegida de um documento. */
export const CLASSIFICACAO_DOCUMENTO = Object.freeze({
    SUPORTADA: /** @type {const} */ ('suportada'),
    FUTURA: /** @type {const} */ ('futura'),
    INVALIDA: /** @type {const} */ ('invalida'),
});

/** Códigos de erro específicos de leitura e migração protegida. */
export const CODIGOS_LEITURA = Object.freeze({
    BYTES_INVALIDOS: 'BYTES_INVALIDOS',
    JSON_INVALIDO: 'JSON_INVALIDO',
    MIGRACAO_INDISPONIVEL: 'MIGRACAO_INDISPONIVEL',
    MIGRACAO_FALHOU: 'MIGRACAO_FALHOU',
});

/** @typedef {'suportada' | 'futura' | 'invalida'} ClassificacaoDocumento */

/** Estados de disponibilidade de uma fonte declarada no documento. */
export const DISPONIBILIDADE_FONTE = Object.freeze({
    DISPONIVEL: /** @type {const} */ ('disponivel'),
    BLOB_AUSENTE: /** @type {const} */ ('blob-ausente'),
    PENDENTE: /** @type {const} */ ('pendente'),
});

/** @typedef {'disponivel' | 'blob-ausente' | 'pendente'} DisponibilidadeFonte */

/**
 * Dependências injetáveis para geração determinística de IDs e timestamps.
 * @typedef {Object} OpcoesFabrica
 * @property {(prefixo?: string) => string} [gerarId]
 * @property {() => string} [agora]
 */

/**
 * Envelope versionado opaco para extensões futuras (IN/MA), preservado sem interpretação pelo núcleo.
 * @typedef {Object} EnvelopeExtensao
 * @property {number} schemaVersion
 * @property {unknown} data
 */

/**
 * Fonte de áudio imutável referenciada pelo projeto (identificada por ID próprio + hash dos bytes).
 * Guarda separadamente os metadados originais e o comprimento convertido na taxa do projeto.
 * @typedef {Object} FonteProjeto
 * @property {string} id
 * @property {string} hash
 * @property {string} name
 * @property {string} mimeType
 * @property {number} originalSampleRate
 * @property {number} channels
 * @property {number} originalFrames
 * @property {number} projectFrames
 * @property {DisponibilidadeFonte} availability
 * @property {string | null} [converterVersion]
 */

/**
 * Grupo hierárquico de pistas/subgrupos (hierarquia obrigatoriamente acíclica).
 * @typedef {Object} GrupoProjeto
 * @property {string} id
 * @property {string} name
 * @property {number} gain
 * @property {boolean} muted
 * @property {string | null} parentGroupId
 */

/**
 * Pista musical do projeto. Solo de monitoração fica fora do documento.
 * @typedef {Object} PistaProjeto
 * @property {string} id
 * @property {string} name
 * @property {number} gain
 * @property {number} pan
 * @property {boolean} muted
 * @property {string | null} parentGroupId
 * @property {unknown[]} automation
 * @property {unknown[]} effects
 */

/**
 * Clipe posicionado em uma pista, em quadros inteiros seguros na taxa do projeto.
 * Intervalo efetivo na timeline: `[startFrame, startFrame + durationFrames)`.
 * Intervalo efetivo na variante da fonte: `[sourceOffsetFrame, sourceOffsetFrame + durationFrames)`.
 * @typedef {Object} ClipeProjeto
 * @property {string} id
 * @property {string} trackId
 * @property {string} sourceId
 * @property {number} startFrame
 * @property {number} sourceOffsetFrame
 * @property {number} durationFrames
 * @property {number} gain
 * @property {number} fadeIn
 * @property {number} fadeOut
 * @property {string} [fadeInCurve] Forma do fade-in (padrão `'linear'`; ver `FORMAS_CURVA`).
 * @property {string} [fadeOutCurve] Forma do fade-out (padrão `'linear'`).
 */

/**
 * Marcador nomeado posicionado em quadro inteiro seguro >= 0.
 * @typedef {Object} MarcadorProjeto
 * @property {string} id
 * @property {string} name
 * @property {number} frame
 */

/**
 * Documento musical V1 do Studio.
 * Seleção, zoom, playhead, solo de monitoração e histórico de desfazer ficam fora deste documento.
 * @typedef {Object} ProjetoStudioV1
 * @property {1} schemaVersion
 * @property {string} id
 * @property {number} revision
 * @property {string} name
 * @property {number} sampleRate
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {FonteProjeto[]} sources
 * @property {PistaProjeto[]} tracks
 * @property {ClipeProjeto[]} clips
 * @property {MarcadorProjeto[]} markers
 * @property {GrupoProjeto[]} groups
 * @property {Record<string, EnvelopeExtensao>} extensions
 */

let contadorFallback = 0;

/**
 * Gera um identificador padrão quando nenhuma função `gerarId` é injetada.
 * @param {string} [prefixo='id']
 * @returns {string}
 */
function gerarIdPadrao(prefixo = 'id') {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `${prefixo}-${globalThis.crypto.randomUUID()}`;
    }
    contadorFallback += 1;
    return `${prefixo}-${Date.now().toString(36)}-${contadorFallback.toString(36)}`;
}

/**
 * Retorna timestamp ISO padrão quando nenhum relógio `agora` é injetado.
 * @returns {string}
 */
function agoraPadrao() {
    return new Date().toISOString();
}

/**
 * Resolve o gerador de ID a partir das opções da fábrica.
 * @param {OpcoesFabrica} [opcoes]
 * @param {string} [prefixo]
 * @returns {string}
 */
function proximoId(opcoes, prefixo = 'id') {
    return typeof opcoes?.gerarId === 'function' ? opcoes.gerarId(prefixo) : gerarIdPadrao(prefixo);
}

/**
 * Resolve o relógio a partir das opções da fábrica.
 * @param {OpcoesFabrica} [opcoes]
 * @returns {string}
 */
function obterAgora(opcoes) {
    return typeof opcoes?.agora === 'function' ? opcoes.agora() : agoraPadrao();
}

/**
 * Cria um gerador determinístico de IDs sequenciais (útil em testes e fixtures).
 * @param {string} [sufixo='']
 * @returns {(prefixo?: string) => string}
 */
export function criarGeradorIdSequencial(sufixo = '') {
    let sequencia = 0;
    return (prefixo = 'item') => {
        sequencia += 1;
        return sufixo ? `${prefixo}-${sufixo}-${sequencia}` : `${prefixo}-${sequencia}`;
    };
}

/**
 * Clona profundamente um valor serializável do documento, preservando extensões opacas.
 * @template T
 * @param {T} valor
 * @returns {T}
 */
export function clonarDados(valor) {
    return structuredClone(valor);
}

/**
 * Cria um envelope versionado opaco para `extensions`.
 * @param {number} schemaVersion
 * @param {unknown} data
 * @returns {EnvelopeExtensao}
 */
export function criarEnvelopeExtensao(schemaVersion, data) {
    return {
        schemaVersion,
        data: clonarDados(data),
    };
}

/**
 * Cria uma fonte de áudio do projeto.
 * Se `projectFrames` não for informado, calcula a conversão a partir de `originalFrames` e `originalSampleRate`
 * usando `sampleRate` do projeto (padrão 48 kHz).
 * @param {{
 *   id?: string,
 *   hash: string,
 *   name: string,
 *   mimeType: string,
 *   originalSampleRate: number,
 *   channels: number,
 *   originalFrames: number,
 *   projectFrames?: number,
 *   sampleRate?: number,
 *   availability?: DisponibilidadeFonte,
 *   converterVersion?: string | null,
 * }} dados
 * @param {OpcoesFabrica} [opcoes]
 * @returns {FonteProjeto}
 */
export function criarFonte(dados, opcoes = {}) {
    const taxaProjeto = dados.sampleRate ?? TAXA_AMOSTRAGEM_PADRAO;
    let projectFrames = dados.projectFrames;
    if (
        projectFrames === undefined &&
        ehDuracaoQuadrosValida(dados.originalFrames) &&
        ehTaxaAmostragemValida(dados.originalSampleRate) &&
        ehTaxaAmostragemValida(taxaProjeto)
    ) {
        projectFrames = converterComprimentoEntreTaxas(
            dados.originalFrames,
            dados.originalSampleRate,
            taxaProjeto
        );
    }

    /** @type {FonteProjeto} */
    const fonte = {
        id: dados.id ?? proximoId(opcoes, 'src'),
        hash: dados.hash,
        name: dados.name,
        mimeType: dados.mimeType,
        originalSampleRate: dados.originalSampleRate,
        channels: dados.channels,
        originalFrames: dados.originalFrames,
        projectFrames: /** @type {number} */ (projectFrames),
        availability: dados.availability ?? DISPONIBILIDADE_FONTE.DISPONIVEL,
    };

    if (dados.converterVersion !== undefined) {
        fonte.converterVersion = dados.converterVersion;
    }

    return fonte;
}

/**
 * Cria um grupo hierárquico de pistas/subgrupos.
 * @param {{
 *   id?: string,
 *   name?: string,
 *   gain?: number,
 *   muted?: boolean,
 *   parentGroupId?: string | null,
 * }} [dados={}]
 * @param {OpcoesFabrica} [opcoes]
 * @returns {GrupoProjeto}
 */
export function criarGrupo(dados = {}, opcoes = {}) {
    return {
        id: dados.id ?? proximoId(opcoes, 'grp'),
        name: dados.name ?? 'Grupo',
        gain: dados.gain ?? 1,
        muted: dados.muted ?? false,
        parentGroupId: dados.parentGroupId ?? null,
    };
}

/**
 * Cria uma pista musical do projeto.
 * @param {{
 *   id?: string,
 *   name?: string,
 *   gain?: number,
 *   pan?: number,
 *   muted?: boolean,
 *   parentGroupId?: string | null,
 *   automation?: unknown[],
 *   effects?: unknown[],
 * }} [dados={}]
 * @param {OpcoesFabrica} [opcoes]
 * @returns {PistaProjeto}
 */
export function criarPista(dados = {}, opcoes = {}) {
    return {
        id: dados.id ?? proximoId(opcoes, 'trk'),
        name: dados.name ?? 'Pista',
        gain: dados.gain ?? 1,
        pan: dados.pan ?? 0,
        muted: dados.muted ?? false,
        parentGroupId: dados.parentGroupId ?? null,
        automation: dados.automation !== undefined ? clonarDados(dados.automation) : [],
        effects: dados.effects !== undefined ? clonarDados(dados.effects) : [],
    };
}

/**
 * Cria um clipe posicionado em uma pista.
 * @param {{
 *   id?: string,
 *   trackId: string,
 *   sourceId: string,
 *   startFrame: number,
 *   sourceOffsetFrame?: number,
 *   durationFrames: number,
 *   gain?: number,
 *   fadeIn?: number,
 *   fadeOut?: number,
 *   fadeInCurve?: string,
 *   fadeOutCurve?: string,
 * }} dados
 * @param {OpcoesFabrica} [opcoes]
 * @returns {ClipeProjeto}
 */
export function criarClipe(dados, opcoes = {}) {
    /** @type {ClipeProjeto} */
    const clipe = {
        id: dados.id ?? proximoId(opcoes, 'clp'),
        trackId: dados.trackId,
        sourceId: dados.sourceId,
        startFrame: dados.startFrame,
        sourceOffsetFrame: dados.sourceOffsetFrame ?? 0,
        durationFrames: dados.durationFrames,
        gain: dados.gain ?? 1,
        fadeIn: dados.fadeIn ?? 0,
        fadeOut: dados.fadeOut ?? 0,
    };
    if (dados.fadeInCurve !== undefined) clipe.fadeInCurve = dados.fadeInCurve;
    if (dados.fadeOutCurve !== undefined) clipe.fadeOutCurve = dados.fadeOutCurve;
    return clipe;
}

/**
 * Cria um marcador posicionado em quadros do projeto.
 * @param {{
 *   id?: string,
 *   name?: string,
 *   frame: number,
 * }} dados
 * @param {OpcoesFabrica} [opcoes]
 * @returns {MarcadorProjeto}
 */
export function criarMarcador(dados, opcoes = {}) {
    return {
        id: dados.id ?? proximoId(opcoes, 'mrk'),
        name: dados.name ?? '',
        frame: dados.frame,
    };
}

/**
 * Cria um documento musical V1 do Studio com ID e relógio injetáveis.
 * Não inclui estado efêmero de UI (seleção, zoom, playhead, solo, histórico).
 * @param {{
 *   id?: string,
 *   revision?: number,
 *   name?: string,
 *   sampleRate?: number,
 *   createdAt?: string,
 *   updatedAt?: string,
 *   sources?: FonteProjeto[],
 *   tracks?: PistaProjeto[],
 *   clips?: ClipeProjeto[],
 *   markers?: MarcadorProjeto[],
 *   groups?: GrupoProjeto[],
 *   extensions?: Record<string, EnvelopeExtensao>,
 * }} [dados={}]
 * @param {OpcoesFabrica} [opcoes]
 * @returns {ProjetoStudioV1}
 */
export function criarProjeto(dados = {}, opcoes = {}) {
    const instante = obterAgora(opcoes);
    const createdAt = dados.createdAt ?? instante;
    const updatedAt = dados.updatedAt ?? createdAt;

    return {
        schemaVersion: VERSAO_ESQUEMA_ATUAL,
        id: dados.id ?? proximoId(opcoes, 'prj'),
        revision: dados.revision ?? 0,
        name: dados.name ?? 'Novo projeto',
        sampleRate: dados.sampleRate ?? TAXA_AMOSTRAGEM_PADRAO,
        createdAt,
        updatedAt,
        sources: dados.sources !== undefined ? clonarDados(dados.sources) : [],
        tracks: dados.tracks !== undefined ? clonarDados(dados.tracks) : [],
        clips: dados.clips !== undefined ? clonarDados(dados.clips) : [],
        markers: dados.markers !== undefined ? clonarDados(dados.markers) : [],
        groups: dados.groups !== undefined ? clonarDados(dados.groups) : [],
        extensions: dados.extensions !== undefined ? clonarDados(dados.extensions) : {},
    };
}

/**
 * Clona profundamente um documento do Studio sem alterar o original.
 * @template T
 * @param {T} documento
 * @returns {T}
 */
export function clonarProjeto(documento) {
    return clonarDados(documento);
}

/**
 * Serializa o documento do Studio para JSON.
 * @param {unknown} documento
 * @returns {string}
 */
export function serializarProjeto(documento) {
    return JSON.stringify(documento);
}

/**
 * Desserializa JSON para objeto de documento sem alterar ou corrigir valores silenciosamente.
 * @param {string} json
 * @returns {unknown}
 */
export function desserializarProjeto(json) {
    return JSON.parse(json);
}

/**
 * Definição de um migrador puro de uma versão de esquema para outra superior.
 * @typedef {Object} MigradorEsquema
 * @property {number} de
 * @property {number} para
 * @property {(documento: Record<string, unknown>) => Record<string, unknown>} migrar
 */

/**
 * Registro imutável de migrações conhecidas entre versões de esquema.
 * @typedef {Object} RegistroMigracoes
 * @property {() => MigradorEsquema[]} listar
 * @property {(versaoOrigem: number) => MigradorEsquema | null} obter
 * @property {(versaoOrigem: number, versaoAlvo?: number) => boolean} podeMigrar
 */

/**
 * Resultado da execução pura de migração de documento.
 * @typedef {Object} ResultadoMigracao
 * @property {boolean} ok
 * @property {boolean} migrado
 * @property {number} versaoOriginal
 * @property {number} versaoFinal
 * @property {Array<{ de: number, para: number }>} passos
 * @property {Record<string, unknown> | null} documento
 * @property {import('./validacao.mjs').ProblemaValidacao[]} problemas
 */

/**
 * Resumo seguro somente-leitura para inspeção de documentos (inclusive versões futuras).
 * @typedef {Object} ResumoInspecaoDocumento
 * @property {number | null} schemaVersion
 * @property {string | null} id
 * @property {number | null} revision
 * @property {string | null} name
 * @property {number | null} sampleRate
 * @property {string | null} createdAt
 * @property {string | null} updatedAt
 * @property {number} totalSources
 * @property {number} totalTracks
 * @property {number} totalClips
 * @property {number} totalMarkers
 * @property {number} totalGroups
 * @property {string[]} extensoes
 */

/**
 * Resultado da leitura protegida de um documento do Studio.
 * Preserva sempre os bytes originais intactos e classifica a versão sem sobrescrever nada.
 * @typedef {Object} ResultadoLeituraProtegida
 * @property {ClassificacaoDocumento} classificacao
 * @property {boolean} somenteLeitura
 * @property {boolean} podeSalvar
 * @property {boolean} podePublicar
 * @property {boolean} podeExportarOriginal
 * @property {number | null} versaoOriginal
 * @property {boolean} migrado
 * @property {Array<{ de: number, para: number }>} passosMigracao
 * @property {ProjetoStudioV1 | null} documento
 * @property {Record<string, unknown> | null} documentoBruto
 * @property {ResumoInspecaoDocumento | null} resumoInspecao
 * @property {Uint8Array} bytesOriginais
 * @property {string | null} textoOriginal
 * @property {string | null} aviso
 * @property {import('./validacao.mjs').ProblemaValidacao[]} problemas
 * @property {import('./validacao.mjs').AvisoDisponibilidade[]} avisosDisponibilidade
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
 * Cria um registro puro de migrações entre versões de esquema.
 * Por padrão nasce vazio (versão 1 é a primeira; não inventar versões legadas inexistentes).
 * @param {MigradorEsquema[]} [migradores=[]]
 * @returns {RegistroMigracoes}
 */
export function criarRegistroMigracoes(migradores = []) {
    /** @type {Map<number, MigradorEsquema>} */
    const porVersaoOrigem = new Map();

    for (const item of migradores) {
        if (!item || !ehInteiroSeguro(item.de) || item.de < 1) {
            throw new RangeError(`Versão de origem inválida no migrador: ${item?.de}`);
        }
        if (!ehInteiroSeguro(item.para) || item.para <= item.de) {
            throw new RangeError(`Versão de destino inválida no migrador: ${item.de} -> ${item.para}`);
        }
        if (typeof item.migrar !== 'function') {
            throw new TypeError(`Migrador ${item.de} -> ${item.para} precisa de uma função migrar.`);
        }
        if (porVersaoOrigem.has(item.de)) {
            throw new RangeError(`Migrador duplicado para versão de origem ${item.de}.`);
        }
        porVersaoOrigem.set(item.de, { de: item.de, para: item.para, migrar: item.migrar });
    }

    return Object.freeze({
        listar() {
            return [...porVersaoOrigem.values()].map((m) => ({ ...m }));
        },
        obter(versaoOrigem) {
            return porVersaoOrigem.get(versaoOrigem) ?? null;
        },
        podeMigrar(versaoOrigem, versaoAlvo = VERSAO_ESQUEMA_ATUAL) {
            if (!ehInteiroSeguro(versaoOrigem) || !ehInteiroSeguro(versaoAlvo)) return false;
            if (versaoOrigem === versaoAlvo) return true;
            if (versaoOrigem < 1 || versaoOrigem > versaoAlvo) return false;
            let atual = versaoOrigem;
            while (atual < versaoAlvo) {
                const migrador = porVersaoOrigem.get(atual);
                if (!migrador || migrador.para > versaoAlvo) return false;
                atual = migrador.para;
            }
            return atual === versaoAlvo;
        },
    });
}

/** Registro padrão de migrações conhecidas (vazio na V1: nenhuma versão legada anterior). */
export const REGISTRO_MIGRACOES_PADRAO = criarRegistroMigracoes();

/**
 * Executa migrações puras encadeadas sobre uma cópia do documento até `versaoAlvo`.
 * Nunca muta o documento original recebido.
 * @param {unknown} documento
 * @param {{ registro?: RegistroMigracoes, versaoAlvo?: number }} [opcoes={}]
 * @returns {ResultadoMigracao}
 */
export function migrarDocumento(documento, opcoes = {}) {
    const registro = opcoes.registro ?? REGISTRO_MIGRACOES_PADRAO;
    const versaoAlvo = opcoes.versaoAlvo ?? VERSAO_ESQUEMA_ATUAL;

    if (!ehObjetoSimples(documento) || !ehInteiroSeguro(documento.schemaVersion) || documento.schemaVersion < 1) {
        return {
            ok: false,
            migrado: false,
            versaoOriginal: 0,
            versaoFinal: 0,
            passos: [],
            documento: null,
            problemas: [{
                codigo: CODIGOS_LEITURA.MIGRACAO_INDISPONIVEL,
                caminho: 'schemaVersion',
                mensagem: 'Documento sem schemaVersion inteiro seguro válido para migração.',
            }],
        };
    }

    const versaoOriginal = documento.schemaVersion;
    if (versaoOriginal === versaoAlvo) {
        return {
            ok: true,
            migrado: false,
            versaoOriginal,
            versaoFinal: versaoAlvo,
            passos: [],
            documento: clonarDados(documento),
            problemas: [],
        };
    }

    if (versaoOriginal > versaoAlvo) {
        return {
            ok: false,
            migrado: false,
            versaoOriginal,
            versaoFinal: versaoOriginal,
            passos: [],
            documento: null,
            problemas: [{
                codigo: CODIGOS_LEITURA.MIGRACAO_INDISPONIVEL,
                caminho: 'schemaVersion',
                mensagem: `Não é possível migrar versão futura ${versaoOriginal} para ${versaoAlvo}.`,
            }],
        };
    }

    /** @type {Record<string, unknown>} */
    let atual = clonarDados(documento);
    let versaoAtual = versaoOriginal;
    /** @type {Array<{ de: number, para: number }>} */
    const passos = [];

    while (versaoAtual < versaoAlvo) {
        const migrador = registro.obter(versaoAtual);
        if (!migrador || migrador.para > versaoAlvo) {
            return {
                ok: false,
                migrado: false,
                versaoOriginal,
                versaoFinal: versaoAtual,
                passos,
                documento: null,
                problemas: [{
                    codigo: CODIGOS_LEITURA.MIGRACAO_INDISPONIVEL,
                    caminho: 'schemaVersion',
                    mensagem: `Nenhuma migração registrada da versão ${versaoAtual} para ${versaoAlvo}.`,
                }],
            };
        }

        try {
            const proximo = migrador.migrar(clonarDados(atual));
            if (!ehObjetoSimples(proximo)) {
                return {
                    ok: false,
                    migrado: false,
                    versaoOriginal,
                    versaoFinal: versaoAtual,
                    passos,
                    documento: null,
                    problemas: [{
                        codigo: CODIGOS_LEITURA.MIGRACAO_FALHOU,
                        caminho: 'schemaVersion',
                        mensagem: `Migrador ${migrador.de} -> ${migrador.para} não retornou um objeto válido.`,
                    }],
                };
            }
            atual = { ...proximo, schemaVersion: migrador.para };
            passos.push({ de: migrador.de, para: migrador.para });
            versaoAtual = migrador.para;
        } catch (erro) {
            const detalhe = erro instanceof Error ? erro.message : String(erro);
            return {
                ok: false,
                migrado: false,
                versaoOriginal,
                versaoFinal: versaoAtual,
                passos,
                documento: null,
                problemas: [{
                    codigo: CODIGOS_LEITURA.MIGRACAO_FALHOU,
                    caminho: 'schemaVersion',
                    mensagem: `Falha ao migrar versão ${migrador.de} -> ${migrador.para}: ${detalhe}`,
                }],
            };
        }
    }

    return {
        ok: true,
        migrado: true,
        versaoOriginal,
        versaoFinal: versaoAtual,
        passos,
        documento: atual,
        problemas: [],
    };
}

/**
 * Extrai metadados seguros somente-leitura para inspeção de qualquer objeto de documento,
 * inclusive versões futuras desconhecidas.
 * @param {Record<string, unknown>} doc
 * @returns {ResumoInspecaoDocumento}
 */
export function extrairResumoInspecao(doc) {
    return {
        schemaVersion: ehInteiroSeguro(doc.schemaVersion) ? doc.schemaVersion : null,
        id: typeof doc.id === 'string' ? doc.id : null,
        revision: ehInteiroSeguro(doc.revision) ? doc.revision : null,
        name: typeof doc.name === 'string' ? doc.name : null,
        sampleRate: ehInteiroSeguro(doc.sampleRate) ? doc.sampleRate : null,
        createdAt: typeof doc.createdAt === 'string' ? doc.createdAt : null,
        updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : null,
        totalSources: Array.isArray(doc.sources) ? doc.sources.length : 0,
        totalTracks: Array.isArray(doc.tracks) ? doc.tracks.length : 0,
        totalClips: Array.isArray(doc.clips) ? doc.clips.length : 0,
        totalMarkers: Array.isArray(doc.markers) ? doc.markers.length : 0,
        totalGroups: Array.isArray(doc.groups) ? doc.groups.length : 0,
        extensoes: ehObjetoSimples(doc.extensions) ? Object.keys(doc.extensions) : [],
    };
}

/**
 * Normaliza a entrada (Uint8Array, ArrayBuffer, string JSON ou objeto) em cópia independente de bytes e texto,
 * garantindo que a entrada original nunca seja alterada.
 * @param {Uint8Array | ArrayBuffer | string | unknown} entrada
 * @returns {{ ok: true, bytesOriginais: Uint8Array, textoOriginal: string, objetoDireto: unknown, temObjetoDireto: boolean } | { ok: false, bytesOriginais: Uint8Array, problema: import('./validacao.mjs').ProblemaValidacao }}
 */
function normalizarEntradaProtegida(entrada) {
    if (entrada instanceof Uint8Array) {
        const bytesOriginais = new Uint8Array(entrada);
        try {
            const textoOriginal = new TextDecoder('utf-8', { fatal: true }).decode(bytesOriginais);
            return { ok: true, bytesOriginais, textoOriginal, objetoDireto: null, temObjetoDireto: false };
        } catch {
            return {
                ok: false,
                bytesOriginais,
                problema: {
                    codigo: CODIGOS_LEITURA.BYTES_INVALIDOS,
                    caminho: '$',
                    mensagem: 'Os bytes fornecidos não representam texto UTF-8 válido.',
                },
            };
        }
    }

    if (entrada instanceof ArrayBuffer) {
        return normalizarEntradaProtegida(new Uint8Array(entrada.slice(0)));
    }

    if (typeof entrada === 'string') {
        const bytesOriginais = new TextEncoder().encode(entrada);
        return { ok: true, bytesOriginais, textoOriginal: entrada, objetoDireto: null, temObjetoDireto: false };
    }

    let textoOriginal = '';
    try {
        const serializado = JSON.stringify(entrada);
        textoOriginal = typeof serializado === 'string' ? serializado : 'null';
    } catch {
        return {
            ok: false,
            bytesOriginais: new Uint8Array(0),
            problema: {
                codigo: CODIGOS_LEITURA.JSON_INVALIDO,
                caminho: '$',
                mensagem: 'Entrada não serializável em JSON.',
            },
        };
    }

    return {
        ok: true,
        bytesOriginais: new TextEncoder().encode(textoOriginal),
        textoOriginal,
        objetoDireto: clonarDados(entrada),
        temObjetoDireto: true,
    };
}

/**
 * Lê um documento do Studio em modo protegido:
 * - Nunca muta os bytes ou objeto originais;
 * - Classifica em `suportada`, `futura` (somente leitura, sem salvar/publicar, com exportação dos bytes originais)
 *   ou `invalida` (com lista de problemas localizáveis por caminho/código/mensagem);
 * - Aplica migrações puras registradas apenas em cópia, sem sobrescrever o original;
 * - Preserva integralmente extensões desconhecidas e campos de versões futuras.
 *
 * @param {Uint8Array | ArrayBuffer | string | unknown} entrada
 * @param {{ registro?: RegistroMigracoes, versaoAlvo?: number }} [opcoes={}]
 * @returns {ResultadoLeituraProtegida}
 */
export function carregarDocumentoProtegido(entrada, opcoes = {}) {
    const registro = opcoes.registro ?? REGISTRO_MIGRACOES_PADRAO;
    const versaoAlvo = opcoes.versaoAlvo ?? VERSAO_ESQUEMA_ATUAL;
    const normalizada = normalizarEntradaProtegida(entrada);

    if (!normalizada.ok) {
        return {
            classificacao: CLASSIFICACAO_DOCUMENTO.INVALIDA,
            somenteLeitura: true,
            podeSalvar: false,
            podePublicar: false,
            podeExportarOriginal: normalizada.bytesOriginais.byteLength > 0,
            versaoOriginal: null,
            migrado: false,
            passosMigracao: [],
            documento: null,
            documentoBruto: null,
            resumoInspecao: null,
            bytesOriginais: normalizada.bytesOriginais,
            textoOriginal: null,
            aviso: null,
            problemas: [normalizada.problema],
            avisosDisponibilidade: [],
        };
    }

    const { bytesOriginais, textoOriginal } = normalizada;

    /** @type {unknown} */
    let interpretado;
    if (normalizada.temObjetoDireto) {
        interpretado = normalizada.objetoDireto;
    } else {
        try {
            interpretado = JSON.parse(textoOriginal);
        } catch (erro) {
            const detalhe = erro instanceof Error ? erro.message : String(erro);
            return {
                classificacao: CLASSIFICACAO_DOCUMENTO.INVALIDA,
                somenteLeitura: true,
                podeSalvar: false,
                podePublicar: false,
                podeExportarOriginal: bytesOriginais.byteLength > 0,
                versaoOriginal: null,
                migrado: false,
                passosMigracao: [],
                documento: null,
                documentoBruto: null,
                resumoInspecao: null,
                bytesOriginais,
                textoOriginal,
                aviso: null,
                problemas: [{
                    codigo: CODIGOS_LEITURA.JSON_INVALIDO,
                    caminho: '$',
                    mensagem: `JSON malformado: ${detalhe}`,
                }],
                avisosDisponibilidade: [],
            };
        }
    }

    if (!ehObjetoSimples(interpretado)) {
        const validacao = validarProjeto(interpretado);
        return {
            classificacao: CLASSIFICACAO_DOCUMENTO.INVALIDA,
            somenteLeitura: true,
            podeSalvar: false,
            podePublicar: false,
            podeExportarOriginal: bytesOriginais.byteLength > 0,
            versaoOriginal: null,
            migrado: false,
            passosMigracao: [],
            documento: null,
            documentoBruto: null,
            resumoInspecao: null,
            bytesOriginais,
            textoOriginal,
            aviso: null,
            problemas: validacao.problemas,
            avisosDisponibilidade: validacao.avisosDisponibilidade,
        };
    }

    const documentoBruto = clonarDados(interpretado);
    const resumoInspecao = extrairResumoInspecao(documentoBruto);
    const versaoOriginal = ehInteiroSeguro(documentoBruto.schemaVersion)
        ? documentoBruto.schemaVersion
        : null;

    // Versão futura: somente leitura, preserva bytes originais para inspeção e exportação protegida.
    if (versaoOriginal !== null && versaoOriginal > versaoAlvo) {
        return {
            classificacao: CLASSIFICACAO_DOCUMENTO.FUTURA,
            somenteLeitura: true,
            podeSalvar: false,
            podePublicar: false,
            podeExportarOriginal: true,
            versaoOriginal,
            migrado: false,
            passosMigracao: [],
            documento: null,
            documentoBruto,
            resumoInspecao,
            bytesOriginais,
            textoOriginal,
            aviso: `Documento criado em versão futura do esquema (v${versaoOriginal}, suportada: v${versaoAlvo}). Aberto em modo somente leitura; salvar por cima e publicar estão bloqueados.`,
            problemas: [],
            avisosDisponibilidade: [],
        };
    }

    // Versão ausente ou inválida (< 1)
    if (versaoOriginal === null || versaoOriginal < 1) {
        const validacao = validarProjeto(documentoBruto);
        return {
            classificacao: CLASSIFICACAO_DOCUMENTO.INVALIDA,
            somenteLeitura: true,
            podeSalvar: false,
            podePublicar: false,
            podeExportarOriginal: true,
            versaoOriginal,
            migrado: false,
            passosMigracao: [],
            documento: null,
            documentoBruto,
            resumoInspecao,
            bytesOriginais,
            textoOriginal,
            aviso: null,
            problemas: validacao.problemas,
            avisosDisponibilidade: validacao.avisosDisponibilidade,
        };
    }

    // Versão anterior suportada por registro de migrações (sem mutar o original)
    /** @type {Record<string, unknown>} */
    let candidato = clonarDados(documentoBruto);
    let migrado = false;
    /** @type {Array<{ de: number, para: number }>} */
    let passosMigracao = [];

    if (versaoOriginal < versaoAlvo) {
        const resultadoMigracao = migrarDocumento(documentoBruto, { registro, versaoAlvo });
        if (!resultadoMigracao.ok || !resultadoMigracao.documento) {
            return {
                classificacao: CLASSIFICACAO_DOCUMENTO.INVALIDA,
                somenteLeitura: true,
                podeSalvar: false,
                podePublicar: false,
                podeExportarOriginal: true,
                versaoOriginal,
                migrado: false,
                passosMigracao: resultadoMigracao.passos,
                documento: null,
                documentoBruto,
                resumoInspecao,
                bytesOriginais,
                textoOriginal,
                aviso: null,
                problemas: resultadoMigracao.problemas,
                avisosDisponibilidade: [],
            };
        }
        candidato = resultadoMigracao.documento;
        migrado = resultadoMigracao.migrado;
        passosMigracao = resultadoMigracao.passos;
    }

    const validacao = validarProjeto(candidato);
    if (!validacao.valido) {
        return {
            classificacao: CLASSIFICACAO_DOCUMENTO.INVALIDA,
            somenteLeitura: true,
            podeSalvar: false,
            podePublicar: false,
            podeExportarOriginal: true,
            versaoOriginal,
            migrado,
            passosMigracao,
            documento: null,
            documentoBruto,
            resumoInspecao,
            bytesOriginais,
            textoOriginal,
            aviso: null,
            problemas: validacao.problemas,
            avisosDisponibilidade: validacao.avisosDisponibilidade,
        };
    }

    return {
        classificacao: CLASSIFICACAO_DOCUMENTO.SUPORTADA,
        somenteLeitura: false,
        podeSalvar: true,
        podePublicar: true,
        podeExportarOriginal: true,
        versaoOriginal,
        migrado,
        passosMigracao,
        documento: /** @type {ProjetoStudioV1} */ (candidato),
        documentoBruto,
        resumoInspecao: extrairResumoInspecao(candidato),
        bytesOriginais,
        textoOriginal,
        aviso: migrado
            ? `Documento migrado em memória da versão v${versaoOriginal} para v${versaoAlvo}. O arquivo original permanece intacto até salvar uma nova revisão.`
            : null,
        problemas: [],
        avisosDisponibilidade: validacao.avisosDisponibilidade,
    };
}

/**
 * Devolve uma cópia nova e intacta dos bytes originais preservados na leitura protegida.
 * Garante que alterações no retorno nunca corrompam o buffer interno.
 * @param {ResultadoLeituraProtegida} leitura
 * @returns {Uint8Array}
 */
export function exportarBytesProtegidos(leitura) {
    return new Uint8Array(leitura.bytesOriginais);
}
