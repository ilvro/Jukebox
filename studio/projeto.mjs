// @ts-check
// Modelo de documento V1 do Studio (domínio puro).

import {
    TAXA_AMOSTRAGEM_PADRAO,
    converterComprimentoEntreTaxas,
    ehDuracaoQuadrosValida,
    ehInteiroSeguro,
    ehTaxaAmostragemValida,
} from './tempo.mjs';
import { ehObjetoSimples, validarProjeto } from './validacao.mjs';

export const VERSAO_ESQUEMA_ATUAL = 1;

export const CLASSIFICACAO_DOCUMENTO = Object.freeze({
    SUPORTADA: /** @type {const} */ ('suportada'),
    FUTURA: /** @type {const} */ ('futura'),
    INVALIDA: /** @type {const} */ ('invalida'),
});

export const CODIGOS_LEITURA = Object.freeze({
    BYTES_INVALIDOS: 'BYTES_INVALIDOS',
    JSON_INVALIDO: 'JSON_INVALIDO',
    MIGRACAO_INDISPONIVEL: 'MIGRACAO_INDISPONIVEL',
    MIGRACAO_FALHOU: 'MIGRACAO_FALHOU',
});

/** @typedef {'suportada' | 'futura' | 'invalida'} ClassificacaoDocumento */

export const DISPONIBILIDADE_FONTE = Object.freeze({
    DISPONIVEL: /** @type {const} */ ('disponivel'),
    BLOB_AUSENTE: /** @type {const} */ ('blob-ausente'),
    PENDENTE: /** @type {const} */ ('pendente'),
});

/** @typedef {'disponivel' | 'blob-ausente' | 'pendente'} DisponibilidadeFonte */

/**
 * Geração de IDs e relógio injetáveis (determinismo em testes).
 * @typedef {Object} OpcoesFabrica
 * @property {(prefixo?: string) => string} [gerarId]
 * @property {() => string} [agora]
 */

/**
 * Envelope versionado opaco para extensões futuras, preservado sem interpretação.
 * @typedef {Object} EnvelopeExtensao
 * @property {number} schemaVersion
 * @property {unknown} data
 */

/**
 * Fonte de áudio imutável (ID próprio + hash dos bytes); `projectFrames` é o comprimento na taxa do projeto.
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
 * Grupo hierárquico (acíclico) de pistas/subgrupos.
 * @typedef {Object} GrupoProjeto
 * @property {string} id
 * @property {string} name
 * @property {number} gain
 * @property {boolean} muted
 * @property {string | null} parentGroupId
 */

/**
 * Pista musical (o solo de monitoração fica fora do documento).
 * @typedef {Object} PistaProjeto
 * @property {string} id
 * @property {string} name
 * @property {number} gain
 * @property {number} pan
 * @property {boolean} muted
 * @property {string | null} parentGroupId
 * @property {import('./automacao.mjs').PontoAutomacao[]} automation
 * @property {import('./efeitos-catalogo.mjs').EfeitoDocumento[]} effects Cadeia em ordem de processamento.
 */

/**
 * Clipe em quadros do projeto: timeline `[startFrame, startFrame + durationFrames)`,
 * fonte `[sourceOffsetFrame, sourceOffsetFrame + durationFrames)`.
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
 * Marcador nomeado em quadro >= 0.
 * @typedef {Object} MarcadorProjeto
 * @property {string} id
 * @property {string} name
 * @property {number} frame
 */

/**
 * Documento musical V1 (seleção, zoom, playhead, solo e histórico ficam fora).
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
 * @param {OpcoesFabrica | undefined} opcoes
 * @param {string} [prefixo]
 * @returns {string}
 */
function proximoId(opcoes, prefixo = 'id') {
    if (typeof opcoes?.gerarId === 'function') return opcoes.gerarId(prefixo);
    if (typeof globalThis.crypto?.randomUUID === 'function') return `${prefixo}-${globalThis.crypto.randomUUID()}`;
    contadorFallback += 1;
    return `${prefixo}-${Date.now().toString(36)}-${contadorFallback.toString(36)}`;
}

/**
 * Gerador determinístico de IDs sequenciais (testes e fixtures).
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
 * Clona profundamente um documento (ou fragmento serializável), preservando extensões opacas.
 * @template T
 * @param {T} documento
 * @returns {T}
 */
export function clonarProjeto(documento) {
    return structuredClone(documento);
}

/**
 * @template T
 * @param {T | undefined} valor
 * @param {T} padrao
 * @returns {T}
 */
function copiaOu(valor, padrao) {
    return valor !== undefined ? clonarProjeto(valor) : padrao;
}

/**
 * @param {number} schemaVersion
 * @param {unknown} data
 * @returns {EnvelopeExtensao}
 */
export function criarEnvelopeExtensao(schemaVersion, data) {
    return { schemaVersion, data: clonarProjeto(data) };
}

/**
 * Cria uma fonte; sem `projectFrames`, converte `originalFrames` para `sampleRate` (padrão 48 kHz).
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
        projectFrames = converterComprimentoEntreTaxas(dados.originalFrames, dados.originalSampleRate, taxaProjeto);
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
    if (dados.converterVersion !== undefined) fonte.converterVersion = dados.converterVersion;
    return fonte;
}

/**
 * @param {{ id?: string, name?: string, gain?: number, muted?: boolean, parentGroupId?: string | null }} [dados={}]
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
 * @param {{
 *   id?: string,
 *   name?: string,
 *   gain?: number,
 *   pan?: number,
 *   muted?: boolean,
 *   parentGroupId?: string | null,
 *   automation?: import('./automacao.mjs').PontoAutomacao[],
 *   effects?: import('./efeitos-catalogo.mjs').EfeitoDocumento[],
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
        automation: copiaOu(dados.automation, []),
        effects: copiaOu(dados.effects, []),
    };
}

/**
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
 * @param {{ id?: string, name?: string, frame: number }} dados
 * @param {OpcoesFabrica} [opcoes]
 * @returns {MarcadorProjeto}
 */
export function criarMarcador(dados, opcoes = {}) {
    return { id: dados.id ?? proximoId(opcoes, 'mrk'), name: dados.name ?? '', frame: dados.frame };
}

/**
 * Cria um documento V1 (sem estado efêmero de UI).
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
    const instante = typeof opcoes.agora === 'function' ? opcoes.agora() : new Date().toISOString();
    const createdAt = dados.createdAt ?? instante;
    return {
        schemaVersion: VERSAO_ESQUEMA_ATUAL,
        id: dados.id ?? proximoId(opcoes, 'prj'),
        revision: dados.revision ?? 0,
        name: dados.name ?? 'Novo projeto',
        sampleRate: dados.sampleRate ?? TAXA_AMOSTRAGEM_PADRAO,
        createdAt,
        updatedAt: dados.updatedAt ?? createdAt,
        sources: copiaOu(dados.sources, []),
        tracks: copiaOu(dados.tracks, []),
        clips: copiaOu(dados.clips, []),
        markers: copiaOu(dados.markers, []),
        groups: copiaOu(dados.groups, []),
        extensions: copiaOu(dados.extensions, {}),
    };
}

/**
 * @typedef {Object} MigradorEsquema
 * @property {number} de
 * @property {number} para
 * @property {(documento: Record<string, unknown>) => Record<string, unknown>} migrar
 */

/**
 * @typedef {Object} RegistroMigracoes
 * @property {() => MigradorEsquema[]} listar
 * @property {(versaoOrigem: number) => MigradorEsquema | null} obter
 * @property {(versaoOrigem: number, versaoAlvo?: number) => boolean} podeMigrar
 */

/**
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
 * Resumo somente-leitura para inspecionar documentos, inclusive de versões futuras.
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
 * Resultado da leitura protegida: os bytes originais ficam sempre intactos.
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
 * Registro puro de migrações; nasce vazio (a V1 é a primeira versão).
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
        listar: () => [...porVersaoOrigem.values()].map((m) => ({ ...m })),
        obter: (versaoOrigem) => porVersaoOrigem.get(versaoOrigem) ?? null,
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
            return true;
        },
    });
}

export const REGISTRO_MIGRACOES_PADRAO = criarRegistroMigracoes();

/**
 * @param {number} versaoOriginal
 * @param {number} versaoFinal
 * @param {Array<{ de: number, para: number }>} passos
 * @param {string} codigo
 * @param {string} mensagem
 * @returns {ResultadoMigracao}
 */
function falhaMigracao(versaoOriginal, versaoFinal, passos, codigo, mensagem) {
    return {
        ok: false,
        migrado: false,
        versaoOriginal,
        versaoFinal,
        passos,
        documento: null,
        problemas: [{ codigo, caminho: 'schemaVersion', mensagem }],
    };
}

/**
 * Migra uma cópia do documento até `versaoAlvo`, encadeando migradores puros; nunca muta o original.
 * @param {unknown} documento
 * @param {{ registro?: RegistroMigracoes, versaoAlvo?: number }} [opcoes={}]
 * @returns {ResultadoMigracao}
 */
export function migrarDocumento(documento, opcoes = {}) {
    const registro = opcoes.registro ?? REGISTRO_MIGRACOES_PADRAO;
    const versaoAlvo = opcoes.versaoAlvo ?? VERSAO_ESQUEMA_ATUAL;

    if (!ehObjetoSimples(documento) || !ehInteiroSeguro(documento.schemaVersion) || documento.schemaVersion < 1) {
        return falhaMigracao(0, 0, [], CODIGOS_LEITURA.MIGRACAO_INDISPONIVEL, 'Documento sem schemaVersion inteiro seguro válido para migração.');
    }

    const versaoOriginal = documento.schemaVersion;
    if (versaoOriginal === versaoAlvo) {
        return { ok: true, migrado: false, versaoOriginal, versaoFinal: versaoAlvo, passos: [], documento: clonarProjeto(documento), problemas: [] };
    }
    if (versaoOriginal > versaoAlvo) {
        return falhaMigracao(versaoOriginal, versaoOriginal, [], CODIGOS_LEITURA.MIGRACAO_INDISPONIVEL, `Não é possível migrar versão futura ${versaoOriginal} para ${versaoAlvo}.`);
    }

    /** @type {Record<string, unknown>} */
    let atual = clonarProjeto(documento);
    let versaoAtual = versaoOriginal;
    /** @type {Array<{ de: number, para: number }>} */
    const passos = [];

    while (versaoAtual < versaoAlvo) {
        const migrador = registro.obter(versaoAtual);
        if (!migrador || migrador.para > versaoAlvo) {
            return falhaMigracao(versaoOriginal, versaoAtual, passos, CODIGOS_LEITURA.MIGRACAO_INDISPONIVEL, `Nenhuma migração registrada da versão ${versaoAtual} para ${versaoAlvo}.`);
        }
        const rotulo = `${migrador.de} -> ${migrador.para}`;
        try {
            const proximo = migrador.migrar(clonarProjeto(atual));
            if (!ehObjetoSimples(proximo)) {
                return falhaMigracao(versaoOriginal, versaoAtual, passos, CODIGOS_LEITURA.MIGRACAO_FALHOU, `Migrador ${rotulo} não retornou um objeto válido.`);
            }
            atual = { ...proximo, schemaVersion: migrador.para };
            passos.push({ de: migrador.de, para: migrador.para });
            versaoAtual = migrador.para;
        } catch (erro) {
            const detalhe = erro instanceof Error ? erro.message : String(erro);
            return falhaMigracao(versaoOriginal, versaoAtual, passos, CODIGOS_LEITURA.MIGRACAO_FALHOU, `Falha ao migrar versão ${rotulo}: ${detalhe}`);
        }
    }

    return { ok: true, migrado: true, versaoOriginal, versaoFinal: versaoAtual, passos, documento: atual, problemas: [] };
}

/**
 * Metadados seguros de qualquer objeto de documento, inclusive versões futuras desconhecidas.
 * @param {Record<string, unknown>} doc
 * @returns {ResumoInspecaoDocumento}
 */
export function extrairResumoInspecao(doc) {
    /** @param {unknown} v */
    const total = (v) => (Array.isArray(v) ? v.length : 0);
    return {
        schemaVersion: ehInteiroSeguro(doc.schemaVersion) ? doc.schemaVersion : null,
        id: typeof doc.id === 'string' ? doc.id : null,
        revision: ehInteiroSeguro(doc.revision) ? doc.revision : null,
        name: typeof doc.name === 'string' ? doc.name : null,
        sampleRate: ehInteiroSeguro(doc.sampleRate) ? doc.sampleRate : null,
        createdAt: typeof doc.createdAt === 'string' ? doc.createdAt : null,
        updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : null,
        totalSources: total(doc.sources),
        totalTracks: total(doc.tracks),
        totalClips: total(doc.clips),
        totalMarkers: total(doc.markers),
        totalGroups: total(doc.groups),
        extensoes: ehObjetoSimples(doc.extensions) ? Object.keys(doc.extensions) : [],
    };
}

/**
 * Copia a entrada (bytes, ArrayBuffer, string JSON ou objeto) em bytes e texto independentes.
 * @param {Uint8Array | ArrayBuffer | string | unknown} entrada
 * @returns {{ ok: true, bytesOriginais: Uint8Array, textoOriginal: string, objetoDireto: unknown, temObjetoDireto: boolean } | { ok: false, bytesOriginais: Uint8Array, problema: import('./validacao.mjs').ProblemaValidacao }}
 */
function normalizarEntradaProtegida(entrada) {
    if (entrada instanceof ArrayBuffer) return normalizarEntradaProtegida(new Uint8Array(entrada.slice(0)));

    if (entrada instanceof Uint8Array) {
        const bytesOriginais = new Uint8Array(entrada);
        try {
            const textoOriginal = new TextDecoder('utf-8', { fatal: true }).decode(bytesOriginais);
            return { ok: true, bytesOriginais, textoOriginal, objetoDireto: null, temObjetoDireto: false };
        } catch {
            return {
                ok: false,
                bytesOriginais,
                problema: { codigo: CODIGOS_LEITURA.BYTES_INVALIDOS, caminho: '$', mensagem: 'Os bytes fornecidos não representam texto UTF-8 válido.' },
            };
        }
    }

    if (typeof entrada === 'string') {
        return { ok: true, bytesOriginais: new TextEncoder().encode(entrada), textoOriginal: entrada, objetoDireto: null, temObjetoDireto: false };
    }

    let textoOriginal;
    try {
        textoOriginal = JSON.stringify(entrada) ?? 'null';
    } catch {
        return {
            ok: false,
            bytesOriginais: new Uint8Array(0),
            problema: { codigo: CODIGOS_LEITURA.JSON_INVALIDO, caminho: '$', mensagem: 'Entrada não serializável em JSON.' },
        };
    }
    return {
        ok: true,
        bytesOriginais: new TextEncoder().encode(textoOriginal),
        textoOriginal,
        objetoDireto: clonarProjeto(entrada),
        temObjetoDireto: true,
    };
}

/**
 * Lê um documento em modo protegido: nunca muta a entrada, classifica em `suportada`, `futura`
 * (somente leitura, exporta os bytes originais) ou `invalida` (problemas localizáveis), migra só
 * em cópia e preserva extensões e campos desconhecidos.
 * @param {Uint8Array | ArrayBuffer | string | unknown} entrada
 * @param {{ registro?: RegistroMigracoes, versaoAlvo?: number }} [opcoes={}]
 * @returns {ResultadoLeituraProtegida}
 */
export function carregarDocumentoProtegido(entrada, opcoes = {}) {
    const registro = opcoes.registro ?? REGISTRO_MIGRACOES_PADRAO;
    const versaoAlvo = opcoes.versaoAlvo ?? VERSAO_ESQUEMA_ATUAL;
    const normalizada = normalizarEntradaProtegida(entrada);
    const { bytesOriginais } = normalizada;
    const textoOriginal = normalizada.ok ? normalizada.textoOriginal : null;

    /**
     * Leitura invalida e bloqueada por padrão; `campos` sobrescreve o que cada caso preenche.
     * @param {Partial<ResultadoLeituraProtegida>} campos
     * @returns {ResultadoLeituraProtegida}
     */
    const leitura = (campos) => ({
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
        problemas: [],
        avisosDisponibilidade: [],
        ...campos,
    });

    if (!normalizada.ok) return leitura({ problemas: [normalizada.problema] });

    /** @type {unknown} */
    let interpretado;
    if (normalizada.temObjetoDireto) {
        interpretado = normalizada.objetoDireto;
    } else {
        try {
            interpretado = JSON.parse(normalizada.textoOriginal);
        } catch (erro) {
            const detalhe = erro instanceof Error ? erro.message : String(erro);
            return leitura({ problemas: [{ codigo: CODIGOS_LEITURA.JSON_INVALIDO, caminho: '$', mensagem: `JSON malformado: ${detalhe}` }] });
        }
    }

    if (!ehObjetoSimples(interpretado)) {
        const { problemas, avisosDisponibilidade } = validarProjeto(interpretado);
        return leitura({ problemas, avisosDisponibilidade });
    }

    const documentoBruto = clonarProjeto(interpretado);
    const resumoInspecao = extrairResumoInspecao(documentoBruto);
    const versaoOriginal = ehInteiroSeguro(documentoBruto.schemaVersion) ? documentoBruto.schemaVersion : null;
    const comBruto = { versaoOriginal, documentoBruto, resumoInspecao };

    if (versaoOriginal !== null && versaoOriginal > versaoAlvo) {
        return leitura({
            ...comBruto,
            classificacao: CLASSIFICACAO_DOCUMENTO.FUTURA,
            aviso: `Documento criado em versão futura do esquema (v${versaoOriginal}, suportada: v${versaoAlvo}). Aberto em modo somente leitura; salvar por cima e publicar estão bloqueados.`,
        });
    }

    if (versaoOriginal === null || versaoOriginal < 1) {
        const { problemas, avisosDisponibilidade } = validarProjeto(documentoBruto);
        return leitura({ ...comBruto, problemas, avisosDisponibilidade });
    }

    let candidato = clonarProjeto(documentoBruto);
    let migrado = false;
    /** @type {Array<{ de: number, para: number }>} */
    let passosMigracao = [];

    if (versaoOriginal < versaoAlvo) {
        const resultadoMigracao = migrarDocumento(documentoBruto, { registro, versaoAlvo });
        if (!resultadoMigracao.ok || !resultadoMigracao.documento) {
            return leitura({ ...comBruto, passosMigracao: resultadoMigracao.passos, problemas: resultadoMigracao.problemas });
        }
        candidato = resultadoMigracao.documento;
        migrado = resultadoMigracao.migrado;
        passosMigracao = resultadoMigracao.passos;
    }

    const validacao = validarProjeto(candidato);
    if (!validacao.valido) {
        return leitura({ ...comBruto, migrado, passosMigracao, problemas: validacao.problemas, avisosDisponibilidade: validacao.avisosDisponibilidade });
    }

    return leitura({
        ...comBruto,
        classificacao: CLASSIFICACAO_DOCUMENTO.SUPORTADA,
        somenteLeitura: false,
        podeSalvar: true,
        podePublicar: true,
        migrado,
        passosMigracao,
        documento: /** @type {ProjetoStudioV1} */ (candidato),
        resumoInspecao: extrairResumoInspecao(candidato),
        aviso: migrado
            ? `Documento migrado em memória da versão v${versaoOriginal} para v${versaoAlvo}. O arquivo original permanece intacto até salvar uma nova revisão.`
            : null,
        avisosDisponibilidade: validacao.avisosDisponibilidade,
    });
}

/**
 * Cópia nova dos bytes originais preservados na leitura protegida.
 * @param {ResultadoLeituraProtegida} leitura
 * @returns {Uint8Array}
 */
export function exportarBytesProtegidos(leitura) {
    return new Uint8Array(leitura.bytesOriginais);
}
