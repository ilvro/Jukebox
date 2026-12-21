// @ts-check
// Extensão `extensions.instrumentos` do documento do Studio: tipos, validação e leitura protegida (domínio puro).
// Sem áudio, I/O nem armazenamento. Quadros inteiros seguros; intervalos `[startFrame, endFrame)`.

import { carregarDocumentoProtegido, criarEnvelopeExtensao, clonarProjeto } from '../projeto.mjs';
import { ehObjetoSimples as ehObjetoEstrito } from '../validacao.mjs';
import { ehDuracaoQuadrosValida, ehInteiroSeguro, ehQuadroValido, ehTaxaAmostragemValida, somarQuadrosSeguros } from '../tempo.mjs';
import { uniaoDosMembros } from './alinhamento.mjs';
import { construirGrafoDerivados, detectarCiclo, prefixoNo } from './derivados.mjs';

export const NAMESPACE_INSTRUMENTOS = 'instrumentos';
export const VERSAO_ESQUEMA_INSTRUMENTOS = 1;
const ehObjetoSimples = /** @type {(v: unknown) => v is Record<string, any>} */ (ehObjetoEstrito);
const BASE = `extensions.${NAMESPACE_INSTRUMENTOS}.data`;

export const COMPOSICOES_GRUPO = Object.freeze(['mistura', 'stems', 'mistura-e-stems']);
export const ORIGENS_TOMADA = Object.freeze(['manual', 'estimada']);
export const AVALIACOES_TOMADA = Object.freeze(['aceita', 'rejeitada', 'pendente']);
export const ORIGENS_NOTA = Object.freeze(['manual', 'inferida']);
export const ORIGENS_PARTITURA = Object.freeze(['manual', 'inferida']);
export const TIPOS_CONTROLE = Object.freeze(['pitch-bend', 'controle', 'pressao-canal', 'programa']);

/** Chaves que nunca entram no JSON musical: job, progresso, seleção e blobs. */
export const CHAVES_PROIBIDAS = Object.freeze(['blob', 'blobUrl', 'objectUrl', 'jobId', 'job', 'progress', 'progresso', 'selection', 'selecao']);

export const CODIGOS_INSTRUMENTOS = Object.freeze({
    DOCUMENTO_INVALIDO: 'DOCUMENTO_INVALIDO',
    EXTENSAO_INVALIDA: 'EXTENSAO_INVALIDA',
    DADOS_INVALIDOS: 'DADOS_INVALIDOS',
    COLECAO_INVALIDA: 'COLECAO_INVALIDA',
    ITEM_INVALIDO: 'ITEM_INVALIDO',
    ID_INVALIDO: 'ID_INVALIDO',
    ID_DUPLICADO: 'ID_DUPLICADO',
    CAMPO_INVALIDO: 'CAMPO_INVALIDO',
    REVISAO_INVALIDA: 'REVISAO_INVALIDA',
    HASH_INVALIDO: 'HASH_INVALIDO',
    TAXA_AMOSTRAGEM_INVALIDA: 'TAXA_AMOSTRAGEM_INVALIDA',
    TAXA_DIVERGENTE: 'TAXA_DIVERGENTE',
    QUADRO_INVALIDO: 'QUADRO_INVALIDO',
    DURACAO_INVALIDA: 'DURACAO_INVALIDA',
    INTERVALO_INVALIDO: 'INTERVALO_INVALIDO',
    OVERFLOW_QUADRO: 'OVERFLOW_QUADRO',
    ALTURA_INVALIDA: 'ALTURA_INVALIDA',
    VELOCIDADE_INVALIDA: 'VELOCIDADE_INVALIDA',
    CANAL_INVALIDO: 'CANAL_INVALIDO',
    ORIGEM_INVALIDA: 'ORIGEM_INVALIDA',
    AVALIACAO_INVALIDA: 'AVALIACAO_INVALIDA',
    CONFIANCA_INVALIDA: 'CONFIANCA_INVALIDA',
    CONTROLE_INVALIDO: 'CONTROLE_INVALIDO',
    MIDI_ORIGEM_INVALIDA: 'MIDI_ORIGEM_INVALIDA',
    CHAVE_PROIBIDA: 'CHAVE_PROIBIDA',
    REFERENCIA_FONTE_INEXISTENTE: 'REFERENCIA_FONTE_INEXISTENTE',
    REFERENCIA_TOMADA_INEXISTENTE: 'REFERENCIA_TOMADA_INEXISTENTE',
    REFERENCIA_PARTITURA_INEXISTENTE: 'REFERENCIA_PARTITURA_INEXISTENTE',
    REFERENCIA_RECEITA_INEXISTENTE: 'REFERENCIA_RECEITA_INEXISTENTE',
    REVISAO_INEXISTENTE: 'REVISAO_INEXISTENTE',
    HASH_DIVERGENTE: 'HASH_DIVERGENTE',
    CICLO_DERIVADOS: 'CICLO_DERIVADOS',
    GRUPO_NAO_COBRE_MEMBROS: 'GRUPO_NAO_COBRE_MEMBROS',
    REFERENCIA_GRUPO_INEXISTENTE: 'REFERENCIA_GRUPO_INEXISTENTE',
    ACEITACAO_INVALIDA: 'ACEITACAO_INVALIDA',
});

/**
 * @typedef {Object} ProblemaInstrumentos
 * @property {string} codigo
 * @property {string} caminho
 * @property {string} mensagem
 */

/**
 * Membro de um grupo sincronizado: fonte do projeto, papel musical e deslocamento inteiro com sinal em quadros.
 * @typedef {Object} MembroGrupo
 * @property {string} sourceId
 * @property {string} role Papel musical (ex. `piano`, `baixo`, `percussao`).
 * @property {number} offsetFrames Inteiro seguro com sinal, em quadros do projeto.
 * @property {number} [lengthFrames] Comprimento do membro em quadros do projeto, quando conhecido.
 * @property {number} [trimStartFrames] Quadros da mídia (taxa do projeto) ignorados no início; o membro mostra `[trim, trim + lengthFrames)`.
 * @property {number} [originalSampleRate] Taxa original da mídia (quando difere da do projeto).
 * @property {number} [originalFrames] Comprimento absoluto na taxa original (base das conversões, sem deriva).
 * @property {string} [variantKey] Chave da variante PCM na taxa do projeto (ST03); o alinhamento não reamostra.
 */

/**
 * Grupo sincronizado (IN03 usa; IN02 só define e valida).
 * @typedef {Object} Grupo
 * @property {string} id
 * @property {string} [name]
 * @property {'mistura' | 'stems' | 'mistura-e-stems'} composition
 * @property {MembroGrupo[]} members
 * @property {string} originSourceId Origem comum; deve ser um dos membros.
 * @property {number} sampleRate Taxa do projeto.
 * @property {number} lengthFrames Comprimento em quadros, incluindo padding de silêncio; cobre a união dos membros.
 * @property {number} [paddingStartFrames] Silêncio inicial explícito (início mais cedo dos membros).
 * @property {number} [paddingEndFrames] Silêncio final explícito.
 * @property {string} [studioGroupId] Grupo do Studio (`groups` do projeto) cujas pistas carregam os membros.
 * @property {AceitacaoGrupo} [acceptance] Presente só quando a sincronia foi medida e aceita; qualquer deslocamento a remove.
 */

/**
 * Aceitação explícita de um grupo como sincronizado (nunca implícita nem por nome/duração).
 * @typedef {Object} AceitacaoGrupo
 * @property {number} toleranceFrames Tolerância usada (quadros).
 * @property {Record<string, number>} driftFrames Deriva medida (fim - início) por sourceId, exceto a origem.
 */

/**
 * Tomada de análise: nunca é sobrescrita; reanalisar cria outra.
 * @typedef {Object} Tomada
 * @property {string} id
 * @property {string} sourceId Fonte do projeto analisada.
 * @property {string} sourceHash Hash da origem (deve coincidir com o da fonte).
 * @property {number} startFrame
 * @property {number} endFrame Exclusivo.
 * @property {number} sampleRate Taxa em que o intervalo é declarado.
 * @property {number} [contextBeforeFrames] Contexto extra antes do intervalo.
 * @property {number} [contextAfterFrames] Contexto extra depois do intervalo.
 * @property {string} protocolVersion
 * @property {string} tool
 * @property {string} [model]
 * @property {string} [weightsHash]
 * @property {Record<string, unknown>} parameters
 * @property {number} [seed]
 * @property {number} [measuredCompensationFrames] Atraso medido, inteiro com sinal.
 * @property {string[]} outputHashes
 * @property {'manual' | 'estimada'} origin
 * @property {'aceita' | 'rejeitada' | 'pendente'} evaluation Independente da origem.
 */

/**
 * @typedef {Object} Nota
 * @property {string} id
 * @property {number} startFrame
 * @property {number} durationFrames
 * @property {number} pitch 0-127
 * @property {number} velocity 1-127
 * @property {number} channel 0-15
 * @property {'manual' | 'inferida'} origin
 * @property {number} [confidence] Só quando fornecida pelo modelo (0-1); ausência não é certeza.
 */

/**
 * Controle temporal tipado. `pitch-bend`: valor -8192..8191; `controle`: `controller` 0-127 e valor 0-127;
 * `pressao-canal` e `programa`: valor 0-127.
 * @typedef {Object} ControleTemporal
 * @property {string} id
 * @property {'pitch-bend' | 'controle' | 'pressao-canal' | 'programa'} type
 * @property {number} frame
 * @property {number} channel
 * @property {number} value
 * @property {number} [controller]
 */

/**
 * MIDI original conservado de forma opaca: bytes em base64, divisão e mapa de tempo sem interpretação.
 * @typedef {Object} MidiOrigem
 * @property {string} bytesBase64
 * @property {unknown} [division]
 * @property {unknown} [tempoMap]
 * @property {number} [anchorFrames] Quadro do projeto onde cai o tick 0 do arquivo (IN09b).
 * @property {number[]} [importedPistas] Pistas importadas (omitido = todas).
 * @property {number[]} [importedCanais] Canais importados (omitido = todos).
 */

/**
 * @typedef {Object} Partitura
 * @property {string} id
 * @property {number} revision Cresce só quando o conteúdo musical muda.
 * @property {string} [sourceTakeId]
 * @property {number} sampleRate
 * @property {Nota[]} notes
 * @property {ControleTemporal[]} controls
 * @property {MidiOrigem} [midiOrigin]
 * @property {'manual' | 'inferida'} [origin] Inferida bruta é imutável; revisão manual é outra partitura.
 * @property {string} [derivedFromScoreId] Partitura de que esta revisão manual partiu.
 */

/**
 * @typedef {Object} InstrumentoReceita
 * @property {string} bankHash Banco/instrumento identificado por hash.
 * @property {string} [name]
 * @property {string} [preset]
 */

/**
 * Receita de síntese; atualizar cria nova receita (`supersedes`) e preserva as saídas da antiga.
 * @typedef {Object} Receita
 * @property {string} id
 * @property {string} scoreId
 * @property {number} scoreRevision Revisão das notas usada.
 * @property {InstrumentoReceita} instrument
 * @property {Record<string, unknown>} parameters
 * @property {number} sampleRate
 * @property {number} latencyFrames
 * @property {number} tailFrames
 * @property {string[]} outputHashes Hashes de áudio renderizado/publicado por esta receita.
 * @property {string} [supersedes] Receita anterior que esta substitui.
 */

/**
 * @typedef {Object} DadosInstrumentos
 * @property {Grupo[]} groups
 * @property {Tomada[]} takes
 * @property {Partitura[]} scores
 * @property {Receita[]} recipes
 */

/**
 * @typedef {Object} EnvelopeInstrumentos
 * @property {number} schemaVersion
 * @property {DadosInstrumentos} data
 */

/**
 * Contexto do projeto para validar referências (omitido: referências ao projeto não são checadas).
 * @typedef {Object} ContextoValidacao
 * @property {Array<{ id: string, hash: string }>} [fontes]
 * @property {number} [sampleRate]
 * @property {string[]} [gruposStudio] Ids de `groups` do projeto (confere `studioGroupId`).
 */

/**
 * Resultado da leitura: `ausente` não é erro; `invalida` traz problemas; `futura` é opaca e somente leitura.
 * @typedef {{ estado: 'ausente' }
 *   | { estado: 'suportada', envelope: EnvelopeInstrumentos, dados: DadosInstrumentos }
 *   | { estado: 'futura', somenteLeitura: true, envelope: { schemaVersion: number, data: unknown } }
 *   | { estado: 'invalida', problemas: ProblemaInstrumentos[] }} ResultadoLeituraExtensao
 */

// ---------------------------------------------------------------------------
// Criação
// ---------------------------------------------------------------------------

/** @returns {DadosInstrumentos} */
export function criarDadosVazios() {
    return { groups: [], takes: [], scores: [], recipes: [] };
}

/**
 * Envelope `{ schemaVersion: 1, data }` via `criarEnvelopeExtensao` (copia os dados).
 * @param {DadosInstrumentos} [dados]
 * @returns {EnvelopeInstrumentos}
 */
export function criarEnvelopeInstrumentos(dados = criarDadosVazios()) {
    return /** @type {EnvelopeInstrumentos} */ (criarEnvelopeExtensao(VERSAO_ESQUEMA_INSTRUMENTOS, dados));
}

// ---------------------------------------------------------------------------
// Validação
// ---------------------------------------------------------------------------

const ehTexto = /** @type {(v: unknown) => v is string} */ ((v) => typeof v === 'string' && v.trim().length > 0);
const ehInteiroEm = (/** @type {unknown} */ v, /** @type {number} */ min, /** @type {number} */ max) => ehInteiroSeguro(v) && v >= min && v <= max;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Valida os dados da extensão. Nunca muta nem corrige. Campos desconhecidos são aceitos (preservados);
 * chaves de job/progresso/seleção/blob são rejeitadas.
 * @param {unknown} dados
 * @param {ContextoValidacao} [contexto]
 * @param {string} [base] Prefixo dos caminhos dos problemas.
 * @returns {ProblemaInstrumentos[]}
 */
export function validarDadosInstrumentos(dados, contexto = {}, base = BASE) {
    /** @type {ProblemaInstrumentos[]} */
    const problemas = [];
    const exigir = (/** @type {unknown} */ ok, /** @type {string} */ codigo, /** @type {string} */ caminho, /** @type {string} */ mensagem) => {
        if (!ok) problemas.push({ codigo, caminho, mensagem });
    };

    if (!ehObjetoSimples(dados)) {
        exigir(false, CODIGOS_INSTRUMENTOS.DADOS_INVALIDOS, base, 'data da extensão de instrumentos deve ser um objeto.');
        return problemas;
    }

    const raiz = dados;
    varrerChavesProibidas(raiz, base, problemas);

    const fontes = contexto.fontes ? new Map(contexto.fontes.map((f) => [f.id, f])) : null;
    const taxaProjeto = contexto.sampleRate;

    /**
     * @template T
     * @param {string} chave
     * @param {string} rotulo
     * @param {(item: Record<string, any>, caminho: string) => void} fn
     * @returns {Map<string, Record<string, any>>}
     */
    function colecao(chave, rotulo, fn) {
        /** @type {Map<string, Record<string, any>>} */
        const vistos = new Map();
        const lista = raiz[chave];
        if (!Array.isArray(lista)) {
            exigir(false, CODIGOS_INSTRUMENTOS.COLECAO_INVALIDA, `${base}.${chave}`, `${chave} deve ser uma lista.`);
            return vistos;
        }
        lista.forEach((item, i) => {
            const caminho = `${base}.${chave}[${i}]`;
            if (!ehObjetoSimples(item)) {
                exigir(false, CODIGOS_INSTRUMENTOS.ITEM_INVALIDO, caminho, `${rotulo} deve ser um objeto.`);
                return;
            }
            if (!ehTexto(item.id)) exigir(false, CODIGOS_INSTRUMENTOS.ID_INVALIDO, `${caminho}.id`, `id de ${rotulo} deve ser uma string não vazia.`);
            else if (vistos.has(item.id)) exigir(false, CODIGOS_INSTRUMENTOS.ID_DUPLICADO, `${caminho}.id`, `id de ${rotulo} duplicado: "${item.id}".`);
            else vistos.set(item.id, item);
            fn(item, caminho);
        });
        return vistos;
    }

    const taxa = (/** @type {Record<string, any>} */ o, /** @type {string} */ caminho, /** @type {string} */ de, comparar = false) => {
        exigir(ehTaxaAmostragemValida(o.sampleRate), CODIGOS_INSTRUMENTOS.TAXA_AMOSTRAGEM_INVALIDA, `${caminho}.sampleRate`, `sampleRate ${de} deve ser um inteiro seguro positivo.`);
        if (comparar && ehTaxaAmostragemValida(o.sampleRate) && taxaProjeto !== undefined) {
            exigir(o.sampleRate === taxaProjeto, CODIGOS_INSTRUMENTOS.TAXA_DIVERGENTE, `${caminho}.sampleRate`, `sampleRate ${de} (${o.sampleRate}) deve ser a taxa do projeto (${taxaProjeto}).`);
        }
    };
    const quadro = (/** @type {unknown} */ v, /** @type {string} */ caminho, /** @type {string} */ desc) =>
        exigir(ehQuadroValido(v), CODIGOS_INSTRUMENTOS.QUADRO_INVALIDO, caminho, `${desc} deve ser um inteiro seguro maior ou igual a 0.`);
    const quadroComSinal = (/** @type {unknown} */ v, /** @type {string} */ caminho, /** @type {string} */ desc) =>
        exigir(ehInteiroSeguro(v), CODIGOS_INSTRUMENTOS.QUADRO_INVALIDO, caminho, `${desc} deve ser um inteiro seguro (com sinal).`);
    const hash = (/** @type {unknown} */ v, /** @type {string} */ caminho, /** @type {string} */ desc) =>
        exigir(ehTexto(v), CODIGOS_INSTRUMENTOS.HASH_INVALIDO, caminho, `${desc} deve ser uma string não vazia.`);
    const texto = (/** @type {unknown} */ v, /** @type {string} */ caminho, /** @type {string} */ desc) =>
        exigir(ehTexto(v), CODIGOS_INSTRUMENTOS.CAMPO_INVALIDO, caminho, `${desc} deve ser uma string não vazia.`);
    const textoOpcional = (/** @type {Record<string, any>} */ o, /** @type {string} */ k, /** @type {string} */ caminho) => {
        if (o[k] !== undefined) texto(o[k], `${caminho}.${k}`, k);
    };
    const objeto = (/** @type {unknown} */ v, /** @type {string} */ caminho, /** @type {string} */ desc) =>
        exigir(ehObjetoSimples(v), CODIGOS_INSTRUMENTOS.CAMPO_INVALIDO, caminho, `${desc} deve ser um objeto.`);
    const listaHashes = (/** @type {unknown} */ v, /** @type {string} */ caminho) => {
        if (!Array.isArray(v)) return exigir(false, CODIGOS_INSTRUMENTOS.HASH_INVALIDO, caminho, 'outputHashes deve ser uma lista de hashes.');
        v.forEach((h, i) => hash(h, `${caminho}[${i}]`, 'hash de saída'));
    };

    // Tomadas, partituras e receitas primeiro: grupos e referências cruzadas dependem dos mapas de ids.
    const tomadas = colecao('takes', 'tomada', (t, c) => {
        texto(t.sourceId, `${c}.sourceId`, 'sourceId');
        hash(t.sourceHash, `${c}.sourceHash`, 'sourceHash');
        quadro(t.startFrame, `${c}.startFrame`, 'startFrame');
        quadro(t.endFrame, `${c}.endFrame`, 'endFrame');
        if (ehQuadroValido(t.startFrame) && ehQuadroValido(t.endFrame)) {
            exigir(t.startFrame < t.endFrame, CODIGOS_INSTRUMENTOS.INTERVALO_INVALIDO, `${c}.endFrame`, 'O intervalo [startFrame, endFrame) deve ter startFrame < endFrame.');
        }
        taxa(t, c, 'da tomada');
        for (const k of ['contextBeforeFrames', 'contextAfterFrames']) if (t[k] !== undefined) quadro(t[k], `${c}.${k}`, k);
        texto(t.protocolVersion, `${c}.protocolVersion`, 'protocolVersion');
        texto(t.tool, `${c}.tool`, 'tool');
        textoOpcional(t, 'model', c);
        if (t.weightsHash !== undefined) hash(t.weightsHash, `${c}.weightsHash`, 'weightsHash');
        objeto(t.parameters, `${c}.parameters`, 'parameters');
        if (t.seed !== undefined) exigir(ehInteiroSeguro(t.seed), CODIGOS_INSTRUMENTOS.CAMPO_INVALIDO, `${c}.seed`, 'seed deve ser um inteiro seguro.');
        if (t.measuredCompensationFrames !== undefined) quadroComSinal(t.measuredCompensationFrames, `${c}.measuredCompensationFrames`, 'measuredCompensationFrames');
        listaHashes(t.outputHashes, `${c}.outputHashes`);
        exigir(ORIGENS_TOMADA.includes(t.origin), CODIGOS_INSTRUMENTOS.ORIGEM_INVALIDA, `${c}.origin`, `origin da tomada deve ser ${ORIGENS_TOMADA.join(' ou ')}.`);
        exigir(AVALIACOES_TOMADA.includes(t.evaluation), CODIGOS_INSTRUMENTOS.AVALIACAO_INVALIDA, `${c}.evaluation`, `evaluation deve ser ${AVALIACOES_TOMADA.join(', ')}.`);
        if (fontes && ehTexto(t.sourceId)) {
            const fonte = fontes.get(t.sourceId);
            if (!fonte) exigir(false, CODIGOS_INSTRUMENTOS.REFERENCIA_FONTE_INEXISTENTE, `${c}.sourceId`, `A tomada referencia a fonte inexistente "${t.sourceId}".`);
            else if (ehTexto(t.sourceHash)) exigir(fonte.hash === t.sourceHash, CODIGOS_INSTRUMENTOS.HASH_DIVERGENTE, `${c}.sourceHash`, `sourceHash não coincide com o hash da fonte "${t.sourceId}".`);
        }
    });

    const partituras = colecao('scores', 'partitura', (p, c) => {
        exigir(ehInteiroSeguro(p.revision) && p.revision >= 1, CODIGOS_INSTRUMENTOS.REVISAO_INVALIDA, `${c}.revision`, 'revision deve ser um inteiro seguro >= 1.');
        if (p.sourceTakeId !== undefined) texto(p.sourceTakeId, `${c}.sourceTakeId`, 'sourceTakeId');
        taxa(p, c, 'da partitura', true);
        if (p.origin !== undefined) exigir(ORIGENS_PARTITURA.includes(p.origin), CODIGOS_INSTRUMENTOS.ORIGEM_INVALIDA, `${c}.origin`, `origin da partitura deve ser ${ORIGENS_PARTITURA.join(' ou ')}.`);
        if (p.derivedFromScoreId !== undefined) texto(p.derivedFromScoreId, `${c}.derivedFromScoreId`, 'derivedFromScoreId');
        validarNotas(p, c);
        validarControles(p, c);
        if (p.midiOrigin !== undefined) validarMidiOrigem(p.midiOrigin, `${c}.midiOrigin`);
    });

    /** @param {Record<string, any>} p @param {string} c */
    function validarNotas(p, c) {
        if (!Array.isArray(p.notes)) return exigir(false, CODIGOS_INSTRUMENTOS.COLECAO_INVALIDA, `${c}.notes`, 'notes deve ser uma lista.');
        const ids = new Set();
        p.notes.forEach((n, i) => {
            const cn = `${c}.notes[${i}]`;
            if (!ehObjetoSimples(n)) return exigir(false, CODIGOS_INSTRUMENTOS.ITEM_INVALIDO, cn, 'Nota deve ser um objeto.');
            if (!ehTexto(n.id)) exigir(false, CODIGOS_INSTRUMENTOS.ID_INVALIDO, `${cn}.id`, 'id da nota deve ser uma string não vazia.');
            else if (ids.has(n.id)) exigir(false, CODIGOS_INSTRUMENTOS.ID_DUPLICADO, `${cn}.id`, `id de nota duplicado: "${n.id}".`);
            else ids.add(n.id);
            quadro(n.startFrame, `${cn}.startFrame`, 'startFrame da nota');
            exigir(ehDuracaoQuadrosValida(n.durationFrames), CODIGOS_INSTRUMENTOS.DURACAO_INVALIDA, `${cn}.durationFrames`, 'durationFrames da nota deve ser um inteiro seguro maior que 0.');
            if (ehQuadroValido(n.startFrame) && ehDuracaoQuadrosValida(n.durationFrames)) {
                exigir(somarQuadrosSeguros(n.startFrame, n.durationFrames) !== null, CODIGOS_INSTRUMENTOS.OVERFLOW_QUADRO, `${cn}.durationFrames`, 'startFrame + durationFrames excede o maior inteiro seguro.');
            }
            exigir(ehInteiroEm(n.pitch, 0, 127), CODIGOS_INSTRUMENTOS.ALTURA_INVALIDA, `${cn}.pitch`, 'pitch deve ser um inteiro de 0 a 127.');
            exigir(ehInteiroEm(n.velocity, 1, 127), CODIGOS_INSTRUMENTOS.VELOCIDADE_INVALIDA, `${cn}.velocity`, 'velocity deve ser um inteiro de 1 a 127.');
            exigir(ehInteiroEm(n.channel, 0, 15), CODIGOS_INSTRUMENTOS.CANAL_INVALIDO, `${cn}.channel`, 'channel deve ser um inteiro de 0 a 15.');
            exigir(ORIGENS_NOTA.includes(n.origin), CODIGOS_INSTRUMENTOS.ORIGEM_INVALIDA, `${cn}.origin`, `origin da nota deve ser ${ORIGENS_NOTA.join(' ou ')}.`);
            if (n.confidence !== undefined) {
                exigir(typeof n.confidence === 'number' && Number.isFinite(n.confidence) && n.confidence >= 0 && n.confidence <= 1, CODIGOS_INSTRUMENTOS.CONFIANCA_INVALIDA, `${cn}.confidence`, 'confidence, quando presente, deve ser um número de 0 a 1.');
            }
        });
    }

    /** @param {Record<string, any>} p @param {string} c */
    function validarControles(p, c) {
        if (!Array.isArray(p.controls)) return exigir(false, CODIGOS_INSTRUMENTOS.COLECAO_INVALIDA, `${c}.controls`, 'controls deve ser uma lista.');
        const ids = new Set();
        p.controls.forEach((k, i) => {
            const ck = `${c}.controls[${i}]`;
            if (!ehObjetoSimples(k)) return exigir(false, CODIGOS_INSTRUMENTOS.ITEM_INVALIDO, ck, 'Controle deve ser um objeto.');
            if (!ehTexto(k.id)) exigir(false, CODIGOS_INSTRUMENTOS.ID_INVALIDO, `${ck}.id`, 'id do controle deve ser uma string não vazia.');
            else if (ids.has(k.id)) exigir(false, CODIGOS_INSTRUMENTOS.ID_DUPLICADO, `${ck}.id`, `id de controle duplicado: "${k.id}".`);
            else ids.add(k.id);
            exigir(TIPOS_CONTROLE.includes(k.type), CODIGOS_INSTRUMENTOS.CONTROLE_INVALIDO, `${ck}.type`, `type do controle deve ser ${TIPOS_CONTROLE.join(', ')}.`);
            quadro(k.frame, `${ck}.frame`, 'frame do controle');
            exigir(ehInteiroEm(k.channel, 0, 15), CODIGOS_INSTRUMENTOS.CANAL_INVALIDO, `${ck}.channel`, 'channel deve ser um inteiro de 0 a 15.');
            const [min, max] = k.type === 'pitch-bend' ? [-8192, 8191] : [0, 127];
            exigir(ehInteiroEm(k.value, min, max), CODIGOS_INSTRUMENTOS.CONTROLE_INVALIDO, `${ck}.value`, `value deve ser um inteiro de ${min} a ${max}.`);
            if (k.type === 'controle') exigir(ehInteiroEm(k.controller, 0, 127), CODIGOS_INSTRUMENTOS.CONTROLE_INVALIDO, `${ck}.controller`, 'controller deve ser um inteiro de 0 a 127.');
        });
    }

    /** @param {unknown} m @param {string} c */
    function validarMidiOrigem(m, c) {
        if (!ehObjetoSimples(m)) return exigir(false, CODIGOS_INSTRUMENTOS.MIDI_ORIGEM_INVALIDA, c, 'midiOrigin deve ser um objeto.');
        exigir(typeof m.bytesBase64 === 'string' && BASE64.test(m.bytesBase64), CODIGOS_INSTRUMENTOS.MIDI_ORIGEM_INVALIDA, `${c}.bytesBase64`, 'bytesBase64 deve ser texto base64 válido dos bytes originais.');
    }

    const receitas = colecao('recipes', 'receita', (r, c) => {
        texto(r.scoreId, `${c}.scoreId`, 'scoreId');
        exigir(ehInteiroSeguro(r.scoreRevision) && r.scoreRevision >= 1, CODIGOS_INSTRUMENTOS.REVISAO_INVALIDA, `${c}.scoreRevision`, 'scoreRevision deve ser um inteiro seguro >= 1.');
        if (!ehObjetoSimples(r.instrument)) exigir(false, CODIGOS_INSTRUMENTOS.CAMPO_INVALIDO, `${c}.instrument`, 'instrument deve ser um objeto.');
        else {
            hash(r.instrument.bankHash, `${c}.instrument.bankHash`, 'bankHash');
            textoOpcional(r.instrument, 'name', `${c}.instrument`);
            textoOpcional(r.instrument, 'preset', `${c}.instrument`);
        }
        objeto(r.parameters, `${c}.parameters`, 'parameters');
        taxa(r, c, 'da receita');
        quadro(r.latencyFrames, `${c}.latencyFrames`, 'latencyFrames');
        quadro(r.tailFrames, `${c}.tailFrames`, 'tailFrames');
        listaHashes(r.outputHashes, `${c}.outputHashes`);
        if (r.supersedes !== undefined) texto(r.supersedes, `${c}.supersedes`, 'supersedes');
    });

    colecao('groups', 'grupo', (g, c) => {
        exigir(COMPOSICOES_GRUPO.includes(g.composition), CODIGOS_INSTRUMENTOS.CAMPO_INVALIDO, `${c}.composition`, `composition deve ser ${COMPOSICOES_GRUPO.join(', ')}.`);
        textoOpcional(g, 'name', c);
        taxa(g, c, 'do grupo', true);
        exigir(ehDuracaoQuadrosValida(g.lengthFrames), CODIGOS_INSTRUMENTOS.DURACAO_INVALIDA, `${c}.lengthFrames`, 'lengthFrames deve ser um inteiro seguro maior que 0.');
        texto(g.originSourceId, `${c}.originSourceId`, 'originSourceId');
        if (g.studioGroupId !== undefined) {
            texto(g.studioGroupId, `${c}.studioGroupId`, 'studioGroupId');
            if (contexto.gruposStudio && ehTexto(g.studioGroupId)) exigir(contexto.gruposStudio.includes(g.studioGroupId), CODIGOS_INSTRUMENTOS.REFERENCIA_GRUPO_INEXISTENTE, `${c}.studioGroupId`, `O grupo referencia o grupo do Studio inexistente "${g.studioGroupId}".`);
        }
        if (g.acceptance !== undefined) {
            const a = g.acceptance;
            const bom = ehObjetoSimples(a) && ehQuadroValido(a.toleranceFrames) && ehObjetoSimples(a.driftFrames) && Object.values(a.driftFrames).every((v) => ehInteiroSeguro(v) && Math.abs(v) <= a.toleranceFrames);
            exigir(bom, CODIGOS_INSTRUMENTOS.ACEITACAO_INVALIDA, `${c}.acceptance`, 'acceptance deve ter toleranceFrames e driftFrames inteiros, com |deriva| dentro da tolerância.');
        }
        for (const k of ['paddingStartFrames', 'paddingEndFrames']) if (g[k] !== undefined) quadro(g[k], `${c}.${k}`, k);
        const membros = new Set();
        if (!Array.isArray(g.members) || g.members.length === 0) {
            exigir(false, CODIGOS_INSTRUMENTOS.COLECAO_INVALIDA, `${c}.members`, 'members deve ser uma lista não vazia.');
        } else {
            g.members.forEach((m, i) => {
                const cm = `${c}.members[${i}]`;
                if (!ehObjetoSimples(m)) return exigir(false, CODIGOS_INSTRUMENTOS.ITEM_INVALIDO, cm, 'Membro do grupo deve ser um objeto.');
                texto(m.sourceId, `${cm}.sourceId`, 'sourceId');
                texto(m.role, `${cm}.role`, 'role (papel musical)');
                quadroComSinal(m.offsetFrames, `${cm}.offsetFrames`, 'offsetFrames');
                if (m.lengthFrames !== undefined) exigir(ehDuracaoQuadrosValida(m.lengthFrames), CODIGOS_INSTRUMENTOS.DURACAO_INVALIDA, `${cm}.lengthFrames`, 'lengthFrames do membro deve ser um inteiro seguro maior que 0.');
                if (m.trimStartFrames !== undefined) quadro(m.trimStartFrames, `${cm}.trimStartFrames`, 'trimStartFrames');
                if (m.originalSampleRate !== undefined) exigir(ehTaxaAmostragemValida(m.originalSampleRate), CODIGOS_INSTRUMENTOS.TAXA_AMOSTRAGEM_INVALIDA, `${cm}.originalSampleRate`, 'originalSampleRate deve ser um inteiro seguro positivo.');
                if (m.originalFrames !== undefined) exigir(ehDuracaoQuadrosValida(m.originalFrames), CODIGOS_INSTRUMENTOS.DURACAO_INVALIDA, `${cm}.originalFrames`, 'originalFrames deve ser um inteiro seguro maior que 0.');
                if (m.variantKey !== undefined) texto(m.variantKey, `${cm}.variantKey`, 'variantKey');
                if (ehTexto(m.sourceId)) {
                    exigir(!membros.has(m.sourceId), CODIGOS_INSTRUMENTOS.ID_DUPLICADO, `${cm}.sourceId`, `Fonte repetida no grupo: "${m.sourceId}".`);
                    membros.add(m.sourceId);
                    if (fontes) exigir(fontes.has(m.sourceId), CODIGOS_INSTRUMENTOS.REFERENCIA_FONTE_INEXISTENTE, `${cm}.sourceId`, `O grupo referencia a fonte inexistente "${m.sourceId}".`);
                }
            });
        }
        const uniao = Array.isArray(g.members) ? uniaoDosMembros(/** @type {MembroGrupo[]} */ (g.members.filter(ehObjetoSimples))) : null;
        if (uniao && ehDuracaoQuadrosValida(g.lengthFrames)) {
            const exigido = uniao.comprimento + (ehQuadroValido(g.paddingStartFrames) ? g.paddingStartFrames : 0) + (ehQuadroValido(g.paddingEndFrames) ? g.paddingEndFrames : 0);
            exigir(g.lengthFrames >= exigido, CODIGOS_INSTRUMENTOS.GRUPO_NAO_COBRE_MEMBROS, `${c}.lengthFrames`, `lengthFrames (${g.lengthFrames}) não cobre a união dos membros mais o padding (${exigido} quadros).`);
        }
        if (ehTexto(g.originSourceId) && Array.isArray(g.members) && g.members.length > 0) {
            exigir(membros.has(g.originSourceId), CODIGOS_INSTRUMENTOS.REFERENCIA_FONTE_INEXISTENTE, `${c}.originSourceId`, `originSourceId "${g.originSourceId}" deve ser um dos membros do grupo.`);
        }
    });

    // Referências cruzadas.
    (Array.isArray(dados.scores) ? dados.scores : []).forEach((p, i) => {
        if (!ehObjetoSimples(p)) return;
        const c = `${base}.scores[${i}]`;
        if (ehTexto(p.sourceTakeId)) exigir(tomadas.has(p.sourceTakeId), CODIGOS_INSTRUMENTOS.REFERENCIA_TOMADA_INEXISTENTE, `${c}.sourceTakeId`, `A partitura referencia a tomada inexistente "${p.sourceTakeId}".`);
        if (ehTexto(p.derivedFromScoreId)) exigir(partituras.has(p.derivedFromScoreId), CODIGOS_INSTRUMENTOS.REFERENCIA_PARTITURA_INEXISTENTE, `${c}.derivedFromScoreId`, `A partitura deriva da partitura inexistente "${p.derivedFromScoreId}".`);
    });
    (Array.isArray(dados.recipes) ? dados.recipes : []).forEach((r, i) => {
        if (!ehObjetoSimples(r)) return;
        const c = `${base}.recipes[${i}]`;
        if (ehTexto(r.scoreId)) {
            const partitura = partituras.get(r.scoreId);
            if (!partitura) exigir(false, CODIGOS_INSTRUMENTOS.REFERENCIA_PARTITURA_INEXISTENTE, `${c}.scoreId`, `A receita referencia a partitura inexistente "${r.scoreId}".`);
            else if (ehInteiroSeguro(r.scoreRevision) && ehInteiroSeguro(partitura.revision)) {
                exigir(r.scoreRevision <= partitura.revision, CODIGOS_INSTRUMENTOS.REVISAO_INEXISTENTE, `${c}.scoreRevision`, `A partitura "${r.scoreId}" ainda não tem a revisão ${r.scoreRevision} (atual: ${partitura.revision}).`);
            }
        }
        if (ehTexto(r.supersedes)) exigir(receitas.has(r.supersedes), CODIGOS_INSTRUMENTOS.REFERENCIA_RECEITA_INEXISTENTE, `${c}.supersedes`, `A receita substitui a receita inexistente "${r.supersedes}".`);
    });

    // DAG: só com listas estruturalmente utilizáveis, para a detecção não ler lixo.
    if (problemas.every((p) => p.codigo !== CODIGOS_INSTRUMENTOS.COLECAO_INVALIDA && p.codigo !== CODIGOS_INSTRUMENTOS.ITEM_INVALIDO)) {
        const ciclo = detectarCiclo(construirGrafoDerivados(/** @type {DadosInstrumentos} */ (/** @type {unknown} */ (dados)), { incluirSubstituicao: true }));
        if (ciclo) {
            exigir(false, CODIGOS_INSTRUMENTOS.CICLO_DERIVADOS, caminhoDoNo(dados, ciclo[0], base), `Dependência cíclica entre derivados: ${ciclo.join(' -> ')}.`);
        }
    }

    return problemas;
}

/**
 * @param {Record<string, any>} dados
 * @param {string} no
 * @param {string} base
 */
function caminhoDoNo(dados, no, base) {
    const tabela = [[prefixoNo.TOMADA, 'takes'], [prefixoNo.PARTITURA, 'scores'], [prefixoNo.RECEITA, 'recipes']];
    for (const [prefixo, colecao] of tabela) {
        if (!no.startsWith(prefixo)) continue;
        const indice = dados[colecao].findIndex((/** @type {any} */ x) => x.id === no.slice(prefixo.length));
        if (indice >= 0) return `${base}.${colecao}[${indice}]`;
    }
    return base;
}

/**
 * @param {unknown} valor
 * @param {string} caminho
 * @param {ProblemaInstrumentos[]} problemas
 * @param {number} [profundidade]
 */
function varrerChavesProibidas(valor, caminho, problemas, profundidade = 0) {
    if (profundidade > 40) return;
    if (typeof valor === 'string') {
        if (valor.startsWith('blob:')) problemas.push({ codigo: CODIGOS_INSTRUMENTOS.CHAVE_PROIBIDA, caminho, mensagem: 'URLs blob: não são identidade durável e não entram no documento.' });
        return;
    }
    if (Array.isArray(valor)) return valor.forEach((v, i) => varrerChavesProibidas(v, `${caminho}[${i}]`, problemas, profundidade + 1));
    if (!ehObjetoSimples(valor)) return;
    for (const [k, v] of Object.entries(valor)) {
        if (CHAVES_PROIBIDAS.includes(k)) {
            problemas.push({ codigo: CODIGOS_INSTRUMENTOS.CHAVE_PROIBIDA, caminho: `${caminho}.${k}`, mensagem: `A chave "${k}" (blob, job, progresso ou seleção) não pertence ao documento musical.` });
        } else {
            varrerChavesProibidas(v, `${caminho}.${k}`, problemas, profundidade + 1);
        }
    }
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

/**
 * Lê `extensions.instrumentos` de um documento. Ausente (sem extensão) é distinto de inválido;
 * `schemaVersion` futura devolve o envelope opaco, sem validar `data`. Não muta o documento.
 * @param {unknown} documento
 * @returns {ResultadoLeituraExtensao}
 */
export function lerExtensaoInstrumentos(documento) {
    if (!ehObjetoSimples(documento)) {
        return { estado: 'invalida', problemas: [{ codigo: CODIGOS_INSTRUMENTOS.DOCUMENTO_INVALIDO, caminho: '$', mensagem: 'O documento do projeto deve ser um objeto JSON.' }] };
    }
    const extensoes = documento.extensions;
    if (extensoes === undefined) return { estado: 'ausente' };
    if (!ehObjetoSimples(extensoes)) {
        return { estado: 'invalida', problemas: [{ codigo: CODIGOS_INSTRUMENTOS.EXTENSAO_INVALIDA, caminho: 'extensions', mensagem: 'extensions deve ser um objeto.' }] };
    }
    if (!Object.hasOwn(extensoes, NAMESPACE_INSTRUMENTOS)) return { estado: 'ausente' };

    const caminho = `extensions.${NAMESPACE_INSTRUMENTOS}`;
    const envelope = extensoes[NAMESPACE_INSTRUMENTOS];
    /** @type {ProblemaInstrumentos[]} */
    const estrutura = [];
    if (!ehObjetoSimples(envelope)) {
        estrutura.push({ codigo: CODIGOS_INSTRUMENTOS.EXTENSAO_INVALIDA, caminho, mensagem: 'A extensão de instrumentos deve ser um envelope com schemaVersion e data.' });
    } else {
        if (!ehInteiroSeguro(envelope.schemaVersion) || envelope.schemaVersion < 1) {
            estrutura.push({ codigo: CODIGOS_INSTRUMENTOS.EXTENSAO_INVALIDA, caminho: `${caminho}.schemaVersion`, mensagem: 'schemaVersion deve ser um inteiro seguro >= 1.' });
        }
        if (!Object.hasOwn(envelope, 'data')) {
            estrutura.push({ codigo: CODIGOS_INSTRUMENTOS.EXTENSAO_INVALIDA, caminho: `${caminho}.data`, mensagem: 'O envelope deve conter data.' });
        }
    }
    if (estrutura.length > 0 || !ehObjetoSimples(envelope)) return { estado: 'invalida', problemas: estrutura };

    if (envelope.schemaVersion > VERSAO_ESQUEMA_INSTRUMENTOS) {
        return { estado: 'futura', somenteLeitura: true, envelope: { schemaVersion: envelope.schemaVersion, data: clonarProjeto(envelope.data) } };
    }

    /** @type {ContextoValidacao} */
    const contexto = {};
    if (Array.isArray(documento.sources) && documento.sources.every((f) => ehObjetoSimples(f) && typeof f.id === 'string' && typeof f.hash === 'string')) {
        contexto.fontes = documento.sources.map((f) => ({ id: f.id, hash: f.hash }));
    }
    if (ehTaxaAmostragemValida(documento.sampleRate)) contexto.sampleRate = documento.sampleRate;
    if (Array.isArray(documento.groups) && documento.groups.every((g) => ehObjetoSimples(g) && typeof g.id === 'string')) contexto.gruposStudio = documento.groups.map((g) => g.id);
    const problemas = validarDadosInstrumentos(envelope.data, contexto);
    if (problemas.length > 0) return { estado: 'invalida', problemas };
    return {
        estado: 'suportada',
        envelope: /** @type {EnvelopeInstrumentos} */ (clonarProjeto({ schemaVersion: envelope.schemaVersion, data: envelope.data })),
        dados: /** @type {DadosInstrumentos} */ (clonarProjeto(envelope.data)),
    };
}

/**
 * Valida a extensão de um documento. Ausente e futura são válidas (não há o que corrigir);
 * só `invalida` reprova.
 * @param {unknown} documento
 * @returns {{ estado: ResultadoLeituraExtensao['estado'], valido: boolean, problemas: ProblemaInstrumentos[] }}
 */
export function validarDocumentoInstrumentos(documento) {
    const leitura = lerExtensaoInstrumentos(documento);
    const problemas = leitura.estado === 'invalida' ? leitura.problemas : [];
    return { estado: leitura.estado, valido: problemas.length === 0, problemas };
}

/**
 * Leitura protegida do projeto (`carregarDocumentoProtegido`) mais a leitura da extensão. Projeto futuro,
 * inválido ou extensão futura resultam em somente leitura; a extensão futura é conservada opaca.
 * @param {Parameters<typeof carregarDocumentoProtegido>[0]} entrada
 * @param {Parameters<typeof carregarDocumentoProtegido>[1]} [opcoes]
 */
export function lerDocumentoProtegidoInstrumentos(entrada, opcoes) {
    const leitura = carregarDocumentoProtegido(entrada, opcoes);
    const fonte = leitura.documento ?? leitura.documentoBruto;
    const instrumentos = fonte ? lerExtensaoInstrumentos(fonte) : null;
    const somenteLeitura = leitura.somenteLeitura || instrumentos === null || instrumentos.estado === 'futura';
    return {
        leitura,
        instrumentos,
        somenteLeitura,
        podeEditarInstrumentos: !somenteLeitura && instrumentos !== null && (instrumentos.estado === 'ausente' || instrumentos.estado === 'suportada'),
    };
}
