// @ts-check
// Repositório transacional do Studio (ST04a):
// IndexedDB `jukebox-studio-v1` com 5 object stores (`projects`, `revisions`, `media`, `derived`, `publications`),
// salvamento atômico com comparação de revisão na mesma transação e backend transacional injetável para testes.

import { clonarProjeto } from './projeto.mjs';
import { validarProjeto } from './validacao.mjs';
import { ehInteiroSeguro } from './tempo.mjs';
import { criarEntradaMidiaPersistida } from './midias.js';

/** Nome canônico do banco IndexedDB do Studio. */
export const NOME_BANCO_STUDIO = 'jukebox-studio-v1';

/** Versão atual do esquema do banco IndexedDB do Studio. */
export const VERSAO_BANCO_STUDIO = 1;

/** Nome padrão do canal informativo entre abas (comparação transacional continua sendo a autoridade). */
export const CANAL_SINCRONIZACAO_STUDIO = 'jukebox-studio-repo-v1';

/** Os 5 object stores canônicos do repositório do Studio. */
export const STORES_STUDIO = Object.freeze({
    PROJECTS: /** @type {const} */ ('projects'),
    REVISIONS: /** @type {const} */ ('revisions'),
    MEDIA: /** @type {const} */ ('media'),
    DERIVED: /** @type {const} */ ('derived'),
    PUBLICATIONS: /** @type {const} */ ('publications'),
});

/** Índices secundários criados no banco IndexedDB do Studio. */
export const INDICES_STUDIO = Object.freeze({
    REVISOES_POR_PROJETO: /** @type {const} */ ('por_projeto'),
    DERIVADOS_POR_HASH: /** @type {const} */ ('por_hash'),
    PUBLICACOES_POR_PROJETO: /** @type {const} */ ('por_projeto'),
});

/** Códigos de erro explícitos do repositório do Studio. */
export const CODIGOS_ERRO_REPOSITORIO = Object.freeze({
    ABORTADO: /** @type {const} */ ('ABORTADO'),
    INDEXEDDB_INDISPONIVEL: /** @type {const} */ ('INDEXEDDB_INDISPONIVEL'),
    BANCO_BLOQUEADO: /** @type {const} */ ('BANCO_BLOQUEADO'),
    FALHA_UPGRADE: /** @type {const} */ ('FALHA_UPGRADE'),
    FALHA_ABERTURA: /** @type {const} */ ('FALHA_ABERTURA'),
    BANCO_FECHADO: /** @type {const} */ ('BANCO_FECHADO'),
    PROJETO_INVALIDO: /** @type {const} */ ('PROJETO_INVALIDO'),
    REVISAO_ESPERADA_INVALIDA: /** @type {const} */ ('REVISAO_ESPERADA_INVALIDA'),
    CONFLITO_REVISAO: /** @type {const} */ ('CONFLITO_REVISAO'),
    QUOTA_EXCEDIDA: /** @type {const} */ ('QUOTA_EXCEDIDA'),
    TRANSACAO_ABORTADA: /** @type {const} */ ('TRANSACAO_ABORTADA'),
    FALHA_ESCRITA: /** @type {const} */ ('FALHA_ESCRITA'),
    FALHA_LEITURA: /** @type {const} */ ('FALHA_LEITURA'),
    ENTRADA_INVALIDA: /** @type {const} */ ('ENTRADA_INVALIDA'),
    REGISTRO_EXISTENTE: /** @type {const} */ ('REGISTRO_EXISTENTE'),
});

/** @typedef {'projects' | 'revisions' | 'media' | 'derived' | 'publications'} NomeStoreStudio */
/** @typedef {'readonly' | 'readwrite'} ModoTransacaoStudio */
/** @typedef {typeof CODIGOS_ERRO_REPOSITORIO[keyof typeof CODIGOS_ERRO_REPOSITORIO]} CodigoErroRepositorio */

/**
 * Ponteiro persistido no store `projects`, apontando para a revisão atual do projeto.
 * @typedef {Object} PonteiroProjeto
 * @property {string} id
 * @property {string} name
 * @property {number} revision
 * @property {number} schemaVersion
 * @property {number} sampleRate
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string} savedAt
 * @property {string[]} sourceHashes
 */

/**
 * Registro imutável de revisão persistido no store `revisions` com chave composta `[projectId, revision]`.
 * @typedef {Object} RegistroRevisaoProjeto
 * @property {string} projectId
 * @property {number} revision
 * @property {string} savedAt
 * @property {import('./projeto.mjs').ProjetoStudioV1} projeto
 */

/**
 * Registro persistido no store `media` (chave `hash`).
 * @typedef {Object} RegistroMidiaRepositorio
 * @property {string} hash
 * @property {Blob} blob
 * @property {number} tamanhoBytes
 * @property {string} nome
 * @property {string} mimeType
 * @property {string[]} nomesConhecidos
 * @property {string} criadaEm
 * @property {string} salvaEm
 * @property {import('./recursos.mjs').MetadadosTempoAudio | null} metadadosDeclarados
 * @property {import('./midias.js').MetadadosVerificadosMidia | null} metadadosVerificados
 * @property {import('./midias.js').LimitacaoMidia | null} limitacao
 * @property {Record<string, unknown> | null} origem
 */

/**
 * Registro reconstruível persistido no store `derived` (chave `key`, índice `por_hash` em `hash`).
 * @typedef {Object} RegistroDerivadoRepositorio
 * @property {string} key
 * @property {string} hash
 * @property {string} [kind]
 * @property {number} [sampleRate]
 * @property {string} [versaoConversor]
 * @property {string} [updatedAt]
 * @property {number} [bytes]
 * @property {unknown} data
 */

/**
 * Registro persistido no store `publications` (chave `id`, índice `por_projeto` em `projectId`).
 * Independente do ciclo de vida do projeto (excluir projeto não apaga publicação).
 * @typedef {Object} RegistroPublicacaoRepositorio
 * @property {string} id
 * @property {string} [projectId]
 * @property {number} [projectRevision]
 * @property {string} [hash]
 * @property {string} [formato]
 * @property {string} [mimeType]
 * @property {Blob | null} [blob]
 * @property {Record<string, unknown>} [manifesto]
 * @property {string} [criadaEm]
 * @property {string} [tipo] `'versao'` (WAV publicado) ou `'integracao'` (pendência de integração), ver `publicacao.js`.
 * @property {string} [publicacaoId]
 * @property {number} [versao]
 * @property {string} [estado]
 */

/**
 * Contexto transacional mínimo exposto pelos backends (IndexedDB real ou memória transacional).
 * @typedef {Object} ContextoTransacaoRepositorio
 * @property {<T = unknown>(store: NomeStoreStudio, chave: unknown) => Promise<T | undefined>} get
 * @property {(store: NomeStoreStudio, valor: unknown) => Promise<unknown>} put
 * @property {(store: NomeStoreStudio, chave: unknown) => Promise<void>} delete
 * @property {<T = unknown>(store: NomeStoreStudio) => Promise<T[]>} getAll
 * @property {<T = unknown>(store: NomeStoreStudio, indice: string, valor: unknown) => Promise<T[]>} getAllByIndex
 * @property {() => void} abort
 */

/**
 * Contrato de backend de armazenamento para o repositório do Studio.
 * @typedef {Object} ArmazenamentoRepositorio
 * @property {() => Promise<unknown>} abrirBanco
 * @property {<T>(stores: NomeStoreStudio[], modo: ModoTransacaoStudio, executor: (tx: ContextoTransacaoRepositorio) => Promise<T>) => Promise<T>} executarTransacao
 * @property {() => void} fechar
 */

/**
 * Canal informativo compatível com `BroadcastChannel`.
 * @typedef {Object} CanalBroadcastMinimo
 * @property {(mensagem: unknown) => void} postMessage
 * @property {() => void} [close]
 */

/**
 * Interface mínima do registro de mídias (`studio/midias.js`) consumida pelo repositório.
 * @typedef {Object} RegistroMidiasCompat
 * @property {(hash: string) => import('./midias.js').EntradaMidiaDisponivel | null} obterPorHash
 */

/**
 * Entrada aceita em `blobsPorHash` ao chamar `salvar`.
 * @typedef {Blob | import('./midias.js').EntradaMidiaDisponivel | import('./midias.js').EntradaMidiaPersistida | {
 *   blob: Blob,
 *   hash?: string,
 *   nome?: string,
 *   mimeType?: string,
 *   tamanhoBytes?: number,
 *   nomesConhecidos?: string[],
 *   criadaEm?: string,
 *   metadadosDeclarados?: import('./recursos.mjs').MetadadosTempoAudio | null,
 *   metadadosVerificados?: import('./midias.js').MetadadosVerificadosMidia | null,
 *   limitacao?: import('./midias.js').LimitacaoMidia | null,
 *   origem?: Record<string, unknown> | null,
 * }} EntradaBlobPorHash
 */

/**
 * Resultado retornado por `salvar()` somente após `tx.oncomplete`.
 * @typedef {Object} ResultadoSalvamentoProjeto
 * @property {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @property {PonteiroProjeto} ponteiro
 * @property {number} revisao
 * @property {{ preparados: string[], jaPersistidos: string[], ausentes: string[] }} midiasPreparadas
 */

/**
 * Resultado retornado por `abrir()`.
 * @typedef {Object} ResultadoAberturaProjeto
 * @property {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @property {PonteiroProjeto} ponteiro
 * @property {number} revisao
 * @property {string} savedAt
 */

/**
 * Opções de criação do repositório transacional do Studio.
 * @typedef {Object} OpcoesRepositorioStudio
 * @property {IDBFactory | null} [indexedDB]
 * @property {string} [nomeBanco]
 * @property {number} [versaoBanco]
 * @property {ArmazenamentoRepositorio | null} [armazenamento]
 * @property {() => string} [agora]
 * @property {CanalBroadcastMinimo | null} [broadcastChannel]
 * @property {RegistroMidiasCompat | null} [registroMidias]
 */

/**
 * Erro tipado do repositório transacional do Studio.
 */
export class ErroRepositorioStudio extends Error {
    /**
     * @param {CodigoErroRepositorio} codigo
     * @param {string} mensagem
     * @param {{ detalhes?: Record<string, unknown> | null, causa?: unknown }} [opcoes={}]
     */
    constructor(codigo, mensagem, opcoes = {}) {
        super(mensagem);
        this.name = codigo === CODIGOS_ERRO_REPOSITORIO.ABORTADO ? 'AbortError' : 'ErroRepositorioStudio';
        this.codigo = codigo;
        this.detalhes = opcoes.detalhes ?? null;
        if (opcoes.detalhes && typeof opcoes.detalhes.revisaoAtual === 'number') {
            this.revisaoAtual = opcoes.detalhes.revisaoAtual;
        }
        if (opcoes.detalhes && typeof opcoes.detalhes.revisaoEsperada === 'number') {
            this.revisaoEsperada = opcoes.detalhes.revisaoEsperada;
        }
        if (opcoes.causa !== undefined) {
            this.cause = opcoes.causa;
        }
    }
}

/**
 * Verifica se um erro representa estouro de quota do navegador/armazenamento.
 * @param {unknown} erro
 * @returns {boolean}
 */
export function ehErroQuota(erro) {
    if (!erro || typeof erro !== 'object') return false;
    const alvo = /** @type {Record<string, unknown>} */ (erro);
    if (alvo.codigo === CODIGOS_ERRO_REPOSITORIO.QUOTA_EXCEDIDA) return true;
    if (alvo.name === 'QuotaExceededError' || alvo.name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
    if (alvo.code === 22 || alvo.code === 1014) return true;
    if (alvo.cause && ehErroQuota(alvo.cause)) return true;
    return false;
}

/**
 * Lança `ErroRepositorioStudio(ABORTADO)` caso o `AbortSignal` já esteja cancelado.
 * @param {AbortSignal | undefined} signal
 * @param {string} [mensagem]
 */
function verificarAborto(signal, mensagem = 'Operação do repositório cancelada.') {
    if (signal?.aborted) {
        throw new ErroRepositorioStudio(CODIGOS_ERRO_REPOSITORIO.ABORTADO, mensagem, {
            causa: signal.reason,
        });
    }
}

/**
 * Clona um registro de forma segura preservando instâncias de `Blob`.
 * @template T
 * @param {T} valor
 * @returns {T}
 */
function clonarRegistro(valor) {
    if (valor === null || valor === undefined) return valor;
    try {
        return structuredClone(valor);
    } catch {
        if (Array.isArray(valor)) {
            return /** @type {T} */ (valor.map((item) => clonarRegistro(item)));
        }
        if (typeof valor === 'object') {
            if (typeof Blob !== 'undefined' && valor instanceof Blob) {
                return valor;
            }
            /** @type {Record<string, unknown>} */
            const copia = {};
            for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (valor))) {
                copia[k] = clonarRegistro(v);
            }
            return /** @type {T} */ (copia);
        }
        return valor;
    }
}

/**
 * Garante a criação dos 5 object stores e seus índices sem nunca apagar dados existentes.
 * @param {IDBDatabase} db
 * @param {IDBTransaction | null} tx
 */
export function garantirObjectStoresStudio(db, tx) {
    if (!db.objectStoreNames.contains(STORES_STUDIO.PROJECTS)) {
        db.createObjectStore(STORES_STUDIO.PROJECTS, { keyPath: 'id' });
    }

    /** @type {IDBObjectStore | null} */
    let revisionsStore = null;
    if (!db.objectStoreNames.contains(STORES_STUDIO.REVISIONS)) {
        revisionsStore = db.createObjectStore(STORES_STUDIO.REVISIONS, { keyPath: ['projectId', 'revision'] });
    } else if (tx) {
        revisionsStore = tx.objectStore(STORES_STUDIO.REVISIONS);
    }
    if (revisionsStore && !revisionsStore.indexNames.contains(INDICES_STUDIO.REVISOES_POR_PROJETO)) {
        revisionsStore.createIndex(INDICES_STUDIO.REVISOES_POR_PROJETO, 'projectId', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES_STUDIO.MEDIA)) {
        db.createObjectStore(STORES_STUDIO.MEDIA, { keyPath: 'hash' });
    }

    /** @type {IDBObjectStore | null} */
    let derivedStore = null;
    if (!db.objectStoreNames.contains(STORES_STUDIO.DERIVED)) {
        derivedStore = db.createObjectStore(STORES_STUDIO.DERIVED, { keyPath: 'key' });
    } else if (tx) {
        derivedStore = tx.objectStore(STORES_STUDIO.DERIVED);
    }
    if (derivedStore && !derivedStore.indexNames.contains(INDICES_STUDIO.DERIVADOS_POR_HASH)) {
        derivedStore.createIndex(INDICES_STUDIO.DERIVADOS_POR_HASH, 'hash', { unique: false });
    }

    /** @type {IDBObjectStore | null} */
    let publicationsStore = null;
    if (!db.objectStoreNames.contains(STORES_STUDIO.PUBLICATIONS)) {
        publicationsStore = db.createObjectStore(STORES_STUDIO.PUBLICATIONS, { keyPath: 'id' });
    } else if (tx) {
        publicationsStore = tx.objectStore(STORES_STUDIO.PUBLICATIONS);
    }
    if (publicationsStore && !publicationsStore.indexNames.contains(INDICES_STUDIO.PUBLICACOES_POR_PROJETO)) {
        publicationsStore.createIndex(INDICES_STUDIO.PUBLICACOES_POR_PROJETO, 'projectId', { unique: false });
    }
}

/**
 * Converte um erro bruto de transação/requisição para `ErroRepositorioStudio`.
 * @param {unknown} erro
 * @param {ModoTransacaoStudio} modo
 * @param {boolean} abortada
 * @returns {ErroRepositorioStudio}
 */
function normalizarErroTransacao(erro, modo, abortada) {
    if (erro instanceof ErroRepositorioStudio) return erro;
    if (ehErroQuota(erro)) {
        return new ErroRepositorioStudio(
            CODIGOS_ERRO_REPOSITORIO.QUOTA_EXCEDIDA,
            'Espaço de armazenamento esgotado (quota excedida). A revisão anterior foi preservada.',
            { causa: erro }
        );
    }
    if (abortada) {
        return new ErroRepositorioStudio(
            CODIGOS_ERRO_REPOSITORIO.TRANSACAO_ABORTADA,
            'Transação abortada antes da confirmação; nenhuma alteração parcial foi aplicada.',
            { causa: erro }
        );
    }
    return new ErroRepositorioStudio(
        modo === 'readwrite' ? CODIGOS_ERRO_REPOSITORIO.FALHA_ESCRITA : CODIGOS_ERRO_REPOSITORIO.FALHA_LEITURA,
        modo === 'readwrite'
            ? 'Falha ao persistir dados na transação do repositório.'
            : 'Falha ao ler dados na transação do repositório.',
        { causa: erro }
    );
}

/**
 * Cria o backend real sobre IndexedDB (`jukebox-studio-v1`, versão 1).
 * Trata `onupgradeneeded`, `onblocked` e `onerror` sem apagar dados existentes,
 * e só confirma operações de escrita após `tx.oncomplete`.
 *
 * @param {{ indexedDB?: IDBFactory | null, nomeBanco?: string, versaoBanco?: number }} [opcoes={}]
 * @returns {ArmazenamentoRepositorio}
 */
export function criarBackendIndexedDB(opcoes = {}) {
    const idbFactory = opcoes.indexedDB !== undefined
        ? opcoes.indexedDB
        : (typeof globalThis.indexedDB !== 'undefined' ? globalThis.indexedDB : null);
    const nomeBanco = typeof opcoes.nomeBanco === 'string' && opcoes.nomeBanco.trim()
        ? opcoes.nomeBanco.trim()
        : NOME_BANCO_STUDIO;
    const versaoBanco = ehInteiroSeguro(opcoes.versaoBanco) && opcoes.versaoBanco >= 1
        ? opcoes.versaoBanco
        : VERSAO_BANCO_STUDIO;

    /** @type {IDBDatabase | null} */
    let dbAberto = null;
    /** @type {Promise<IDBDatabase> | null} */
    let promessaAbertura = null;

    /**
     * Abre (ou reaproveita) a conexão com o banco IndexedDB.
     * @returns {Promise<IDBDatabase>}
     */
    function abrirBanco() {
        if (dbAberto) return Promise.resolve(dbAberto);
        if (promessaAbertura) return promessaAbertura;

        if (!idbFactory || typeof idbFactory.open !== 'function') {
            return Promise.reject(
                new ErroRepositorioStudio(
                    CODIGOS_ERRO_REPOSITORIO.INDEXEDDB_INDISPONIVEL,
                    'IndexedDB não está disponível neste ambiente.'
                )
            );
        }

        promessaAbertura = new Promise((resolve, reject) => {
            let finalizada = false;
            let emUpgrade = false;
            /** @type {unknown} */
            let erroUpgrade = null;

            /** @type {IDBOpenDBRequest} */
            let request;
            try {
                request = idbFactory.open(nomeBanco, versaoBanco);
            } catch (erro) {
                promessaAbertura = null;
                reject(
                    new ErroRepositorioStudio(
                        CODIGOS_ERRO_REPOSITORIO.FALHA_ABERTURA,
                        `Não foi possível iniciar a abertura do banco "${nomeBanco}".`,
                        { causa: erro }
                    )
                );
                return;
            }

            request.onupgradeneeded = () => {
                emUpgrade = true;
                const db = request.result;
                const tx = request.transaction;
                if (tx) {
                    tx.onabort = () => {
                        if (!erroUpgrade) {
                            erroUpgrade = tx.error ?? new Error('Upgrade abortado.');
                        }
                    };
                    tx.onerror = () => {
                        if (!erroUpgrade) {
                            erroUpgrade = tx.error ?? new Error('Erro durante upgrade.');
                        }
                    };
                }
                try {
                    garantirObjectStoresStudio(db, tx);
                } catch (erro) {
                    erroUpgrade = erro;
                    try {
                        tx?.abort();
                    } catch {
                        // Ignora se a transação já estiver encerrada
                    }
                }
            };

            request.onblocked = () => {
                if (finalizada) return;
                finalizada = true;
                promessaAbertura = null;
                reject(
                    new ErroRepositorioStudio(
                        CODIGOS_ERRO_REPOSITORIO.BANCO_BLOQUEADO,
                        `Abertura do banco "${nomeBanco}" bloqueada por outra aba ou conexão ativa. Nenhum dado foi apagado.`
                    )
                );
            };

            request.onerror = () => {
                if (finalizada) return;
                finalizada = true;
                promessaAbertura = null;
                const causa = erroUpgrade ?? request.error;
                const codigo = emUpgrade || erroUpgrade
                    ? CODIGOS_ERRO_REPOSITORIO.FALHA_UPGRADE
                    : CODIGOS_ERRO_REPOSITORIO.FALHA_ABERTURA;
                const mensagem = codigo === CODIGOS_ERRO_REPOSITORIO.FALHA_UPGRADE
                    ? `Falha ao atualizar o esquema do banco "${nomeBanco}". Nenhum dado foi apagado.`
                    : `Falha ao abrir o banco "${nomeBanco}". Nenhum dado foi apagado.`;
                reject(new ErroRepositorioStudio(codigo, mensagem, { causa }));
            };

            request.onsuccess = () => {
                const db = request.result;
                if (finalizada) {
                    try {
                        db.close();
                    } catch {
                        // Conexão tardia após onblocked/onerror
                    }
                    return;
                }
                finalizada = true;
                dbAberto = db;
                promessaAbertura = null;
                db.onversionchange = () => {
                    try {
                        db.close();
                    } catch {
                        // Ignora
                    }
                    if (dbAberto === db) {
                        dbAberto = null;
                    }
                };
                resolve(db);
            };
        });

        return promessaAbertura;
    }

    /**
     * Envolve um `IDBRequest` em Promise resolvida diretamente no callback `onsuccess`/`onerror`.
     * @template T
     * @param {IDBRequest<T>} req
     * @returns {Promise<T>}
     */
    function aguardarRequisicao(req) {
        return new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error ?? new Error('Erro na requisição IndexedDB.'));
        });
    }

    /**
     * Executa uma transação IndexedDB e só resolve após `tx.oncomplete`.
     * @template T
     * @param {NomeStoreStudio[]} stores
     * @param {ModoTransacaoStudio} modo
     * @param {(tx: ContextoTransacaoRepositorio) => Promise<T>} executor
     * @returns {Promise<T>}
     */
    async function executarTransacao(stores, modo, executor) {
        const db = await abrirBanco();

        return new Promise((resolve, reject) => {
            /** @type {IDBTransaction} */
            let tx;
            try {
                tx = db.transaction(stores, modo);
            } catch (erro) {
                reject(normalizarErroTransacao(erro, modo, false));
                return;
            }

            let finalizada = false;
            let abortSolicitado = false;
            /** @type {unknown} */
            let erroExecutor = null;
            /** @type {T} */
            let resultadoExecutor;

            const concluirErro = (/** @type {unknown} */ erroBase, /** @type {boolean} */ abortada) => {
                if (finalizada) return;
                finalizada = true;
                const causa = erroExecutor ?? erroBase ?? tx.error;
                reject(normalizarErroTransacao(causa, modo, abortada));
            };

            tx.oncomplete = () => {
                if (finalizada) return;
                finalizada = true;
                if (erroExecutor) {
                    reject(normalizarErroTransacao(erroExecutor, modo, abortSolicitado));
                    return;
                }
                resolve(resultadoExecutor);
            };

            tx.onabort = () => {
                concluirErro(tx.error, true);
            };

            tx.onerror = () => {
                concluirErro(tx.error, abortSolicitado);
            };

            /** @type {ContextoTransacaoRepositorio} */
            const contexto = {
                get(store, chave) {
                    const objStore = tx.objectStore(store);
                    return aguardarRequisicao(objStore.get(/** @type {IDBValidKey} */ (chave)));
                },
                put(store, valor) {
                    const objStore = tx.objectStore(store);
                    return aguardarRequisicao(objStore.put(valor));
                },
                async delete(store, chave) {
                    const objStore = tx.objectStore(store);
                    await aguardarRequisicao(objStore.delete(/** @type {IDBValidKey} */ (chave)));
                },
                getAll(store) {
                    const objStore = tx.objectStore(store);
                    return aguardarRequisicao(objStore.getAll());
                },
                getAllByIndex(store, indice, valor) {
                    const objStore = tx.objectStore(store);
                    const idx = objStore.index(indice);
                    return aguardarRequisicao(idx.getAll(/** @type {IDBValidKey} */ (valor)));
                },
                abort() {
                    abortSolicitado = true;
                    try {
                        tx.abort();
                    } catch {
                        // Transação pode já estar abortada/concluída
                    }
                },
            };

            Promise.resolve()
                .then(() => executor(contexto))
                .then((res) => {
                    resultadoExecutor = res;
                })
                .catch((erro) => {
                    erroExecutor = erro;
                    if (!abortSolicitado) {
                        abortSolicitado = true;
                        try {
                            tx.abort();
                        } catch {
                            // Se a transação já encerrou ou é readonly, conclui erro diretamente
                            concluirErro(erro, true);
                        }
                    }
                });
        });
    }

    function fechar() {
        promessaAbertura = null;
        if (dbAberto) {
            try {
                dbAberto.close();
            } catch {
                // Ignora erro ao fechar
            }
            dbAberto = null;
        }
    }

    return Object.freeze({
        abrirBanco,
        executarTransacao,
        fechar,
    });
}

/**
 * Serializa uma chave de store para o armazenamento em memória.
 * @param {NomeStoreStudio} store
 * @param {unknown} chave
 * @returns {string}
 */
function serializarChaveStore(store, chave) {
    if (store === STORES_STUDIO.REVISIONS && Array.isArray(chave) && chave.length === 2) {
        return `${String(chave[0])}\u0000${String(chave[1])}`;
    }
    return String(chave);
}

/**
 * Extrai a chave primária de um registro de acordo com o `keyPath` do store.
 * @param {NomeStoreStudio} store
 * @param {Record<string, unknown>} valor
 * @returns {string}
 */
function extrairChaveRegistro(store, valor) {
    switch (store) {
        case STORES_STUDIO.PROJECTS:
        case STORES_STUDIO.PUBLICATIONS:
            return String(valor.id);
        case STORES_STUDIO.REVISIONS:
            return `${String(valor.projectId)}\u0000${String(valor.revision)}`;
        case STORES_STUDIO.MEDIA:
            return String(valor.hash);
        case STORES_STUDIO.DERIVED:
            return String(valor.key);
        default:
            throw new ErroRepositorioStudio(CODIGOS_ERRO_REPOSITORIO.ENTRADA_INVALIDA, `Store desconhecido: ${String(store)}`);
    }
}

/**
 * Cria um backend transacional em memória compatível com `criarRepositorioStudio`.
 * - Serializa transações `readwrite` (mesma isolação básica do IndexedDB).
 * - Faz snapshot dos stores afetados e rollback atômico em caso de `abort()` ou exceção.
 * - Aceita ganchos de injeção de falha para testar abort no meio da transação, quota e abertura bloqueada.
 *
 * @param {{
 *   aoAbrir?: () => void | Promise<void>,
 *   aoExecutarOperacao?: (info: {
 *     store: NomeStoreStudio,
 *     operacao: 'get' | 'put' | 'delete' | 'getAll' | 'getAllByIndex',
 *     chave?: unknown,
 *     valor?: unknown,
 *     indice?: string,
 *     tx: ContextoTransacaoRepositorio,
 *   }) => void | Promise<void>,
 *   aoCompletarTransacao?: (info: { stores: NomeStoreStudio[], modo: ModoTransacaoStudio, tx: ContextoTransacaoRepositorio }) => void | Promise<void>,
 * }} [opcoes={}]
 */
export function criarArmazenamentoMemoria(opcoes = {}) {
    /** @type {Record<NomeStoreStudio, Map<string, unknown>>} */
    const bancos = {
        [STORES_STUDIO.PROJECTS]: new Map(),
        [STORES_STUDIO.REVISIONS]: new Map(),
        [STORES_STUDIO.MEDIA]: new Map(),
        [STORES_STUDIO.DERIVED]: new Map(),
        [STORES_STUDIO.PUBLICATIONS]: new Map(),
    };

    let aberto = false;
    /** @type {Promise<void>} */
    let filaEscrita = Promise.resolve();

    async function abrirBanco() {
        if (typeof opcoes.aoAbrir === 'function') {
            await opcoes.aoAbrir();
        }
        aberto = true;
        return { nome: NOME_BANCO_STUDIO, versao: VERSAO_BANCO_STUDIO, memoria: true };
    }

    /**
     * @template T
     * @param {NomeStoreStudio[]} stores
     * @param {ModoTransacaoStudio} modo
     * @param {(tx: ContextoTransacaoRepositorio) => Promise<T>} executor
     * @returns {Promise<T>}
     */
    async function executarTransacao(stores, modo, executor) {
        if (!aberto) {
            await abrirBanco();
        }

        const rodar = async () => {
            /** @type {Map<NomeStoreStudio, Map<string, unknown>>} */
            const snapshots = new Map();
            if (modo === 'readwrite') {
                for (const store of stores) {
                    const mapa = bancos[store];
                    /** @type {Map<string, unknown>} */
                    const copia = new Map();
                    for (const [k, v] of mapa.entries()) {
                        copia.set(k, clonarRegistro(v));
                    }
                    snapshots.set(store, copia);
                }
            }

            let abortada = false;

            const restaurar = () => {
                if (modo !== 'readwrite') return;
                for (const [store, copia] of snapshots.entries()) {
                    bancos[store] = copia;
                }
            };

            const garantirAtiva = () => {
                if (abortada) {
                    throw new ErroRepositorioStudio(
                        CODIGOS_ERRO_REPOSITORIO.TRANSACAO_ABORTADA,
                        'Transação já foi abortada.'
                    );
                }
            };

            const garantirStore = (/** @type {NomeStoreStudio} */ store) => {
                if (!stores.includes(store)) {
                    throw new ErroRepositorioStudio(
                        CODIGOS_ERRO_REPOSITORIO.ENTRADA_INVALIDA,
                        `Store "${store}" não faz parte do escopo desta transação.`
                    );
                }
            };

            /** @type {ContextoTransacaoRepositorio} */
            const contexto = {
                async get(store, chave) {
                    garantirAtiva();
                    garantirStore(store);
                    if (typeof opcoes.aoExecutarOperacao === 'function') {
                        await opcoes.aoExecutarOperacao({ store, operacao: 'get', chave, tx: contexto });
                        garantirAtiva();
                    }
                    const k = serializarChaveStore(store, chave);
                    const encontrado = bancos[store].get(k);
                    return /** @type {any} */ (encontrado !== undefined ? clonarRegistro(encontrado) : undefined);
                },
                async put(store, valor) {
                    garantirAtiva();
                    garantirStore(store);
                    if (modo !== 'readwrite') {
                        throw new ErroRepositorioStudio(
                            CODIGOS_ERRO_REPOSITORIO.FALHA_ESCRITA,
                            'Não é possível gravar em transação readonly.'
                        );
                    }
                    if (typeof opcoes.aoExecutarOperacao === 'function') {
                        await opcoes.aoExecutarOperacao({ store, operacao: 'put', valor, tx: contexto });
                        garantirAtiva();
                    }
                    const chave = extrairChaveRegistro(store, /** @type {Record<string, unknown>} */ (valor));
                    bancos[store].set(chave, clonarRegistro(valor));
                    return chave;
                },
                async delete(store, chave) {
                    garantirAtiva();
                    garantirStore(store);
                    if (modo !== 'readwrite') {
                        throw new ErroRepositorioStudio(
                            CODIGOS_ERRO_REPOSITORIO.FALHA_ESCRITA,
                            'Não é possível remover em transação readonly.'
                        );
                    }
                    if (typeof opcoes.aoExecutarOperacao === 'function') {
                        await opcoes.aoExecutarOperacao({ store, operacao: 'delete', chave, tx: contexto });
                        garantirAtiva();
                    }
                    const k = serializarChaveStore(store, chave);
                    bancos[store].delete(k);
                },
                async getAll(store) {
                    garantirAtiva();
                    garantirStore(store);
                    if (typeof opcoes.aoExecutarOperacao === 'function') {
                        await opcoes.aoExecutarOperacao({ store, operacao: 'getAll', tx: contexto });
                        garantirAtiva();
                    }
                    return /** @type {any} */ ([...bancos[store].values()].map((item) => clonarRegistro(item)));
                },
                async getAllByIndex(store, indice, valor) {
                    garantirAtiva();
                    garantirStore(store);
                    if (typeof opcoes.aoExecutarOperacao === 'function') {
                        await opcoes.aoExecutarOperacao({ store, operacao: 'getAllByIndex', indice, valor, tx: contexto });
                        garantirAtiva();
                    }
                    const todos = [...bancos[store].values()];
                    const filtrados = todos.filter((item) => {
                        if (!item || typeof item !== 'object') return false;
                        const rec = /** @type {Record<string, unknown>} */ (item);
                        if (store === STORES_STUDIO.REVISIONS && indice === INDICES_STUDIO.REVISOES_POR_PROJETO) {
                            return rec.projectId === valor;
                        }
                        if (store === STORES_STUDIO.DERIVED && indice === INDICES_STUDIO.DERIVADOS_POR_HASH) {
                            return rec.hash === valor;
                        }
                        if (store === STORES_STUDIO.PUBLICATIONS && indice === INDICES_STUDIO.PUBLICACOES_POR_PROJETO) {
                            return rec.projectId === valor;
                        }
                        return false;
                    });
                    return /** @type {any} */ (filtrados.map((item) => clonarRegistro(item)));
                },
                abort() {
                    abortada = true;
                    restaurar();
                },
            };

            try {
                const resultado = await executor(contexto);
                if (abortada) {
                    restaurar();
                    throw new ErroRepositorioStudio(
                        CODIGOS_ERRO_REPOSITORIO.TRANSACAO_ABORTADA,
                        'Transação abortada antes da confirmação; nenhuma alteração parcial foi aplicada.'
                    );
                }
                if (typeof opcoes.aoCompletarTransacao === 'function') {
                    await opcoes.aoCompletarTransacao({ stores, modo, tx: contexto });
                    if (abortada) {
                        restaurar();
                        throw new ErroRepositorioStudio(
                            CODIGOS_ERRO_REPOSITORIO.TRANSACAO_ABORTADA,
                            'Transação abortada ao confirmar; nenhuma alteração parcial foi aplicada.'
                        );
                    }
                }
                return resultado;
            } catch (erro) {
                restaurar();
                throw normalizarErroTransacao(erro, modo, abortada);
            }
        };

        if (modo === 'readwrite') {
            const tarefa = filaEscrita.then(rodar, rodar);
            filaEscrita = tarefa.then(() => undefined, () => undefined);
            return tarefa;
        }

        // Leitura aguarda escritas anteriores em fila para visão consistente
        await filaEscrita;
        return rodar();
    }

    function fechar() {
        aberto = false;
    }

    /**
     * Inspeciona os stores em memória (uso exclusivo em testes unitários).
     */
    function inspecionar() {
        return {
            projects: [...bancos[STORES_STUDIO.PROJECTS].values()].map((v) => clonarRegistro(v)),
            revisions: [...bancos[STORES_STUDIO.REVISIONS].values()].map((v) => clonarRegistro(v)),
            media: [...bancos[STORES_STUDIO.MEDIA].values()].map((v) => clonarRegistro(v)),
            derived: [...bancos[STORES_STUDIO.DERIVED].values()].map((v) => clonarRegistro(v)),
            publications: [...bancos[STORES_STUDIO.PUBLICATIONS].values()].map((v) => clonarRegistro(v)),
        };
    }

    return Object.freeze({
        abrirBanco,
        executarTransacao,
        fechar,
        inspecionar,
    });
}

/**
 * Normaliza uma entrada de mídia fornecida para gravação no store `media`.
 * @param {string} hash
 * @param {EntradaBlobPorHash} origem
 * @param {{ nomeFallback?: string, mimeFallback?: string, agora: () => string }} opcoes
 * @returns {RegistroMidiaRepositorio}
 */
function normalizarEntradaMidiaParaStore(hash, origem, { nomeFallback = 'midia', mimeFallback = 'application/octet-stream', agora }) {
    const salvaEm = agora();
    if (typeof Blob !== 'undefined' && origem instanceof Blob) {
        return {
            hash,
            blob: origem,
            tamanhoBytes: typeof origem.size === 'number' ? origem.size : 0,
            nome: nomeFallback,
            mimeType: origem.type || mimeFallback,
            nomesConhecidos: [nomeFallback],
            criadaEm: salvaEm,
            salvaEm,
            metadadosDeclarados: null,
            metadadosVerificados: null,
            limitacao: null,
            origem: null,
        };
    }

    const rec = /** @type {Record<string, unknown>} */ (origem);
    const blob = /** @type {Blob} */ (rec.blob);
    const nome = typeof rec.nome === 'string' && rec.nome.trim() ? rec.nome.trim() : nomeFallback;
    const mimeType = typeof rec.mimeType === 'string' && rec.mimeType.trim()
        ? rec.mimeType.trim()
        : (blob?.type || mimeFallback);
    const tamanhoBytes = typeof rec.tamanhoBytes === 'number' && Number.isFinite(rec.tamanhoBytes)
        ? rec.tamanhoBytes
        : (typeof blob?.size === 'number' ? blob.size : 0);
    const nomesConhecidos = Array.isArray(rec.nomesConhecidos) && rec.nomesConhecidos.length > 0
        ? rec.nomesConhecidos.filter((n) => typeof n === 'string' && n.trim().length > 0)
        : [nome];

    return {
        hash,
        blob,
        tamanhoBytes,
        nome,
        mimeType,
        nomesConhecidos: nomesConhecidos.length > 0 ? [...new Set(nomesConhecidos)] : [nome],
        criadaEm: typeof rec.criadaEm === 'string' && rec.criadaEm.trim() ? rec.criadaEm : salvaEm,
        salvaEm,
        metadadosDeclarados: rec.metadadosDeclarados ? clonarRegistro(/** @type {any} */ (rec.metadadosDeclarados)) : null,
        metadadosVerificados: rec.metadadosVerificados ? clonarRegistro(/** @type {any} */ (rec.metadadosVerificados)) : null,
        limitacao: rec.limitacao ? clonarRegistro(/** @type {any} */ (rec.limitacao)) : null,
        origem: rec.origem ? clonarRegistro(/** @type {any} */ (rec.origem)) : null,
    };
}

/**
 * Busca uma entrada em `blobsPorHash` (Map ou Record).
 * @param {Map<string, EntradaBlobPorHash> | Record<string, EntradaBlobPorHash> | null | undefined} blobsPorHash
 * @param {string} hash
 * @returns {EntradaBlobPorHash | null}
 */
function buscarBlobPorHash(blobsPorHash, hash) {
    if (!blobsPorHash) return null;
    if (blobsPorHash instanceof Map) {
        return blobsPorHash.get(hash) ?? null;
    }
    if (typeof blobsPorHash === 'object' && Object.prototype.hasOwnProperty.call(blobsPorHash, hash)) {
        return blobsPorHash[hash] ?? null;
    }
    return null;
}

/**
 * Cria o repositório transacional do Studio (`jukebox-studio-v1`).
 *
 * - Blobs de mídia são preparados e gravados ANTES da transação de revisão (nunca há hashing/leitura dentro da transação).
 * - O salvamento compara `ponteiroAtual?.revision ?? 0` com `revisaoEsperada` e grava revisão + ponteiro na MESMA transação `readwrite`.
 * - Só confirma sucesso após `tx.oncomplete`; aborto ou quota preservam o ponteiro e a revisão anterior intactos.
 * - Conserva revisões anteriores para recuperação (ST04c).
 * - Nunca guarda blobs em `localStorage`.
 *
 * @param {OpcoesRepositorioStudio} [opcoes={}]
 */
export function criarRepositorioStudio(opcoes = {}) {
    const agora = typeof opcoes.agora === 'function' ? opcoes.agora : () => new Date().toISOString();
    const broadcastChannel = opcoes.broadcastChannel ?? null;
    const registroMidiasPadrao = opcoes.registroMidias ?? null;

    /** @type {ArmazenamentoRepositorio} */
    const backend = opcoes.armazenamento ?? criarBackendIndexedDB({
        indexedDB: opcoes.indexedDB,
        nomeBanco: opcoes.nomeBanco,
        versaoBanco: opcoes.versaoBanco,
    });

    let operacoesAtivas = 0;
    let limpezaEmAndamento = false;

    /**
     * Executa uma operação mutável contabilizando concorrência ativa para adiar limpezas seguras.
     * @template T
     * @param {() => Promise<T>} fn
     * @returns {Promise<T>}
     */
    async function comOperacaoAtiva(fn) {
        operacoesAtivas += 1;
        try {
            return await fn();
        } finally {
            operacoesAtivas -= 1;
        }
    }

    /**
     * Abre o banco garantindo os 5 object stores sem apagar dados existentes.
     */
    async function abrirBanco() {
        return backend.abrirBanco();
    }

    /**
     * Persiste (ou atualiza) uma entrada de mídia no store `media` pelo hash.
     * @param {{
     *   hash: string,
     *   blob: Blob,
     *   tamanhoBytes?: number,
     *   nome?: string,
     *   mimeType?: string,
     *   nomesConhecidos?: string[],
     *   criadaEm?: string,
     *   metadadosDeclarados?: import('./recursos.mjs').MetadadosTempoAudio | null,
     *   metadadosVerificados?: import('./midias.js').MetadadosVerificadosMidia | null,
     *   limitacao?: import('./midias.js').LimitacaoMidia | null,
     *   origem?: Record<string, unknown> | null,
     * }} entrada
     * @param {{ signal?: AbortSignal }} [opcoesMidia={}]
     * @returns {Promise<RegistroMidiaRepositorio>}
     */
    async function salvarMidia(entrada, opcoesMidia = {}) {
        verificarAborto(opcoesMidia.signal);
        if (!entrada || typeof entrada.hash !== 'string' || !entrada.hash.trim() || !entrada.blob) {
            throw new ErroRepositorioStudio(
                CODIGOS_ERRO_REPOSITORIO.ENTRADA_INVALIDA,
                'Entrada de mídia requer hash não vazio e Blob válido.'
            );
        }

        const registro = normalizarEntradaMidiaParaStore(entrada.hash.trim(), entrada, {
            nomeFallback: entrada.nome || 'midia',
            mimeFallback: entrada.mimeType || 'application/octet-stream',
            agora,
        });

        await backend.executarTransacao([STORES_STUDIO.MEDIA], 'readwrite', async (tx) => {
            await tx.put(STORES_STUDIO.MEDIA, registro);
        });

        return clonarRegistro(registro);
    }

    /**
     * Obtém uma entrada de mídia persistida pelo hash.
     * @param {string} hash
     * @returns {Promise<RegistroMidiaRepositorio | null>}
     */
    async function obterMidia(hash) {
        if (typeof hash !== 'string' || !hash.trim()) return null;
        const encontrado = await backend.executarTransacao([STORES_STUDIO.MEDIA], 'readonly', (tx) =>
            tx.get(STORES_STUDIO.MEDIA, hash)
        );
        return encontrado ? clonarRegistro(/** @type {RegistroMidiaRepositorio} */ (encontrado)) : null;
    }

    /**
     * Lista todas as mídias persistidas no store `media`.
     * @returns {Promise<RegistroMidiaRepositorio[]>}
     */
    async function listarMidias() {
        const lista = await backend.executarTransacao([STORES_STUDIO.MEDIA], 'readonly', (tx) =>
            tx.getAll(STORES_STUDIO.MEDIA)
        );
        return /** @type {RegistroMidiaRepositorio[]} */ (lista).map((item) => clonarRegistro(item));
    }

    /**
     * Remove uma mídia do store `media` pelo hash (usado pela limpeza segura em ST04c).
     * @param {string} hash
     * @returns {Promise<void>}
     */
    async function removerMidia(hash) {
        if (typeof hash !== 'string' || !hash.trim()) return;
        await backend.executarTransacao([STORES_STUDIO.MEDIA], 'readwrite', async (tx) => {
            await tx.delete(STORES_STUDIO.MEDIA, hash);
        });
    }

    /**
     * Persiste um derivado reconstruível no store `derived`.
     * @param {RegistroDerivadoRepositorio} entrada
     * @param {{ signal?: AbortSignal }} [opcoesDerivado={}]
     * @returns {Promise<RegistroDerivadoRepositorio>}
     */
    async function salvarDerivado(entrada, opcoesDerivado = {}) {
        verificarAborto(opcoesDerivado.signal);
        if (
            !entrada ||
            typeof entrada.key !== 'string' ||
            !entrada.key.trim() ||
            typeof entrada.hash !== 'string' ||
            !entrada.hash.trim()
        ) {
            throw new ErroRepositorioStudio(
                CODIGOS_ERRO_REPOSITORIO.ENTRADA_INVALIDA,
                'Derivado requer key e hash não vazios.'
            );
        }

        /** @type {RegistroDerivadoRepositorio} */
        const registro = {
            ...clonarRegistro(entrada),
            key: entrada.key.trim(),
            hash: entrada.hash.trim(),
            updatedAt: entrada.updatedAt ?? agora(),
        };

        await backend.executarTransacao([STORES_STUDIO.DERIVED], 'readwrite', async (tx) => {
            await tx.put(STORES_STUDIO.DERIVED, registro);
        });

        return clonarRegistro(registro);
    }

    /**
     * Obtém um derivado reconstruível pela chave.
     * @param {string} chave
     * @returns {Promise<RegistroDerivadoRepositorio | null>}
     */
    async function obterDerivado(chave) {
        if (typeof chave !== 'string' || !chave.trim()) return null;
        const encontrado = await backend.executarTransacao([STORES_STUDIO.DERIVED], 'readonly', (tx) =>
            tx.get(STORES_STUDIO.DERIVED, chave)
        );
        return encontrado ? clonarRegistro(/** @type {RegistroDerivadoRepositorio} */ (encontrado)) : null;
    }

    /**
     * Lista derivados reconstruíveis (todos ou filtrados por hash via índice `por_hash`).
     * @param {string | null} [hash=null]
     * @returns {Promise<RegistroDerivadoRepositorio[]>}
     */
    async function listarDerivados(hash = null) {
        const lista = await backend.executarTransacao([STORES_STUDIO.DERIVED], 'readonly', (tx) => {
            if (typeof hash === 'string' && hash.trim()) {
                return tx.getAllByIndex(STORES_STUDIO.DERIVED, INDICES_STUDIO.DERIVADOS_POR_HASH, hash);
            }
            return tx.getAll(STORES_STUDIO.DERIVED);
        });
        return /** @type {RegistroDerivadoRepositorio[]} */ (lista).map((item) => clonarRegistro(item));
    }

    /**
     * Remove um derivado reconstruível pela chave.
     * @param {string} chave
     * @returns {Promise<void>}
     */
    async function removerDerivado(chave) {
        if (typeof chave !== 'string' || !chave.trim()) return;
        await backend.executarTransacao([STORES_STUDIO.DERIVED], 'readwrite', async (tx) => {
            await tx.delete(STORES_STUDIO.DERIVED, chave);
        });
    }

    /**
     * Persiste uma publicação independente no store `publications`.
     * @param {RegistroPublicacaoRepositorio} entrada
     * @param {{ signal?: AbortSignal }} [opcoesPub={}]
     * @returns {Promise<RegistroPublicacaoRepositorio>}
     */
    async function salvarPublicacao(entrada, opcoesPub = {}) {
        verificarAborto(opcoesPub.signal);
        if (!entrada || typeof entrada.id !== 'string' || !entrada.id.trim()) {
            throw new ErroRepositorioStudio(
                CODIGOS_ERRO_REPOSITORIO.ENTRADA_INVALIDA,
                'Publicação requer id não vazio.'
            );
        }

        /** @type {RegistroPublicacaoRepositorio} */
        const registro = {
            ...clonarRegistro(entrada),
            id: entrada.id.trim(),
            criadaEm: entrada.criadaEm ?? agora(),
        };

        await backend.executarTransacao([STORES_STUDIO.PUBLICATIONS], 'readwrite', async (tx) => {
            await tx.put(STORES_STUDIO.PUBLICATIONS, registro);
        });

        return clonarRegistro(registro);
    }

    /**
     * Cria um registro em `publications` somente se o ID ainda não existir (versões imutáveis).
     * Verificação e escrita ocorrem na mesma transação; um registro existente nunca é sobrescrito.
     * @param {RegistroPublicacaoRepositorio} entrada
     * @param {{ signal?: AbortSignal }} [opcoesPub={}]
     * @returns {Promise<RegistroPublicacaoRepositorio>}
     */
    async function criarPublicacaoImutavel(entrada, opcoesPub = {}) {
        verificarAborto(opcoesPub.signal);
        if (!entrada || typeof entrada.id !== 'string' || !entrada.id.trim()) {
            throw new ErroRepositorioStudio(
                CODIGOS_ERRO_REPOSITORIO.ENTRADA_INVALIDA,
                'Publicação requer id não vazio.'
            );
        }
        /** @type {RegistroPublicacaoRepositorio} */
        const registro = {
            ...clonarRegistro(entrada),
            id: entrada.id.trim(),
            criadaEm: entrada.criadaEm ?? agora(),
        };
        await backend.executarTransacao([STORES_STUDIO.PUBLICATIONS], 'readwrite', async (tx) => {
            const existente = await tx.get(STORES_STUDIO.PUBLICATIONS, registro.id);
            if (existente) {
                throw new ErroRepositorioStudio(
                    CODIGOS_ERRO_REPOSITORIO.REGISTRO_EXISTENTE,
                    `Já existe um registro de publicação com id "${registro.id}".`
                );
            }
            await tx.put(STORES_STUDIO.PUBLICATIONS, registro);
        });
        return clonarRegistro(registro);
    }

    /**
     * Lê-modifica-escreve atômico de um registro de `publications` (ex.: transição de estado de integração).
     * O atualizador recebe uma cópia do registro atual (ou `null`) e devolve o novo registro, ou `null` para
     * não escrever nada.
     * @param {string} id
     * @param {(atual: RegistroPublicacaoRepositorio | null) => RegistroPublicacaoRepositorio | null} atualizador
     * @param {{ signal?: AbortSignal }} [opcoesPub={}]
     * @returns {Promise<{ registro: RegistroPublicacaoRepositorio | null, alterado: boolean }>}
     */
    async function atualizarPublicacao(id, atualizador, opcoesPub = {}) {
        verificarAborto(opcoesPub.signal);
        if (typeof id !== 'string' || !id.trim()) {
            throw new ErroRepositorioStudio(CODIGOS_ERRO_REPOSITORIO.ENTRADA_INVALIDA, 'Publicação requer id não vazio.');
        }
        return backend.executarTransacao([STORES_STUDIO.PUBLICATIONS], 'readwrite', async (tx) => {
            const atual = /** @type {RegistroPublicacaoRepositorio | undefined} */ (await tx.get(STORES_STUDIO.PUBLICATIONS, id));
            const proximo = atualizador(atual ? clonarRegistro(atual) : null);
            if (!proximo) {
                return { registro: atual ? clonarRegistro(atual) : null, alterado: false };
            }
            const gravar = { ...clonarRegistro(proximo), id };
            await tx.put(STORES_STUDIO.PUBLICATIONS, gravar);
            return { registro: clonarRegistro(gravar), alterado: true };
        });
    }

    /**
     * Obtém uma publicação pelo ID.
     * @param {string} id
     * @returns {Promise<RegistroPublicacaoRepositorio | null>}
     */
    async function obterPublicacao(id) {
        if (typeof id !== 'string' || !id.trim()) return null;
        const encontrado = await backend.executarTransacao([STORES_STUDIO.PUBLICATIONS], 'readonly', (tx) =>
            tx.get(STORES_STUDIO.PUBLICATIONS, id)
        );
        return encontrado ? clonarRegistro(/** @type {RegistroPublicacaoRepositorio} */ (encontrado)) : null;
    }

    /**
     * Lista todas as publicações persistidas no store `publications`.
     * @returns {Promise<RegistroPublicacaoRepositorio[]>}
     */
    async function listarPublicacoes() {
        const lista = await backend.executarTransacao([STORES_STUDIO.PUBLICATIONS], 'readonly', (tx) =>
            tx.getAll(STORES_STUDIO.PUBLICATIONS)
        );
        return /** @type {RegistroPublicacaoRepositorio[]} */ (lista).map((item) => clonarRegistro(item));
    }

    /**
     * Prepara e persiste blobs de mídia necessários ANTES da transação de revisão.
     * Nunca abre nem mantém a transação de projeto/revisão durante leitura ou preparação de mídia.
     * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
     * @param {{
     *   blobsPorHash?: Map<string, EntradaBlobPorHash> | Record<string, EntradaBlobPorHash> | null,
     *   registroMidias?: RegistroMidiasCompat | null,
     *   signal?: AbortSignal,
     * }} opcoesPrep
     * @returns {Promise<{ preparados: string[], jaPersistidos: string[], ausentes: string[] }>}
     */
    async function prepararMidiasAntesDaTransacao(projeto, opcoesPrep) {
        const signal = opcoesPrep.signal;
        const registroAtivo = opcoesPrep.registroMidias ?? registroMidiasPadrao;
        /** @type {string[]} */
        const preparados = [];
        /** @type {string[]} */
        const jaPersistidos = [];
        /** @type {string[]} */
        const ausentes = [];
        /** @type {Set<string>} */
        const hashesVistos = new Set();

        for (const fonte of projeto.sources) {
            verificarAborto(signal);
            const hash = fonte.hash;
            if (!hash || hashesVistos.has(hash)) continue;
            hashesVistos.add(hash);

            const jaExiste = await obterMidia(hash);
            verificarAborto(signal);
            if (jaExiste) {
                jaPersistidos.push(hash);
                continue;
            }

            const candidatoExplicito = buscarBlobPorHash(opcoesPrep.blobsPorHash, hash);
            if (candidatoExplicito) {
                const entradaStore = normalizarEntradaMidiaParaStore(hash, candidatoExplicito, {
                    nomeFallback: fonte.name || 'midia',
                    mimeFallback: fonte.mimeType || 'application/octet-stream',
                    agora,
                });
                await salvarMidia(entradaStore, { signal });
                preparados.push(hash);
                continue;
            }

            if (registroAtivo && typeof registroAtivo.obterPorHash === 'function') {
                const emMemoria = registroAtivo.obterPorHash(hash);
                if (emMemoria && emMemoria.blob) {
                    const persistivel = criarEntradaMidiaPersistida(emMemoria);
                    await salvarMidia(persistivel, { signal });
                    preparados.push(hash);
                    continue;
                }
            }

            ausentes.push(hash);
        }

        return { preparados, jaPersistidos, ausentes };
    }

    /**
     * Salva uma nova revisão do projeto atomicamente:
     * 1. Valida o documento e prepara/grava blobs necessários ANTES da transação de revisão.
     * 2. Abre UMA transação `readwrite` em `['projects', 'revisions']`.
     * 3. Compara `ponteiroAtual?.revision ?? 0` com `revisaoEsperada`; divergência aborta com `CONFLITO_REVISAO`.
     * 4. Incrementa revisão, grava em `revisions` e atualiza o ponteiro em `projects` na mesma transação.
     * 5. Só resolve após `tx.oncomplete`, conservando revisões anteriores íntegras.
     *
     * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
     * @param {number} revisaoEsperada
     * @param {{
     *   blobsPorHash?: Map<string, EntradaBlobPorHash> | Record<string, EntradaBlobPorHash> | null,
     *   registroMidias?: RegistroMidiasCompat | null,
     *   signal?: AbortSignal,
     * }} [opcoesSalvar={}]
     * @returns {Promise<ResultadoSalvamentoProjeto>}
     */
    async function salvar(projeto, revisaoEsperada, opcoesSalvar = {}) {
        return comOperacaoAtiva(async () => {
        const signal = opcoesSalvar.signal;
        verificarAborto(signal);

        if (!ehInteiroSeguro(revisaoEsperada) || revisaoEsperada < 0) {
            throw new ErroRepositorioStudio(
                CODIGOS_ERRO_REPOSITORIO.REVISAO_ESPERADA_INVALIDA,
                'revisaoEsperada deve ser um inteiro seguro maior ou igual a 0.'
            );
        }

        const validacao = validarProjeto(projeto);
        if (!validacao.valido) {
            throw new ErroRepositorioStudio(
                CODIGOS_ERRO_REPOSITORIO.PROJETO_INVALIDO,
                'Não é possível salvar um documento de projeto inválido.',
                { detalhes: { problemas: validacao.problemas } }
            );
        }

        // Passo 1: preparar e gravar blobs de mídia ANTES da transação de revisão.
        // Se a transação de revisão falhar depois, um blob sem referência nunca conta como projeto salvo.
        const midiasPreparadas = await prepararMidiasAntesDaTransacao(projeto, {
            blobsPorHash: opcoesSalvar.blobsPorHash,
            registroMidias: opcoesSalvar.registroMidias,
            signal,
        });

        verificarAborto(signal);

        // Passo 2: transação atômica única sobre `projects` e `revisions`.
        const resultado = await backend.executarTransacao(
            [STORES_STUDIO.PROJECTS, STORES_STUDIO.REVISIONS],
            'readwrite',
            async (tx) => {
                const ponteiroAtual = /** @type {PonteiroProjeto | undefined} */ (
                    await tx.get(STORES_STUDIO.PROJECTS, projeto.id)
                );
                const revisaoAtual = ponteiroAtual ? ponteiroAtual.revision : 0;

                if (revisaoAtual !== revisaoEsperada) {
                    tx.abort();
                    throw new ErroRepositorioStudio(
                        CODIGOS_ERRO_REPOSITORIO.CONFLITO_REVISAO,
                        `Conflito de revisão ao salvar "${projeto.id}": esperada ${revisaoEsperada}, atual ${revisaoAtual}.`,
                        {
                            detalhes: {
                                projectId: projeto.id,
                                revisaoAtual,
                                revisaoEsperada,
                            },
                        }
                    );
                }

                const novaRevisao = revisaoEsperada + 1;
                const salvoEm = agora();

                /** @type {import('./projeto.mjs').ProjetoStudioV1} */
                const projetoPersistido = {
                    ...clonarProjeto(projeto),
                    revision: novaRevisao,
                    updatedAt: salvoEm,
                };

                /** @type {RegistroRevisaoProjeto} */
                const registroRevisao = {
                    projectId: projeto.id,
                    revision: novaRevisao,
                    savedAt: salvoEm,
                    projeto: projetoPersistido,
                };

                /** @type {PonteiroProjeto} */
                const novoPonteiro = {
                    id: projeto.id,
                    name: projetoPersistido.name,
                    revision: novaRevisao,
                    schemaVersion: projetoPersistido.schemaVersion,
                    sampleRate: projetoPersistido.sampleRate,
                    createdAt: projetoPersistido.createdAt,
                    updatedAt: salvoEm,
                    savedAt: salvoEm,
                    sourceHashes: [...new Set(projetoPersistido.sources.map((fonte) => fonte.hash))],
                };

                await tx.put(STORES_STUDIO.REVISIONS, registroRevisao);
                await tx.put(STORES_STUDIO.PROJECTS, novoPonteiro);

                return {
                    projeto: projetoPersistido,
                    ponteiro: novoPonteiro,
                    revisao: novaRevisao,
                };
            }
        );

        // Passo 3: notificação meramente informativa após commit confirmado.
        if (broadcastChannel && typeof broadcastChannel.postMessage === 'function') {
            try {
                broadcastChannel.postMessage({
                    tipo: 'revisao-salva',
                    projectId: resultado.ponteiro.id,
                    revision: resultado.revisao,
                    savedAt: resultado.ponteiro.savedAt,
                });
            } catch {
                // Falha no canal informativo nunca invalida uma gravação já confirmada
            }
        }

        return {
            projeto: clonarProjeto(resultado.projeto),
            ponteiro: clonarRegistro(resultado.ponteiro),
            revisao: resultado.revisao,
            midiasPreparadas,
        };
        });
    }

    /**
     * Abre a revisão atual (ou uma revisão específica) de um projeto persistido.
     * @param {string} id
     * @param {{ revisao?: number }} [opcoesAbrir={}]
     * @returns {Promise<ResultadoAberturaProjeto | null>}
     */
    async function abrir(id, opcoesAbrir = {}) {
        if (typeof id !== 'string' || !id.trim()) return null;

        return backend.executarTransacao(
            [STORES_STUDIO.PROJECTS, STORES_STUDIO.REVISIONS],
            'readonly',
            async (tx) => {
                const ponteiro = /** @type {PonteiroProjeto | undefined} */ (
                    await tx.get(STORES_STUDIO.PROJECTS, id)
                );
                if (!ponteiro) return null;

                const revisaoAlvo = opcoesAbrir.revisao !== undefined ? opcoesAbrir.revisao : ponteiro.revision;
                if (!ehInteiroSeguro(revisaoAlvo) || revisaoAlvo < 1) return null;

                const registroRevisao = /** @type {RegistroRevisaoProjeto | undefined} */ (
                    await tx.get(STORES_STUDIO.REVISIONS, [id, revisaoAlvo])
                );
                if (!registroRevisao) return null;

                return {
                    projeto: clonarProjeto(registroRevisao.projeto),
                    ponteiro: clonarRegistro(ponteiro),
                    revisao: registroRevisao.revision,
                    savedAt: registroRevisao.savedAt,
                };
            }
        );
    }

    /**
     * Lista os ponteiros dos projetos persistidos (ordenados do mais recente ao mais antigo).
     * @returns {Promise<PonteiroProjeto[]>}
     */
    async function listar() {
        const ponteiros = /** @type {PonteiroProjeto[]} */ (
            await backend.executarTransacao([STORES_STUDIO.PROJECTS], 'readonly', (tx) =>
                tx.getAll(STORES_STUDIO.PROJECTS)
            )
        );

        return ponteiros
            .map((item) => clonarRegistro(item))
            .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    }

    /**
     * Lista todas as revisões conservadas de um projeto em ordem crescente de revisão.
     * @param {string} projectId
     * @returns {Promise<RegistroRevisaoProjeto[]>}
     */
    async function listarRevisoes(projectId) {
        if (typeof projectId !== 'string' || !projectId.trim()) return [];

        const revisoes = /** @type {RegistroRevisaoProjeto[]} */ (
            await backend.executarTransacao([STORES_STUDIO.REVISIONS], 'readonly', (tx) =>
                tx.getAllByIndex(STORES_STUDIO.REVISIONS, INDICES_STUDIO.REVISOES_POR_PROJETO, projectId)
            )
        );

        return revisoes
            .map((item) => clonarRegistro(item))
            .sort((a, b) => a.revision - b.revision);
    }

    /**
     * Exclui um projeto e suas revisões sem apagar publicações (não existe exclusão em cascata de publicações).
     * @param {string} projectId
     * @returns {Promise<boolean>}
     */
    async function excluirProjeto(projectId) {
        if (typeof projectId !== 'string' || !projectId.trim()) return false;

        return comOperacaoAtiva(() => backend.executarTransacao(
            [STORES_STUDIO.PROJECTS, STORES_STUDIO.REVISIONS],
            'readwrite',
            async (tx) => {
                const ponteiro = await tx.get(STORES_STUDIO.PROJECTS, projectId);
                const revisoes = /** @type {RegistroRevisaoProjeto[]} */ (
                    await tx.getAllByIndex(STORES_STUDIO.REVISIONS, INDICES_STUDIO.REVISOES_POR_PROJETO, projectId)
                );

                if (!ponteiro && revisoes.length === 0) {
                    return false;
                }

                for (const rev of revisoes) {
                    await tx.delete(STORES_STUDIO.REVISIONS, [rev.projectId, rev.revision]);
                }
                await tx.delete(STORES_STUDIO.PROJECTS, projectId);
                return true;
            }
        ));
    }

    /**
     * Recupera uma revisão anterior conservada gravando-a como uma NOVA revisão (`revisaoEsperada + 1`),
     * preservando integralmente o histórico e todas as revisões intermediárias.
     * @param {string} projectId
     * @param {number} revisaoAlvo
     * @param {{
     *   revisaoEsperada?: number,
     *   blobsPorHash?: Map<string, EntradaBlobPorHash> | Record<string, EntradaBlobPorHash> | null,
     *   registroMidias?: RegistroMidiasCompat | null,
     *   signal?: AbortSignal,
     * }} [opcoesRec={}]
     * @returns {Promise<ResultadoSalvamentoProjeto & { revisaoOrigem: number }>}
     */
    async function recuperarRevisaoAnterior(projectId, revisaoAlvo, opcoesRec = {}) {
        verificarAborto(opcoesRec.signal);
        if (!ehInteiroSeguro(revisaoAlvo) || revisaoAlvo < 1) {
            throw new ErroRepositorioStudio(
                CODIGOS_ERRO_REPOSITORIO.ENTRADA_INVALIDA,
                'revisaoAlvo deve ser um inteiro seguro maior ou igual a 1.'
            );
        }

        const encontrada = await abrir(projectId, { revisao: revisaoAlvo });
        if (!encontrada) {
            throw new ErroRepositorioStudio(
                CODIGOS_ERRO_REPOSITORIO.ENTRADA_INVALIDA,
                `Revisão ${revisaoAlvo} do projeto "${projectId}" não encontrada para recuperação.`
            );
        }

        const revisaoEsperada = opcoesRec.revisaoEsperada !== undefined
            ? opcoesRec.revisaoEsperada
            : encontrada.ponteiro.revision;

        const resultado = await salvar(encontrada.projeto, revisaoEsperada, {
            blobsPorHash: opcoesRec.blobsPorHash,
            registroMidias: opcoesRec.registroMidias,
            signal: opcoesRec.signal,
        });

        return {
            ...resultado,
            revisaoOrigem: revisaoAlvo,
        };
    }

    /**
     * Limpeza segura de derivados reconstruíveis e mídias sem referência.
     * - Percorre TODAS as revisões conservadas, TODOS os ponteiros de projetos, TODAS as publicações
     *   (incluindo mídias referenciadas por publicações após exclusão do projeto) e `hashesAtivosEmAbas`.
     * - Se houver operação concorrente ativa (`operacoesAtivas > 0`, `limpezaEmAndamento` ou `operacaoConcorrenteAtiva`),
     *   adia a limpeza sem apagar nenhum dado.
     *
     * @param {{
     *   hashesAtivosEmAbas?: Iterable<string> | null,
     *   operacaoConcorrenteAtiva?: boolean,
     *   limparTodosDerivados?: boolean,
     *   signal?: AbortSignal,
     * }} [opcoesLimpeza={}]
     * @returns {Promise<{
     *   adiada: boolean,
     *   motivo: string | null,
     *   midiasRemovidas: string[],
     *   derivadosRemovidos: string[],
     *   hashesProtegidos: string[],
     * }>}
     */
    async function limparOrfaosSeguros(opcoesLimpeza = {}) {
        verificarAborto(opcoesLimpeza.signal);

        if (opcoesLimpeza.operacaoConcorrenteAtiva || operacoesAtivas > 0 || limpezaEmAndamento) {
            return {
                adiada: true,
                motivo: 'OPERACAO_CONCORRENTE_ATIVA',
                midiasRemovidas: [],
                derivadosRemovidos: [],
                hashesProtegidos: [],
            };
        }

        limpezaEmAndamento = true;
        try {
            const limparTodosDerivados = Boolean(opcoesLimpeza.limparTodosDerivados);

            return await backend.executarTransacao(
                [
                    STORES_STUDIO.PROJECTS,
                    STORES_STUDIO.REVISIONS,
                    STORES_STUDIO.MEDIA,
                    STORES_STUDIO.DERIVED,
                    STORES_STUDIO.PUBLICATIONS,
                ],
                'readwrite',
                async (tx) => {
                    /** @type {Set<string>} */
                    const hashesProtegidos = new Set();

                    const adicionarHash = (/** @type {unknown} */ valor) => {
                        if (typeof valor === 'string' && valor.trim()) {
                            hashesProtegidos.add(valor.trim());
                        }
                    };

                    // 1. Ponteiros de projetos ativos
                    const ponteiros = /** @type {PonteiroProjeto[]} */ (await tx.getAll(STORES_STUDIO.PROJECTS));
                    for (const ptr of ponteiros) {
                        if (Array.isArray(ptr.sourceHashes)) {
                            for (const h of ptr.sourceHashes) adicionarHash(h);
                        }
                    }

                    // 2. Todas as revisões conservadas de todos os projetos
                    const revisoes = /** @type {RegistroRevisaoProjeto[]} */ (await tx.getAll(STORES_STUDIO.REVISIONS));
                    for (const rev of revisoes) {
                        if (Array.isArray(rev.projeto?.sources)) {
                            for (const fonte of rev.projeto.sources) {
                                adicionarHash(fonte?.hash);
                            }
                        }
                    }

                    // 3. Todas as publicações independentes (mesmo após exclusão do projeto)
                    const publicacoes = /** @type {RegistroPublicacaoRepositorio[]} */ (
                        await tx.getAll(STORES_STUDIO.PUBLICATIONS)
                    );
                    for (const pub of publicacoes) {
                        adicionarHash(pub.hash);
                        const pubRec = /** @type {Record<string, unknown>} */ (pub);
                        if (Array.isArray(pubRec.sourceHashes)) {
                            for (const h of pubRec.sourceHashes) adicionarHash(h);
                        }
                        if (pub.manifesto && typeof pub.manifesto === 'object') {
                            adicionarHash(pub.manifesto.hash);
                            if (Array.isArray(pub.manifesto.sourceHashes)) {
                                for (const h of pub.manifesto.sourceHashes) adicionarHash(h);
                            }
                        }
                    }

                    // 4. Hashes ativos em outras abas / sessões abertas
                    if (opcoesLimpeza.hashesAtivosEmAbas) {
                        for (const h of opcoesLimpeza.hashesAtivosEmAbas) {
                            adicionarHash(h);
                        }
                    }

                    // 5. Derivados reconstruíveis
                    /** @type {string[]} */
                    const derivadosRemovidos = [];
                    const derivados = /** @type {RegistroDerivadoRepositorio[]} */ (
                        await tx.getAll(STORES_STUDIO.DERIVED)
                    );
                    for (const der of derivados) {
                        if (limparTodosDerivados || !hashesProtegidos.has(der.hash)) {
                            await tx.delete(STORES_STUDIO.DERIVED, der.key);
                            derivadosRemovidos.push(der.key);
                        }
                    }

                    // 6. Mídias sem nenhuma referência em projetos recuperáveis, publicações ou abas ativas
                    /** @type {string[]} */
                    const midiasRemovidas = [];
                    const midias = /** @type {RegistroMidiaRepositorio[]} */ (
                        await tx.getAll(STORES_STUDIO.MEDIA)
                    );
                    for (const midia of midias) {
                        if (!hashesProtegidos.has(midia.hash)) {
                            await tx.delete(STORES_STUDIO.MEDIA, midia.hash);
                            midiasRemovidas.push(midia.hash);
                        }
                    }

                    return {
                        adiada: false,
                        motivo: null,
                        midiasRemovidas,
                        derivadosRemovidos,
                        hashesProtegidos: [...hashesProtegidos],
                    };
                }
            );
        } finally {
            limpezaEmAndamento = false;
        }
    }

    /**
     * Indica se há alguma operação de escrita/exclusão ou limpeza em andamento.
     * @returns {boolean}
     */
    function possuiOperacaoAtiva() {
        return operacoesAtivas > 0 || limpezaEmAndamento;
    }

    /**
     * Fecha a conexão com o banco (idempotente).
     */
    function fechar() {
        backend.fechar();
    }

    return Object.freeze({
        abrirBanco,
        salvar,
        abrir,
        listar,
        listarRevisoes,
        excluirProjeto,
        recuperarRevisaoAnterior,
        limparOrfaosSeguros,
        possuiOperacaoAtiva,
        salvarMidia,
        obterMidia,
        listarMidias,
        removerMidia,
        salvarDerivado,
        obterDerivado,
        listarDerivados,
        removerDerivado,
        salvarPublicacao,
        criarPublicacaoImutavel,
        atualizarPublicacao,
        obterPublicacao,
        listarPublicacoes,
        fechar,
    });
}
