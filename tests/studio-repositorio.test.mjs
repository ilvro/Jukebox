// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    criarClipe,
    criarFonte,
    criarGeradorIdSequencial,
    criarPista,
    criarProjeto,
} from '../studio/projeto.mjs';
import { criarRegistroMidias } from '../studio/midias.js';
import {
    CODIGOS_ERRO_REPOSITORIO,
    ErroRepositorioStudio,
    INDICES_STUDIO,
    NOME_BANCO_STUDIO,
    STORES_STUDIO,
    VERSAO_BANCO_STUDIO,
    criarArmazenamentoMemoria,
    criarRepositorioStudio,
} from '../studio/repositorio.js';

/**
 * Cria um relógio determinístico que avança 1 segundo a cada chamada.
 */
function criarRelogioSequencial(inicioMs = Date.parse('2026-12-13T10:00:00.000Z')) {
    let atual = inicioMs;
    return () => {
        const iso = new Date(atual).toISOString();
        atual += 1000;
        return iso;
    };
}

/**
 * Cria um projeto válido de teste com 1 fonte, 1 pista e 1 clipe.
 */
function criarProjetoFixture(opcoes = {}) {
    const gerarId = criarGeradorIdSequencial(opcoes.sufixo ?? 'fx');
    const agora = () => '2026-12-13T09:00:00.000Z';
    const fonte = criarFonte(
        {
            id: opcoes.sourceId ?? 'src-1',
            hash: opcoes.hash ?? 'a'.repeat(64),
            name: opcoes.sourceName ?? 'tema.wav',
            mimeType: 'audio/wav',
            originalSampleRate: 48000,
            channels: 2,
            originalFrames: 96000,
            projectFrames: 96000,
        },
        { gerarId, agora }
    );
    const pista = criarPista({ id: 'trk-1', name: 'Principal' }, { gerarId, agora });
    const clipe = criarClipe(
        {
            id: 'clp-1',
            trackId: pista.id,
            sourceId: fonte.id,
            startFrame: 0,
            sourceOffsetFrame: 0,
            durationFrames: 48000,
        },
        { gerarId, agora }
    );
    return criarProjeto(
        {
            id: opcoes.id ?? 'prj-1',
            name: opcoes.name ?? 'Cena da Taverna',
            sources: [fonte],
            tracks: [pista],
            clips: [clipe],
        },
        { gerarId, agora }
    );
}

/**
 * Simulador mínimo da API `IDBFactory` para testar `abrirBanco` (`onupgradeneeded`, `onblocked`, `onerror`)
 * e `tx.oncomplete`/`tx.onabort` do backend real `criarBackendIndexedDB`.
 */
function criarIndexedDBSimulado(opcoes = {}) {
    /** @type {Map<string, { keyPath: string | string[], indexes: Map<string, string>, dados: Map<string, unknown> }>} */
    const stores = new Map();
    const chamadasOpen = [];
    let versaoAtual = opcoes.versaoInicial ?? 0;

    if (opcoes.storesPreExistentes) {
        for (const [nome, cfg] of Object.entries(opcoes.storesPreExistentes)) {
            stores.set(nome, {
                keyPath: cfg.keyPath,
                indexes: new Map(Object.entries(cfg.indexes ?? {})),
                dados: new Map(Object.entries(cfg.dados ?? {})),
            });
        }
    }

    function extrairChave(keyPath, valor) {
        if (Array.isArray(keyPath)) {
            return keyPath.map((k) => String(valor[k])).join('\u0000');
        }
        return String(valor[keyPath]);
    }

    function serializarChave(chave) {
        return Array.isArray(chave) ? chave.map((c) => String(c)).join('\u0000') : String(chave);
    }

    function criarObjetoDB() {
        let fechado = false;
        const db = {
            name: opcoes.nomeBanco ?? NOME_BANCO_STUDIO,
            version: versaoAtual,
            onversionchange: null,
            objectStoreNames: {
                contains(nome) {
                    return stores.has(nome);
                },
                get length() {
                    return stores.size;
                },
                [Symbol.iterator]() {
                    return stores.keys();
                },
            },
            createObjectStore(nome, opts = {}) {
                if (opcoes.falharCriarStore === nome) {
                    throw new Error(`Falha simulada ao criar store ${nome}`);
                }
                const storeData = {
                    keyPath: opts.keyPath,
                    indexes: new Map(),
                    dados: new Map(),
                };
                stores.set(nome, storeData);
                return {
                    indexNames: {
                        contains(idx) {
                            return storeData.indexes.has(idx);
                        },
                    },
                    createIndex(idxNome, keyPath) {
                        storeData.indexes.set(idxNome, keyPath);
                    },
                };
            },
            close() {
                fechado = true;
            },
            transaction(nomesStores, modo) {
                if (fechado) throw new Error('Banco fechado');
                /** @type {Map<string, Map<string, unknown>>} */
                const snapshots = new Map();
                if (modo === 'readwrite') {
                    for (const nome of nomesStores) {
                        const s = stores.get(nome);
                        if (s) snapshots.set(nome, new Map(s.dados));
                    }
                }

                let pendentes = 0;
                let encerrada = false;
                let abortada = false;
                let timerCommit = null;

                const restaurar = () => {
                    for (const [nome, snap] of snapshots.entries()) {
                        const s = stores.get(nome);
                        if (s) s.dados = snap;
                    }
                };

                const agendarCommitSeOciosa = () => {
                    if (encerrada || abortada || pendentes > 0) return;
                    clearTimeout(timerCommit);
                    timerCommit = setTimeout(() => {
                        if (encerrada || abortada || pendentes > 0) return;
                        encerrada = true;
                        tx.oncomplete?.({});
                    }, 0);
                };

                const tx = {
                    mode: modo,
                    error: null,
                    oncomplete: null,
                    onabort: null,
                    onerror: null,
                    abort() {
                        if (encerrada || abortada) return;
                        abortada = true;
                        encerrada = true;
                        clearTimeout(timerCommit);
                        restaurar();
                        queueMicrotask(() => {
                            tx.onabort?.({});
                        });
                    },
                    objectStore(nome) {
                        const s = stores.get(nome);
                        if (!s) throw new Error(`Store inexistente: ${nome}`);

                        const criarReq = (executar) => {
                            clearTimeout(timerCommit);
                            pendentes += 1;
                            const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                            queueMicrotask(() => {
                                pendentes -= 1;
                                if (abortada) return;
                                try {
                                    req.result = executar();
                                    req.onsuccess?.({ target: req });
                                    agendarCommitSeOciosa();
                                } catch (erro) {
                                    req.error = erro;
                                    tx.error = erro;
                                    req.onerror?.({ target: req });
                                    if (!abortada && !encerrada) {
                                        abortada = true;
                                        encerrada = true;
                                        restaurar();
                                        tx.onabort?.({ target: tx });
                                    }
                                }
                            });
                            return req;
                        };

                        return {
                            indexNames: {
                                contains(idx) {
                                    return s.indexes.has(idx);
                                },
                            },
                            createIndex(idxNome, keyPath) {
                                s.indexes.set(idxNome, keyPath);
                            },
                            get(chave) {
                                return criarReq(() => s.dados.get(serializarChave(chave)));
                            },
                            put(valor) {
                                return criarReq(() => {
                                    if (typeof opcoes.aoPut === 'function') {
                                        opcoes.aoPut({ store: nome, valor, tx });
                                    }
                                    if (abortada) return undefined;
                                    const k = extrairChave(s.keyPath, valor);
                                    s.dados.set(k, structuredClone(valor));
                                    return k;
                                });
                            },
                            delete(chave) {
                                return criarReq(() => {
                                    s.dados.delete(serializarChave(chave));
                                });
                            },
                            getAll() {
                                return criarReq(() => [...s.dados.values()].map((v) => structuredClone(v)));
                            },
                            index(idxNome) {
                                const campo = s.indexes.get(idxNome);
                                if (!campo) throw new Error(`Índice inexistente: ${idxNome}`);
                                return {
                                    getAll(valor) {
                                        return criarReq(() =>
                                            [...s.dados.values()]
                                                .filter((item) => item && item[campo] === valor)
                                                .map((v) => structuredClone(v))
                                        );
                                    },
                                };
                            },
                        };
                    },
                };

                return tx;
            },
        };
        return db;
    }

    const idbFactory = {
        open(nome, versao) {
            chamadasOpen.push({ nome, versao });
            const req = {
                result: null,
                error: null,
                transaction: null,
                onupgradeneeded: null,
                onblocked: null,
                onerror: null,
                onsuccess: null,
            };

            queueMicrotask(() => {
                if (opcoes.modoAbertura === 'blocked') {
                    req.onblocked?.({});
                    return;
                }
                if (opcoes.modoAbertura === 'error') {
                    req.error = opcoes.erroAbertura ?? new Error('Erro simulado na abertura');
                    req.onerror?.({});
                    return;
                }

                const db = criarObjetoDB();
                req.result = db;

                if (versao > versaoAtual) {
                    let upgradeAbortado = false;
                    const txUpgrade = {
                        error: null,
                        onabort: null,
                        onerror: null,
                        objectStore(nomeStore) {
                            const s = stores.get(nomeStore);
                            return {
                                indexNames: { contains: (idx) => s.indexes.has(idx) },
                                createIndex: (idx, kp) => s.indexes.set(idx, kp),
                            };
                        },
                        abort() {
                            upgradeAbortado = true;
                            txUpgrade.error = new Error('Upgrade abortado');
                            txUpgrade.onabort?.({});
                        },
                    };
                    req.transaction = txUpgrade;
                    try {
                        req.onupgradeneeded?.({ oldVersion: versaoAtual, newVersion: versao });
                    } catch (erro) {
                        upgradeAbortado = true;
                        req.error = erro;
                    }
                    if (upgradeAbortado) {
                        req.error = req.error ?? txUpgrade.error ?? new Error('Falha no upgrade');
                        req.onerror?.({});
                        return;
                    }
                    versaoAtual = versao;
                    db.version = versaoAtual;
                }

                req.onsuccess?.({});
            });

            return req;
        },
    };

    return { idbFactory, stores, chamadasOpen };
}

test('ST04a: salvar revisões 0 -> 1 -> 2 conserva revisão anterior íntegra e notifica BroadcastChannel após commit', async () => {
    const mensagensCanal = [];
    const canal = {
        postMessage(msg) {
            mensagensCanal.push(msg);
        },
    };
    const armazenamento = criarArmazenamentoMemoria();
    const repo = criarRepositorioStudio({
        armazenamento,
        agora: criarRelogioSequencial(),
        broadcastChannel: canal,
    });

    const projetoV0 = criarProjetoFixture({ id: 'prj-taverna', name: 'Taverna Inicial' });
    const salvo1 = await repo.salvar(projetoV0, 0);

    assert.equal(salvo1.revisao, 1);
    assert.equal(salvo1.projeto.revision, 1);
    assert.equal(salvo1.ponteiro.revision, 1);
    assert.equal(salvo1.ponteiro.name, 'Taverna Inicial');
    assert.equal(mensagensCanal.length, 1);
    assert.deepEqual(mensagensCanal[0], {
        tipo: 'revisao-salva',
        projectId: 'prj-taverna',
        revision: 1,
        savedAt: salvo1.ponteiro.savedAt,
    });

    const projetoEditado = {
        ...salvo1.projeto,
        name: 'Taverna Revisão 2',
    };
    const salvo2 = await repo.salvar(projetoEditado, 1);

    assert.equal(salvo2.revisao, 2);
    assert.equal(salvo2.projeto.revision, 2);
    assert.equal(salvo2.ponteiro.revision, 2);
    assert.equal(salvo2.ponteiro.name, 'Taverna Revisão 2');
    assert.equal(mensagensCanal.length, 2);

    // Abrir atual devolve revisão 2
    const abertoAtual = await repo.abrir('prj-taverna');
    assert.ok(abertoAtual);
    assert.equal(abertoAtual.revisao, 2);
    assert.equal(abertoAtual.projeto.name, 'Taverna Revisão 2');

    // Revisão 1 permanece íntegra e acessível
    const abertoRev1 = await repo.abrir('prj-taverna', { revisao: 1 });
    assert.ok(abertoRev1);
    assert.equal(abertoRev1.revisao, 1);
    assert.equal(abertoRev1.projeto.name, 'Taverna Inicial');

    const revisoes = await repo.listarRevisoes('prj-taverna');
    assert.deepEqual(
        revisoes.map((r) => ({ revision: r.revision, name: r.projeto.name })),
        [
            { revision: 1, name: 'Taverna Inicial' },
            { revision: 2, name: 'Taverna Revisão 2' },
        ]
    );
});

test('ST04a: abrir(id) e listar() retornam dados persistidos e null para projeto inexistente', async () => {
    const repo = criarRepositorioStudio({
        armazenamento: criarArmazenamentoMemoria(),
        agora: criarRelogioSequencial(),
    });

    assert.equal(await repo.abrir('nao-existe'), null);
    assert.deepEqual(await repo.listar(), []);

    const p1 = criarProjetoFixture({ id: 'prj-a', name: 'Projeto A' });
    const p2 = criarProjetoFixture({ id: 'prj-b', name: 'Projeto B' });

    await repo.salvar(p1, 0);
    await repo.salvar(p2, 0);

    const lista = await repo.listar();
    assert.equal(lista.length, 2);
    // Ordenado do mais recente ao mais antigo
    assert.deepEqual(
        lista.map((p) => p.id),
        ['prj-b', 'prj-a']
    );

    const abertoA = await repo.abrir('prj-a');
    assert.ok(abertoA);
    assert.equal(abertoA.projeto.id, 'prj-a');
    assert.equal(abertoA.ponteiro.revision, 1);
});

test('ST04a: conflito de revisão rejeita revisaoEsperada desatualizada sem sobrescrever', async () => {
    const repo = criarRepositorioStudio({
        armazenamento: criarArmazenamentoMemoria(),
        agora: criarRelogioSequencial(),
    });

    const p = criarProjetoFixture({ id: 'prj-conflito', name: 'V1' });
    await repo.salvar(p, 0);

    await assert.rejects(
        () => repo.salvar({ ...p, name: 'Tentativa obsoleta' }, 0),
        (erro) => {
            assert.ok(erro instanceof ErroRepositorioStudio);
            assert.equal(erro.codigo, CODIGOS_ERRO_REPOSITORIO.CONFLITO_REVISAO);
            assert.equal(erro.revisaoAtual, 1);
            assert.equal(erro.revisaoEsperada, 0);
            assert.equal(erro.detalhes?.revisaoAtual, 1);
            assert.equal(erro.detalhes?.revisaoEsperada, 0);
            return true;
        }
    );

    const atual = await repo.abrir('prj-conflito');
    assert.ok(atual);
    assert.equal(atual.revisao, 1);
    assert.equal(atual.projeto.name, 'V1');
});

test('ST04a: duas gravações concorrentes para a mesma revisaoEsperada permitem apenas uma vencedora', async () => {
    const repo = criarRepositorioStudio({
        armazenamento: criarArmazenamentoMemoria(),
        agora: criarRelogioSequencial(),
    });

    const base = criarProjetoFixture({ id: 'prj-corrida', name: 'Base' });
    const rev1 = await repo.salvar(base, 0);

    const abaA = { ...rev1.projeto, name: 'Edição Aba A' };
    const abaB = { ...rev1.projeto, name: 'Edição Aba B' };

    const resultados = await Promise.allSettled([
        repo.salvar(abaA, 1),
        repo.salvar(abaB, 1),
    ]);

    const cumpridas = resultados.filter((r) => r.status === 'fulfilled');
    const rejeitadas = resultados.filter((r) => r.status === 'rejected');

    assert.equal(cumpridas.length, 1);
    assert.equal(rejeitadas.length, 1);

    const erro = rejeitadas[0].reason;
    assert.ok(erro instanceof ErroRepositorioStudio);
    assert.equal(erro.codigo, CODIGOS_ERRO_REPOSITORIO.CONFLITO_REVISAO);
    assert.equal(erro.revisaoAtual, 2);
    assert.equal(erro.revisaoEsperada, 1);

    const final = await repo.abrir('prj-corrida');
    assert.ok(final);
    assert.equal(final.revisao, 2);
    assert.equal(final.projeto.name, cumpridas[0].value.projeto.name);
    assert.equal((await repo.listarRevisoes('prj-corrida')).length, 2);
});

test('ST04a: abort no meio da transação (entre revisions.put e projects.put) faz rollback atômico', async () => {
    let deveAbortarNaProximaEscritaDePonteiro = false;
    const armazenamento = criarArmazenamentoMemoria({
        aoExecutarOperacao({ store, operacao, tx }) {
            if (deveAbortarNaProximaEscritaDePonteiro && store === STORES_STUDIO.PROJECTS && operacao === 'put') {
                deveAbortarNaProximaEscritaDePonteiro = false;
                tx.abort();
            }
        },
    });
    const repo = criarRepositorioStudio({
        armazenamento,
        agora: criarRelogioSequencial(),
    });

    const p = criarProjetoFixture({ id: 'prj-atomico', name: 'Estável R1' });
    const r1 = await repo.salvar(p, 0);

    deveAbortarNaProximaEscritaDePonteiro = true;
    await assert.rejects(
        () => repo.salvar({ ...r1.projeto, name: 'R2 Abortada' }, 1),
        (erro) => {
            assert.ok(erro instanceof ErroRepositorioStudio);
            assert.equal(erro.codigo, CODIGOS_ERRO_REPOSITORIO.TRANSACAO_ABORTADA);
            return true;
        }
    );

    // Ponteiro e revisões continuam exatamente na revisão 1 (nem revisão 2 órfã ficou gravada!)
    const aberto = await repo.abrir('prj-atomico');
    assert.ok(aberto);
    assert.equal(aberto.revisao, 1);
    assert.equal(aberto.projeto.name, 'Estável R1');

    const revisoes = await repo.listarRevisoes('prj-atomico');
    assert.equal(revisoes.length, 1);
    assert.equal(revisoes[0].revision, 1);
});

test('ST04a: erro de quota (QuotaExceededError) rejeita com QUOTA_EXCEDIDA e preserva revisão anterior', async () => {
    let estourarQuota = false;
    const armazenamento = criarArmazenamentoMemoria({
        aoExecutarOperacao({ store, operacao }) {
            if (estourarQuota && store === STORES_STUDIO.REVISIONS && operacao === 'put') {
                const err = new Error('Quota exceeded');
                err.name = 'QuotaExceededError';
                throw err;
            }
        },
    });
    const repo = criarRepositorioStudio({
        armazenamento,
        agora: criarRelogioSequencial(),
    });

    const p = criarProjetoFixture({ id: 'prj-quota', name: 'Antes da Quota' });
    const r1 = await repo.salvar(p, 0);

    estourarQuota = true;
    await assert.rejects(
        () => repo.salvar({ ...r1.projeto, name: 'Sem espaço' }, 1),
        (erro) => {
            assert.ok(erro instanceof ErroRepositorioStudio);
            assert.equal(erro.codigo, CODIGOS_ERRO_REPOSITORIO.QUOTA_EXCEDIDA);
            return true;
        }
    );

    const preservado = await repo.abrir('prj-quota');
    assert.ok(preservado);
    assert.equal(preservado.revisao, 1);
    assert.equal(preservado.projeto.name, 'Antes da Quota');
    assert.equal((await repo.listarRevisoes('prj-quota')).length, 1);
});

test('ST04a: IndexedDB real cria exatamente os 5 stores e trata onblocked e falha de upgrade sem apagar dados', async () => {
    // 1. Criação dos 5 stores no banco `jukebox-studio-v1` (versão 1)
    const simOk = criarIndexedDBSimulado();
    const repoOk = criarRepositorioStudio({
        indexedDB: /** @type {any} */ (simOk.idbFactory),
        agora: criarRelogioSequencial(),
    });

    await repoOk.abrirBanco();
    assert.deepEqual(simOk.chamadasOpen, [{ nome: NOME_BANCO_STUDIO, versao: VERSAO_BANCO_STUDIO }]);
    assert.deepEqual(
        [...simOk.stores.keys()].sort(),
        [
            STORES_STUDIO.DERIVED,
            STORES_STUDIO.MEDIA,
            STORES_STUDIO.PROJECTS,
            STORES_STUDIO.PUBLICATIONS,
            STORES_STUDIO.REVISIONS,
        ]
    );
    assert.equal(
        simOk.stores.get(STORES_STUDIO.REVISIONS)?.indexes.get(INDICES_STUDIO.REVISOES_POR_PROJETO),
        'projectId'
    );
    assert.equal(
        simOk.stores.get(STORES_STUDIO.DERIVED)?.indexes.get(INDICES_STUDIO.DERIVADOS_POR_HASH),
        'hash'
    );

    // Salvar e reabrir via backend IndexedDB simulado
    const p = criarProjetoFixture({ id: 'prj-idb', name: 'Via IDB' });
    const salvo = await repoOk.salvar(p, 0);
    assert.equal(salvo.revisao, 1);
    const aberto = await repoOk.abrir('prj-idb');
    assert.equal(aberto?.projeto.name, 'Via IDB');
    repoOk.fechar();

    // 2. onblocked -> BANCO_BLOQUEADO sem apagar dados existentes
    const simBloqueado = criarIndexedDBSimulado({
        modoAbertura: 'blocked',
        storesPreExistentes: {
            projects: { keyPath: 'id', dados: { 'prj-1': { id: 'prj-1', revision: 3 } } },
        },
    });
    const repoBloqueado = criarRepositorioStudio({
        indexedDB: /** @type {any} */ (simBloqueado.idbFactory),
    });
    await assert.rejects(
        () => repoBloqueado.abrirBanco(),
        (erro) => erro instanceof ErroRepositorioStudio && erro.codigo === CODIGOS_ERRO_REPOSITORIO.BANCO_BLOQUEADO
    );
    assert.equal(simBloqueado.stores.get('projects')?.dados.size, 1);

    // 3. Falha durante onupgradeneeded -> FALHA_UPGRADE sem apagar dados existentes
    const simFalhaUpgrade = criarIndexedDBSimulado({
        versaoInicial: 0,
        falharCriarStore: STORES_STUDIO.DERIVED,
        storesPreExistentes: {
            projects: { keyPath: 'id', dados: { 'prj-keep': { id: 'prj-keep', revision: 2 } } },
        },
    });
    const repoFalhaUpgrade = criarRepositorioStudio({
        indexedDB: /** @type {any} */ (simFalhaUpgrade.idbFactory),
    });
    await assert.rejects(
        () => repoFalhaUpgrade.abrirBanco(),
        (erro) => erro instanceof ErroRepositorioStudio && erro.codigo === CODIGOS_ERRO_REPOSITORIO.FALHA_UPGRADE
    );
    assert.equal(simFalhaUpgrade.stores.get('projects')?.dados.get('prj-keep')?.revision, 2);

    // 4. Abort no meio da transação no backend IndexedDB real (entre revisions e projects)
    let abortarMidIdb = false;
    const simAbortIdb = criarIndexedDBSimulado({
        aoPut({ store, tx }) {
            if (abortarMidIdb && store === STORES_STUDIO.PROJECTS) {
                abortarMidIdb = false;
                tx.abort();
            }
        },
    });
    const repoAbortIdb = criarRepositorioStudio({
        indexedDB: /** @type {any} */ (simAbortIdb.idbFactory),
        agora: criarRelogioSequencial(),
    });
    const pIdb = criarProjetoFixture({ id: 'prj-idb-abort', name: 'R1' });
    const r1 = await repoAbortIdb.salvar(pIdb, 0);
    abortarMidIdb = true;
    await assert.rejects(
        () => repoAbortIdb.salvar({ ...r1.projeto, name: 'R2 Abort' }, 1),
        (erro) => erro instanceof ErroRepositorioStudio && erro.codigo === CODIGOS_ERRO_REPOSITORIO.TRANSACAO_ABORTADA
    );
    const aposAbort = await repoAbortIdb.abrir('prj-idb-abort');
    assert.equal(aposAbort?.revisao, 1);
    assert.equal(aposAbort?.projeto.name, 'R1');
    assert.equal((await repoAbortIdb.listarRevisoes('prj-idb-abort')).length, 1);
    repoAbortIdb.fechar();
});

test('ST04a: preparação de blobs via studio/midias.js ocorre antes da transação de revisão e blob órfão não conta como projeto salvo', async () => {
    const registroMidias = criarRegistroMidias({ agora: criarRelogioSequencial() });
    const bytesAudio = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]);
    const registrada = await registroMidias.registrarMidia({
        nome: 'chuva.wav',
        mimeType: 'audio/wav',
        bytes: bytesAudio,
    });
    assert.equal(registrada.entrada.status, 'disponivel');
    const hashReal = /** @type {string} */ (registrada.entrada.hash);

    /** @type {string[]} */
    const ordemOperacoes = [];
    let abortarRevisao = true;

    const armazenamento = criarArmazenamentoMemoria({
        aoExecutarOperacao({ store, operacao, tx }) {
            ordemOperacoes.push(`${store}:${operacao}`);
            if (abortarRevisao && store === STORES_STUDIO.PROJECTS && operacao === 'put') {
                abortarRevisao = false;
                tx.abort();
            }
        },
    });

    const repo = criarRepositorioStudio({
        armazenamento,
        registroMidias,
        agora: criarRelogioSequencial(),
    });

    const projeto = criarProjetoFixture({
        id: 'prj-midia',
        name: 'Com Chuva',
        hash: hashReal,
        sourceName: 'chuva.wav',
    });

    // 1. Primeira tentativa: mídia é gravada ANTES da transação de revisão, mas transação de revisão aborta
    await assert.rejects(
        () => repo.salvar(projeto, 0),
        (erro) => erro instanceof ErroRepositorioStudio && erro.codigo === CODIGOS_ERRO_REPOSITORIO.TRANSACAO_ABORTADA
    );

    const idxMediaPut = ordemOperacoes.indexOf('media:put');
    const idxRevPut = ordemOperacoes.indexOf('revisions:put');
    assert.ok(idxMediaPut >= 0, 'media:put deveria ter ocorrido');
    assert.ok(idxRevPut > idxMediaPut, 'media:put deve ocorrer antes de revisions:put');

    // Blob preparado existe em `media`, mas NÃO conta como projeto salvo!
    const midiaPersistida = await repo.obterMidia(hashReal);
    assert.ok(midiaPersistida);
    assert.equal(midiaPersistida.hash, hashReal);
    assert.equal(await repo.abrir('prj-midia'), null);
    assert.deepEqual(await repo.listar(), []);

    // 2. Segunda tentativa: blob já está persistido (reaproveitado sem regravar) e revisão 1 confirma
    const salvo = await repo.salvar(projeto, 0);
    assert.equal(salvo.revisao, 1);
    assert.deepEqual(salvo.midiasPreparadas.jaPersistidos, [hashReal]);
    assert.deepEqual(salvo.midiasPreparadas.preparados, []);

    // 3. Hidratação em um novo registro de mídias em memória a partir do repositório
    const novoRegistro = criarRegistroMidias();
    assert.equal(novoRegistro.possuiHash(hashReal), false);
    const hidratada = novoRegistro.hidratarMidiaPersistida(midiaPersistida);
    assert.equal(hidratada.hash, hashReal);
    assert.equal(novoRegistro.possuiHash(hashReal), true);
});

test('ST04a: operações de derivados (índice por hash), publicações e excluirProjeto sem cascata em publicações', async () => {
    const repo = criarRepositorioStudio({
        armazenamento: criarArmazenamentoMemoria(),
        agora: criarRelogioSequencial(),
    });

    const hashA = '1'.repeat(64);
    const hashB = '2'.repeat(64);

    await repo.salvarDerivado({
        key: `${hashA}@48000@v1`,
        hash: hashA,
        kind: 'pcm-meta',
        data: { frames: 48000 },
    });
    await repo.salvarDerivado({
        key: `${hashB}@48000@v1`,
        hash: hashB,
        kind: 'pcm-meta',
        data: { frames: 96000 },
    });

    assert.equal((await repo.listarDerivados()).length, 2);
    const deA = await repo.listarDerivados(hashA);
    assert.equal(deA.length, 1);
    assert.equal(deA[0].key, `${hashA}@48000@v1`);

    const proj = criarProjetoFixture({ id: 'prj-pub', name: 'Para Publicar', hash: hashA });
    await repo.salvar(proj, 0);
    await repo.salvarPublicacao({
        id: 'pub-1',
        projectId: 'prj-pub',
        projectRevision: 1,
        hash: 'f'.repeat(64),
        formato: 'wav',
        mimeType: 'audio/wav',
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }),
    });

    // Excluir projeto remove ponteiro e revisões, mas preserva publicação independente
    const excluiu = await repo.excluirProjeto('prj-pub');
    assert.equal(excluiu, true);
    assert.equal(await repo.abrir('prj-pub'), null);
    assert.deepEqual(await repo.listarRevisoes('prj-pub'), []);

    const pubs = await repo.listarPublicacoes();
    assert.equal(pubs.length, 1);
    assert.equal(pubs[0].id, 'pub-1');
});
