/**
 * Motor de sincronização e reconciliação (GD1).
 * Coordena envio idempotente (anexos antes da revisão), listagem incremental com fallback
 * para reconstrução paginada sem índice local, e tolerância a pastas/arquivos duplicados.
 */
import { chaveDaRef } from '../refs.js';
import { avaliarEstadoEntidade, resolverPastasDuplicadas } from './dag.js';
import { hashBytesSha256, validarEnvelopeEstrutural, verificarIntegridadeEnvelope } from './envelope.js';
import { FilaSincronizacao } from './fila.js';
import { chaveDaConta, chaveDoEspaco, ErroSincronizacao, LIMITES_SINCRONIZACAO_PADRAO, } from './tipos.js';
export class MotorSincronizacao {
    provedor;
    espaco;
    fila;
    limites;
    #nomePastaRaiz;
    #aleatorio;
    #revisoes = new Map();
    #anexos = new Map();
    #anexosRemotosPorHash = new Map();
    #revisoesRemotasPorId = new Map();
    #cursor;
    constructor(opcoes) {
        this.provedor = opcoes.provedor;
        this.espaco = opcoes.espaco;
        this.limites = opcoes.limites ?? LIMITES_SINCRONIZACAO_PADRAO;
        this.fila = opcoes.fila ?? new FilaSincronizacao(this.limites);
        this.#nomePastaRaiz = opcoes.nomePastaRaiz ?? (opcoes.espaco.tipo === 'pessoal' ? 'Mesa-Pessoal' : `Mesa-Campanha-${opcoes.espaco.campanhaId}`);
        this.#aleatorio = opcoes.aleatorio ?? Math.random;
        this.#cursor = {
            chaveConta: chaveDaConta(opcoes.provedor.conta),
            chaveEspaco: chaveDoEspaco(opcoes.espaco),
            valor: null,
            atualizadoEm: new Date(0).toISOString(),
        };
    }
    obterCursor() {
        return { ...this.#cursor };
    }
    definirCursor(cursor) {
        if (!cursor) {
            this.#cursor = {
                chaveConta: chaveDaConta(this.provedor.conta),
                chaveEspaco: chaveDoEspaco(this.espaco),
                valor: null,
                atualizadoEm: new Date(0).toISOString(),
            };
            return;
        }
        if (cursor.chaveConta !== chaveDaConta(this.provedor.conta)) {
            throw new ErroSincronizacao('conta-divergente', 'Cursor pertence a outra conta.');
        }
        this.#cursor = { ...cursor };
    }
    /** Garante pasta canônica para escrita e retorna todas as pastas duplicadas para leitura segura. */
    async prepararPastas() {
        const existentes = await this.provedor.listarPastas(this.#nomePastaRaiz);
        if (existentes.length === 0) {
            const criada = await this.provedor.criarPasta(this.#nomePastaRaiz);
            return resolverPastasDuplicadas([criada]);
        }
        return resolverPastasDuplicadas(existentes);
    }
    /** Enfileira uma revisão local e seus anexos binários na fila isolada da conta atual. */
    enfileirar(envelope, anexos = [], agoraMs = Date.now()) {
        for (const anexo of anexos)
            this.#anexos.set(anexo.hash, anexo);
        return this.fila.enfileirar(this.provedor.conta, envelope, anexos, agoraMs);
    }
    /**
     * Envia um item específico da fila de forma idempotente:
     * 1. Envia primeiro todos os anexos obrigatórios ainda não confirmados.
     * 2. Só após os anexos confirmados, envia a revisão imutável.
     * 3. Falha no meio preserva `anexosConfirmados` para retomada limpa.
     */
    async enviarItem(itemId, agoraMs = Date.now()) {
        const conta = this.provedor.conta;
        let item = this.fila.obterItem(conta, itemId);
        if (!item) {
            throw new ErroSincronizacao('conta-divergente', `Item ${itemId} não encontrado para a conta ativa.`);
        }
        if (item.chaveConta !== chaveDaConta(conta)) {
            throw new ErroSincronizacao('conta-divergente', 'Tentativa de enviar item de outra conta.');
        }
        item = this.fila.marcarEnviando(conta, itemId, agoraMs);
        try {
            const pastas = await this.prepararPastas();
            const pastaCanonica = pastas.canonica;
            for (const anexoRef of item.envelope.anexos) {
                if (item.anexosConfirmados.includes(anexoRef.hash))
                    continue;
                if (this.#anexosRemotosPorHash.has(anexoRef.hash)) {
                    item = this.fila.marcarAnexoConfirmado(conta, itemId, anexoRef.hash, agoraMs);
                    continue;
                }
                const binario = item.anexosPendentes[anexoRef.hash] ?? this.#anexos.get(anexoRef.hash);
                if (!binario) {
                    throw new ErroSincronizacao('anexo-incompleto', `Binário do anexo ${anexoRef.hash} indisponível para envio.`);
                }
                const metaAnexo = await this.provedor.enviarAnexo(pastaCanonica.id, binario);
                this.#anexosRemotosPorHash.set(anexoRef.hash, metaAnexo);
                this.#anexos.set(anexoRef.hash, binario);
                item = this.fila.marcarAnexoConfirmado(conta, itemId, anexoRef.hash, agoraMs);
            }
            if (!this.#revisoesRemotasPorId.has(item.envelope.revisaoId)) {
                const metaRev = await this.provedor.enviarRevisao(pastaCanonica.id, item.envelope);
                this.#revisoesRemotasPorId.set(item.envelope.revisaoId, metaRev);
            }
            this.#revisoes.set(item.envelope.revisaoId, item.envelope);
            return this.fila.marcarConcluido(conta, itemId, agoraMs);
        }
        catch (erro) {
            return this.fila.registrarFalha(conta, itemId, erro, agoraMs, this.#aleatorio);
        }
    }
    /** Processa todos os itens prontos da fila da conta ativa. */
    async processarFila(agoraMs = Date.now()) {
        const prontos = this.fila.listarProntos(this.provedor.conta, agoraMs);
        const resultados = [];
        for (const item of prontos) {
            resultados.push(await this.enviarItem(item.id, agoraMs));
        }
        return resultados;
    }
    /**
     * Reconstrução completa sem índice local: percorre todas as páginas de todas as pastas
     * (inclusive pastas duplicadas), deduplica por `revisaoId`/`hash` e baixa anexos obrigatórios.
     */
    async reconstruirSemIndice(agoraIso = new Date().toISOString()) {
        const pastas = await this.prepararPastas();
        const objetos = [];
        let cursorPagina = null;
        do {
            const pagina = await this.provedor.listarObjetos(pastas.todasIds, cursorPagina, this.limites.tamanhoPaginaListagem);
            objetos.push(...pagina.itens);
            cursorPagina = pagina.proximoCursorPagina;
        } while (cursorPagina !== null);
        const { revisoesBaixadas, anexosBaixados } = await this.#ingerirObjetos(objetos);
        const mudancasIniciais = await this.provedor.listarMudancas(pastas.todasIds, null, this.limites.tamanhoPaginaListagem);
        this.#cursor = {
            chaveConta: chaveDaConta(this.provedor.conta),
            chaveEspaco: chaveDoEspaco(this.espaco),
            valor: mudancasIniciais.novoCursor,
            atualizadoEm: agoraIso,
        };
        return {
            modo: 'reconstrucao',
            revisoesBaixadas,
            anexosBaixados,
            pastasLidas: pastas.todasIds.length,
            temPastasDuplicadas: pastas.temDuplicatas,
            cursor: this.obterCursor(),
        };
    }
    /**
     * Sincronização incremental por cursor; cai automaticamente para `reconstruirSemIndice()`
     * quando o cursor está ausente ou foi invalidado pelo provedor.
     */
    async sincronizar(agoraIso = new Date().toISOString()) {
        if (this.#cursor.valor === null) {
            return this.reconstruirSemIndice(agoraIso);
        }
        const pastas = await this.prepararPastas();
        const mudancas = await this.provedor.listarMudancas(pastas.todasIds, this.#cursor.valor, this.limites.tamanhoPaginaListagem);
        if (mudancas.cursorInvalido) {
            return this.reconstruirSemIndice(agoraIso);
        }
        const { revisoesBaixadas, anexosBaixados } = await this.#ingerirObjetos(mudancas.itens);
        this.#cursor = {
            chaveConta: chaveDaConta(this.provedor.conta),
            chaveEspaco: chaveDoEspaco(this.espaco),
            valor: mudancas.novoCursor,
            atualizadoEm: agoraIso,
        };
        return {
            modo: 'incremental',
            revisoesBaixadas,
            anexosBaixados,
            pastasLidas: pastas.todasIds.length,
            temPastasDuplicadas: pastas.temDuplicatas,
            cursor: this.obterCursor(),
        };
    }
    async #ingerirObjetos(objetos) {
        let revisoesBaixadas = 0;
        let anexosBaixados = 0;
        // 1. Indexa metadados de anexos remotos primeiro.
        for (const obj of objetos) {
            if (obj.tipo === 'anexo' && !this.#anexosRemotosPorHash.has(obj.chaveLogica)) {
                this.#anexosRemotosPorHash.set(obj.chaveLogica, obj);
            }
        }
        // 2. Baixa revisões ainda desconhecidas (deduplicadas por revisaoId).
        const novasRevisoes = [];
        for (const obj of objetos) {
            if (obj.tipo !== 'revisao')
                continue;
            if (!this.#revisoesRemotasPorId.has(obj.chaveLogica)) {
                this.#revisoesRemotasPorId.set(obj.chaveLogica, obj);
            }
            if (this.#revisoes.has(obj.chaveLogica))
                continue;
            const envelope = await this.provedor.baixarRevisao(obj.id);
            validarEnvelopeEstrutural(envelope);
            const integro = await verificarIntegridadeEnvelope(envelope);
            if (!integro) {
                throw new ErroSincronizacao('hash-divergente', `Revisão ${envelope.revisaoId} falhou na verificação de integridade.`);
            }
            this.#revisoes.set(envelope.revisaoId, envelope);
            novasRevisoes.push(envelope);
            revisoesBaixadas++;
        }
        // 3. Baixa e valida SHA-256 de anexos obrigatórios referenciados pelas revisões conhecidas.
        for (const rev of novasRevisoes) {
            for (const anexoRef of rev.anexos) {
                if (anexoRef.obrigatorio === false)
                    continue;
                if (this.#anexos.has(anexoRef.hash))
                    continue;
                const metaAnexo = this.#anexosRemotosPorHash.get(anexoRef.hash);
                if (!metaAnexo)
                    continue;
                const binario = await this.provedor.baixarAnexo(metaAnexo.id);
                const hashReal = await hashBytesSha256(binario.dados);
                if (hashReal !== anexoRef.hash) {
                    throw new ErroSincronizacao('hash-divergente', `Anexo ${anexoRef.hash} recebido com hash divergente (${hashReal}).`);
                }
                this.#anexos.set(anexoRef.hash, binario);
                anexosBaixados++;
            }
        }
        return { revisoesBaixadas, anexosBaixados };
    }
    listarRevisoes() {
        return [...this.#revisoes.values()];
    }
    obterAnexo(hash) {
        return this.#anexos.get(hash);
    }
    avaliarEntidade(ref, versaoDocumentoSuportada) {
        return avaliarEstadoEntidade(chaveDaRef(ref), this.listarRevisoes(), {
            versaoDocumentoSuportada,
            anexosDisponiveis: new Set(this.#anexos.keys()),
        });
    }
}
