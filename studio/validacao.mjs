// @ts-check
// Validação estrutural pura do documento V1. Nunca corrige valores; avisos de disponibilidade não invalidam.

import { DISPONIBILIDADE_FONTE, VERSAO_ESQUEMA_ATUAL } from './projeto.mjs';
import { FORMAS_CURVA } from './curvas.mjs';
import { problemasDePontos } from './automacao.mjs';
import { problemasDoEfeito } from './efeitos-catalogo.mjs';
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
    PONTO_AUTOMACAO_INVALIDO: 'PONTO_AUTOMACAO_INVALIDO',
    PONTO_AUTOMACAO_DUPLICADO: 'PONTO_AUTOMACAO_DUPLICADO',
    EFEITO_INVALIDO: 'EFEITO_INVALIDO',
    EFEITO_DUPLICADO: 'EFEITO_DUPLICADO',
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


/** Aviso por estado de disponibilidade (chaves literais: este módulo e projeto.mjs se importam em ciclo). */
const AVISO_POR_ESTADO = {
    'blob-ausente': [CODIGOS_DISPONIBILIDADE.FONTE_BLOB_AUSENTE, 'está com blob temporariamente ausente'],
    pendente: [CODIGOS_DISPONIBILIDADE.FONTE_PENDENTE, 'ainda está pendente de preparação'],
};

/**
 * @param {unknown} valor
 * @returns {valor is Record<string, unknown>}
 */
export function ehObjetoSimples(valor) {
    return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

/**
 * @param {unknown} valor
 * @returns {valor is string}
 */
function ehStringNaoVazia(valor) {
    return typeof valor === 'string' && valor.trim().length > 0;
}

// Ganhos > 1 são válidos (entram na análise de pico).
const ehGanhoValido = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const ehPanValido = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isFinite(v) && v >= -1 && v <= 1;

/**
 * Valida um documento V1 sem mutá-lo. Erros estruturais vão para `problemas`; fontes com blob
 * ausente ou pendente vão para `avisosDisponibilidade` e não invalidam o documento.
 * @param {unknown} documento
 * @returns {ResultadoValidacao}
 */
export function validarProjeto(documento) {
    /** @type {ProblemaValidacao[]} */
    const problemas = [];
    /** @type {AvisoDisponibilidade[]} */
    const avisosDisponibilidade = [];

    /** Registra o problema quando `ok` é falso. */
    const exigir = (/** @type {unknown} */ ok, /** @type {string} */ codigo, /** @type {string} */ caminho, /** @type {string} */ mensagem) => {
        if (!ok) problemas.push({ codigo, caminho, mensagem });
    };

    if (!ehObjetoSimples(documento)) {
        exigir(false, CODIGOS_VALIDACAO.DOCUMENTO_INVALIDO, '$', 'O documento do projeto deve ser um objeto JSON.');
        return { valido: false, problemas, avisosDisponibilidade };
    }

    const raiz = documento;

    /**
     * Valida o id de um item (único em `vistos`).
     * @param {Record<string, unknown>} item
     * @param {string} base
     * @param {string} de ex.: 'da fonte'
     * @param {string} nome ex.: 'fonte'
     * @param {Map<string, Record<string, unknown>>} vistos
     */
    function registrarId(item, base, de, nome, vistos) {
        if (!ehStringNaoVazia(item.id)) {
            exigir(false, CODIGOS_VALIDACAO.ID_INVALIDO, `${base}.id`, `id ${de} deve ser uma string não vazia.`);
        } else {
            if (vistos.has(item.id)) {
                exigir(false, CODIGOS_VALIDACAO.ID_DUPLICADO, `${base}.id`, `id de ${nome} duplicado: "${item.id}".`);
            } else {
                vistos.set(item.id, item);
            }
        }
    }

    /**
     * @param {Record<string, unknown>} item
     * @param {string} base
     * @param {string} de
     */
    function nome(item, base, de) {
        exigir(typeof item.name === 'string', CODIGOS_VALIDACAO.NOME_INVALIDO, `${base}.name`, `name ${de} deve ser uma string.`);
    }

    /**
     * @param {Record<string, unknown>} item
     * @param {string} base
     * @param {string} de
     */
    function ganhoEMudo(item, base, de) {
        exigir(ehGanhoValido(item.gain), CODIGOS_VALIDACAO.GANHO_INVALIDO, `${base}.gain`, `gain ${de} deve ser um número finito maior ou igual a 0.`);
        exigir(typeof item.muted === 'boolean', CODIGOS_VALIDACAO.BOOLEANO_INVALIDO, `${base}.muted`, `muted ${de} deve ser booleano.`);
    }

    /**
     * Percorre uma coleção já confirmada como array, rejeitando itens que não são objetos.
     * @param {string} chave
     * @param {string} rotulo
     * @param {(item: Record<string, unknown>, base: string, indice: number) => void} fn
     */
    function percorrer(chave, rotulo, fn) {
        const lista = raiz[chave];
        if (!Array.isArray(lista)) return;
        lista.forEach((item, i) => {
            const base = `${chave}[${i}]`;
            if (ehObjetoSimples(item)) fn(item, base, i);
            else exigir(false, CODIGOS_VALIDACAO.ITEM_INVALIDO, base, `${rotulo} deve ser um objeto.`);
        });
    }

    /**
     * Inteiro seguro >= 0 (posição/quadro) com código distinto para o negativo.
     * @param {unknown} valor
     * @param {string} caminho
     * @param {string} desc ex.: 'startFrame do clipe'
     */
    function posicao(valor, caminho, desc) {
        exigir(ehInteiroSeguro(valor), CODIGOS_VALIDACAO.QUADRO_INVALIDO, caminho, `${desc} deve ser um inteiro seguro.`);
        if (ehInteiroSeguro(valor)) exigir(valor >= 0, CODIGOS_VALIDACAO.POSICAO_NEGATIVA, caminho, `${desc} não pode ser negativo.`);
    }

    // 1. Cabeçalho
    if (!ehInteiroSeguro(documento.schemaVersion) || documento.schemaVersion < 1) {
        exigir(false, CODIGOS_VALIDACAO.VERSAO_ESQUEMA_INVALIDA, 'schemaVersion', 'schemaVersion deve ser um inteiro seguro maior ou igual a 1.');
    } else {
        exigir(
            documento.schemaVersion <= VERSAO_ESQUEMA_ATUAL,
            CODIGOS_VALIDACAO.VERSAO_ESQUEMA_NAO_SUPORTADA,
            'schemaVersion',
            `Versão de esquema ${documento.schemaVersion} não é suportada por esta versão (suportada: ${VERSAO_ESQUEMA_ATUAL}).`
        );
    }
    exigir(ehStringNaoVazia(documento.id), CODIGOS_VALIDACAO.ID_INVALIDO, 'id', 'id do projeto deve ser uma string não vazia.');
    exigir(ehInteiroSeguro(documento.revision) && documento.revision >= 0, CODIGOS_VALIDACAO.REVISAO_INVALIDA, 'revision', 'revision deve ser um inteiro seguro maior ou igual a 0.');
    exigir(typeof documento.name === 'string', CODIGOS_VALIDACAO.NOME_INVALIDO, 'name', 'name do projeto deve ser uma string.');
    exigir(ehTaxaAmostragemValida(documento.sampleRate), CODIGOS_VALIDACAO.TAXA_AMOSTRAGEM_INVALIDA, 'sampleRate', 'sampleRate deve ser um inteiro seguro positivo.');
    for (const campo of ['createdAt', 'updatedAt']) {
        exigir(ehStringNaoVazia(documento[campo]), CODIGOS_VALIDACAO.DATA_INVALIDA, campo, `${campo} deve ser uma string de data não vazia.`);
    }
    for (const chave of ['sources', 'tracks', 'clips', 'markers', 'groups']) {
        exigir(Array.isArray(documento[chave]), CODIGOS_VALIDACAO.COLECAO_INVALIDA, chave, `${chave} deve ser um array.`);
    }

    // 2. Fontes
    /** @type {Map<string, Record<string, unknown>>} */
    const fontesPorId = new Map();
    percorrer('sources', 'Fonte', (fonte, base, i) => {
        registrarId(fonte, base, 'da fonte', 'fonte', fontesPorId);
        nome(fonte, base, 'da fonte');
        exigir(ehStringNaoVazia(fonte.hash), CODIGOS_VALIDACAO.HASH_INVALIDO, `${base}.hash`, 'hash da fonte deve ser uma string não vazia.');
        exigir(ehStringNaoVazia(fonte.mimeType), CODIGOS_VALIDACAO.MIME_INVALIDO, `${base}.mimeType`, 'mimeType da fonte deve ser uma string não vazia.');
        exigir(ehTaxaAmostragemValida(fonte.originalSampleRate), CODIGOS_VALIDACAO.TAXA_AMOSTRAGEM_INVALIDA, `${base}.originalSampleRate`, 'originalSampleRate da fonte deve ser um inteiro seguro positivo.');
        exigir(ehInteiroSeguro(fonte.channels) && fonte.channels > 0, CODIGOS_VALIDACAO.CANAIS_INVALIDOS, `${base}.channels`, 'channels da fonte deve ser um inteiro seguro positivo.');
        for (const campo of ['originalFrames', 'projectFrames']) {
            exigir(ehDuracaoQuadrosValida(fonte[campo]), CODIGOS_VALIDACAO.QUADROS_INVALIDOS, `${base}.${campo}`, `${campo} da fonte deve ser um inteiro seguro positivo.`);
        }

        const estado = fonte.availability;
        if (estado === undefined) return;
        if (!Object.values(DISPONIBILIDADE_FONTE).includes(/** @type {any} */ (estado))) {
            exigir(false, CODIGOS_VALIDACAO.DISPONIBILIDADE_INVALIDA, `${base}.availability`, 'availability da fonte deve ser "disponivel", "blob-ausente" ou "pendente".');
            return;
        }
        const aviso = AVISO_POR_ESTADO[/** @type {keyof typeof AVISO_POR_ESTADO} */ (estado)];
        if (aviso) {
            const id = ehStringNaoVazia(fonte.id) ? fonte.id : undefined;
            avisosDisponibilidade.push({
                codigo: aviso[0],
                caminho: base,
                mensagem: `Fonte "${id ?? i}" ${aviso[1]}.`,
                sourceId: id,
                hash: ehStringNaoVazia(fonte.hash) ? fonte.hash : undefined,
            });
        }
    });

    // 3. Grupos: campos primeiro, depois referências e ciclos (precisam de todos os IDs)
    /** @type {Map<string, Record<string, unknown>>} */
    const gruposPorId = new Map();
    /** @type {Array<{ base: string, grupo: Record<string, unknown> }>} */
    const gruposLidos = [];
    percorrer('groups', 'Grupo', (grupo, base) => {
        registrarId(grupo, base, 'do grupo', 'grupo', gruposPorId);
        nome(grupo, base, 'do grupo');
        ganhoEMudo(grupo, base, 'do grupo');
        exigir(grupo.parentGroupId === null || ehStringNaoVazia(grupo.parentGroupId), CODIGOS_VALIDACAO.REFERENCIA_INVALIDA, `${base}.parentGroupId`, 'parentGroupId do grupo deve ser null ou um id de grupo não vazio.');
        gruposLidos.push({ base, grupo });
    });

    for (const { base, grupo } of gruposLidos) {
        const parentId = grupo.parentGroupId;
        if (!ehStringNaoVazia(parentId)) continue;
        if (!gruposPorId.has(parentId)) {
            exigir(false, CODIGOS_VALIDACAO.REFERENCIA_GRUPO_INEXISTENTE, `${base}.parentGroupId`, `Grupo pai inexistente: "${parentId}".`);
            continue;
        }
        if (!ehStringNaoVazia(grupo.id)) continue;

        // Sobe os ancestrais; um ciclo que não passa por este grupo é reportado nos próprios membros.
        /** @type {Set<string>} */
        const visitados = new Set();
        /** @type {string | null} */
        let atual = parentId;
        while (atual !== null && !visitados.has(atual)) {
            if (atual === grupo.id) {
                exigir(false, CODIGOS_VALIDACAO.GRUPO_CICLICO, `${base}.parentGroupId`, `Hierarquia cíclica detectada no grupo "${grupo.id}".`);
                break;
            }
            visitados.add(atual);
            /** @type {unknown} */
            const pai = gruposPorId.get(atual)?.parentGroupId;
            atual = ehStringNaoVazia(pai) ? pai : null;
        }
    }

    // 4. Pistas
    /** @type {Map<string, Record<string, unknown>>} */
    const pistasPorId = new Map();
    percorrer('tracks', 'Pista', (pista, base) => {
        registrarId(pista, base, 'da pista', 'pista', pistasPorId);
        nome(pista, base, 'da pista');
        ganhoEMudo(pista, base, 'da pista');
        exigir(ehPanValido(pista.pan), CODIGOS_VALIDACAO.PAN_INVALIDO, `${base}.pan`, 'pan da pista deve ser um número finito no intervalo [-1, 1].');
        if (pista.parentGroupId !== null) {
            if (!ehStringNaoVazia(pista.parentGroupId)) {
                exigir(false, CODIGOS_VALIDACAO.REFERENCIA_INVALIDA, `${base}.parentGroupId`, 'parentGroupId da pista deve ser null ou um id de grupo não vazio.');
            } else {
                exigir(gruposPorId.has(pista.parentGroupId), CODIGOS_VALIDACAO.REFERENCIA_GRUPO_INEXISTENTE, `${base}.parentGroupId`, `Grupo inexistente referenciado pela pista: "${pista.parentGroupId}".`);
            }
        }
        for (const campo of ['automation', 'effects']) {
            exigir(Array.isArray(pista[campo]), CODIGOS_VALIDACAO.COLECAO_INVALIDA, `${base}.${campo}`, `${campo} da pista deve ser um array.`);
        }
        const idsEfeitos = new Set();
        (Array.isArray(pista.effects) ? pista.effects : []).forEach((efeito, i) => {
            for (const p of problemasDoEfeito(efeito)) {
                exigir(false, CODIGOS_VALIDACAO.EFEITO_INVALIDO, `${base}.effects[${i}]${p.campo ? `.${p.campo}` : ''}`, p.mensagem);
            }
            const id = efeito?.id;
            if (typeof id === 'string' && id !== '') {
                exigir(!idsEfeitos.has(id), CODIGOS_VALIDACAO.EFEITO_DUPLICADO, `${base}.effects[${i}].id`, `Já existe efeito com id "${id}" nesta pista.`);
                idsEfeitos.add(id);
            }
        });
        for (const p of problemasDePontos(pista.automation)) {
            exigir(false, p.duplicado ? CODIGOS_VALIDACAO.PONTO_AUTOMACAO_DUPLICADO : CODIGOS_VALIDACAO.PONTO_AUTOMACAO_INVALIDO,
                `${base}.automation[${p.indice}]${p.campo ? `.${p.campo}` : ''}`, p.mensagem);
        }
    });

    // 5. Clipes
    /** @type {Map<string, Record<string, unknown>>} */
    const clipesPorId = new Map();
    percorrer('clips', 'Clipe', (clipe, base) => {
        registrarId(clipe, base, 'do clipe', 'clipe', clipesPorId);

        if (!ehStringNaoVazia(clipe.trackId)) {
            exigir(false, CODIGOS_VALIDACAO.REFERENCIA_INVALIDA, `${base}.trackId`, 'trackId do clipe deve ser uma string não vazia.');
        } else {
            exigir(pistasPorId.has(clipe.trackId), CODIGOS_VALIDACAO.REFERENCIA_PISTA_INEXISTENTE, `${base}.trackId`, `Pista inexistente referenciada pelo clipe: "${clipe.trackId}".`);
        }

        /** @type {Record<string, unknown> | undefined} */
        let fonteReferenciada;
        if (!ehStringNaoVazia(clipe.sourceId)) {
            exigir(false, CODIGOS_VALIDACAO.REFERENCIA_INVALIDA, `${base}.sourceId`, 'sourceId do clipe deve ser uma string não vazia.');
        } else {
            fonteReferenciada = fontesPorId.get(clipe.sourceId);
            exigir(fonteReferenciada, CODIGOS_VALIDACAO.REFERENCIA_FONTE_INEXISTENTE, `${base}.sourceId`, `Fonte inexistente no manifesto referenciada pelo clipe: "${clipe.sourceId}".`);
        }

        posicao(clipe.startFrame, `${base}.startFrame`, 'startFrame do clipe');
        posicao(clipe.sourceOffsetFrame, `${base}.sourceOffsetFrame`, 'sourceOffsetFrame do clipe');
        exigir(ehInteiroSeguro(clipe.durationFrames), CODIGOS_VALIDACAO.QUADRO_INVALIDO, `${base}.durationFrames`, 'durationFrames do clipe deve ser um inteiro seguro.');
        if (ehInteiroSeguro(clipe.durationFrames)) {
            exigir(clipe.durationFrames > 0, CODIGOS_VALIDACAO.DURACAO_INVALIDA, `${base}.durationFrames`, 'durationFrames do clipe deve ser maior que zero.');
        }

        const duracao = ehDuracaoQuadrosValida(clipe.durationFrames) ? clipe.durationFrames : null;
        if (duracao !== null && ehQuadroValido(clipe.startFrame)) {
            exigir(somarQuadrosSeguros(clipe.startFrame, duracao) !== null, CODIGOS_VALIDACAO.OVERFLOW_QUADRO, `${base}.durationFrames`, 'startFrame + durationFrames excede Number.MAX_SAFE_INTEGER.');
        }
        if (duracao !== null && ehQuadroValido(clipe.sourceOffsetFrame)) {
            const offset = clipe.sourceOffsetFrame;
            const fimNaFonte = somarQuadrosSeguros(offset, duracao);
            if (fimNaFonte === null) {
                exigir(false, CODIGOS_VALIDACAO.OVERFLOW_QUADRO, `${base}.sourceOffsetFrame`, 'sourceOffsetFrame + durationFrames excede Number.MAX_SAFE_INTEGER.');
            } else if (fonteReferenciada && ehDuracaoQuadrosValida(fonteReferenciada.projectFrames)) {
                const limite = fonteReferenciada.projectFrames;
                if (offset >= limite) {
                    exigir(false, CODIGOS_VALIDACAO.CLIPE_EXCEDE_FONTE, `${base}.sourceOffsetFrame`, `sourceOffsetFrame (${offset}) excede o comprimento da fonte (${limite} quadros).`);
                } else {
                    exigir(fimNaFonte <= limite, CODIGOS_VALIDACAO.CLIPE_EXCEDE_FONTE, `${base}.durationFrames`, `Clipe [${offset}, ${fimNaFonte}) excede o comprimento da fonte (${limite} quadros).`);
                }
            }
        }

        exigir(ehGanhoValido(clipe.gain), CODIGOS_VALIDACAO.GANHO_INVALIDO, `${base}.gain`, 'gain do clipe deve ser um número finito maior ou igual a 0.');

        for (const campo of ['fadeInCurve', 'fadeOutCurve']) {
            const forma = clipe[campo];
            exigir(
                forma === undefined || (typeof forma === 'string' && Object.hasOwn(FORMAS_CURVA, forma)),
                CODIGOS_VALIDACAO.CURVA_FADE_INVALIDA,
                `${base}.${campo}`,
                `${campo} deve ser uma das formas: ${Object.keys(FORMAS_CURVA).join(', ')}.`
            );
        }

        const fades = ['fadeIn', 'fadeOut'].map((campo) => {
            const valor = clipe[campo];
            const valido = ehQuadroValido(valor);
            exigir(valido, CODIGOS_VALIDACAO.FADE_INVALIDO, `${base}.${campo}`, `${campo} do clipe deve ser um inteiro seguro maior ou igual a 0.`);
            return valido ? valor : null;
        });
        if (duracao !== null) {
            let algumExcede = false;
            ['fadeIn', 'fadeOut'].forEach((campo, i) => {
                const excede = fades[i] !== null && fades[i] > duracao;
                algumExcede ||= excede;
                exigir(!excede, CODIGOS_VALIDACAO.FADE_EXCEDE_DURACAO, `${base}.${campo}`, `${campo} não pode exceder durationFrames do clipe.`);
            });
            if (fades[0] !== null && fades[1] !== null && !algumExcede) {
                const soma = somarQuadrosSeguros(fades[0], fades[1]);
                exigir(soma !== null && soma <= duracao, CODIGOS_VALIDACAO.FADE_EXCEDE_DURACAO, `${base}.fadeOut`, 'A soma fadeIn + fadeOut não pode exceder durationFrames do clipe.');
            }
        }
    });

    // 6. Marcadores
    const marcadoresPorId = new Map();
    percorrer('markers', 'Marcador', (marcador, base) => {
        registrarId(marcador, base, 'do marcador', 'marcador', marcadoresPorId);
        nome(marcador, base, 'do marcador');
        posicao(marcador.frame, `${base}.frame`, 'frame do marcador');
    });

    // 7. Extensões versionadas opacas
    if (!ehObjetoSimples(documento.extensions)) {
        exigir(false, CODIGOS_VALIDACAO.EXTENSOES_INVALIDAS, 'extensions', 'extensions deve ser um objeto mapeando namespaces para envelopes versionados.');
    } else {
        for (const [namespace, envelope] of Object.entries(documento.extensions)) {
            const base = `extensions.${namespace}`;
            if (!ehStringNaoVazia(namespace)) {
                exigir(false, CODIGOS_VALIDACAO.EXTENSAO_INVALIDA, 'extensions', 'Namespace de extensão deve ser uma string não vazia.');
            } else if (!ehObjetoSimples(envelope)) {
                exigir(false, CODIGOS_VALIDACAO.EXTENSAO_INVALIDA, base, `Extensão "${namespace}" deve ser um envelope objeto com schemaVersion e data.`);
            } else {
                exigir(ehInteiroSeguro(envelope.schemaVersion) && envelope.schemaVersion >= 1, CODIGOS_VALIDACAO.EXTENSAO_INVALIDA, `${base}.schemaVersion`, `schemaVersion da extensão "${namespace}" deve ser um inteiro seguro >= 1.`);
                exigir(Object.hasOwn(envelope, 'data'), CODIGOS_VALIDACAO.EXTENSAO_INVALIDA, `${base}.data`, `Extensão "${namespace}" deve conter a propriedade opaca data.`);
            }
        }
    }

    return { valido: problemas.length === 0, problemas, avisosDisponibilidade };
}
