/**
 * Fila de envio isolada por conta (`provedor:contaId`), com agrupamento de pendências,
 * progresso idempotente de anexos e backoff exponencial com aleatoriedade.
 */
import { chaveDaRef } from '../refs.js';
import { chaveDaConta, chaveDoEspaco, ErroSincronizacao, LIMITES_SINCRONIZACAO_PADRAO, } from './tipos.js';
export function calcularEsperaBackoff(tentativa, limites = LIMITES_SINCRONIZACAO_PADRAO, aleatorio = Math.random) {
    const exp = Math.max(0, tentativa - 1);
    const teto = Math.min(limites.backoffMaxMs, limites.backoffBaseMs * 2 ** exp);
    const fator = 0.5 + Math.min(1, Math.max(0, aleatorio())) * 0.5;
    return Math.max(1, Math.round(teto * fator));
}
export class FilaSincronizacao {
    #limites;
    #itensPorConta = new Map();
    #seq = 0;
    constructor(limites = LIMITES_SINCRONIZACAO_PADRAO) {
        this.#limites = limites;
    }
    #lista(chaveConta) {
        let lista = this.#itensPorConta.get(chaveConta);
        if (!lista) {
            lista = [];
            this.#itensPorConta.set(chaveConta, lista);
        }
        return lista;
    }
    /**
     * Enfileira uma revisão para uma conta específica.
     * Se já existe um item `pendente` (ainda não em envio) para a mesma entidade e espaço nesta conta,
     * agrupa a alteração substituindo o envelope e preservando anexos já confirmados.
     */
    enfileirar(conta, envelope, anexosBinarios = [], agoraMs = Date.now()) {
        const chaveConta = chaveDaConta(conta);
        const chaveEspaco = chaveDoEspaco(envelope.espaco);
        const chaveRef = chaveDaRef(envelope.ref);
        const lista = this.#lista(chaveConta);
        const mapaBinarios = {};
        for (const bin of anexosBinarios)
            mapaBinarios[bin.hash] = bin;
        const existenteIdx = lista.findIndex(i => i.chaveEspaco === chaveEspaco && i.chaveRef === chaveRef && i.status === 'pendente');
        if (existenteIdx >= 0) {
            const anterior = lista[existenteIdx];
            const confirmados = new Set(anterior.anexosConfirmados);
            const pendentes = {};
            for (const anexo of envelope.anexos) {
                if (confirmados.has(anexo.hash))
                    continue;
                const bin = mapaBinarios[anexo.hash] ?? anterior.anexosPendentes[anexo.hash];
                if (bin)
                    pendentes[anexo.hash] = bin;
            }
            const atualizado = {
                ...anterior,
                envelope,
                anexosPendentes: pendentes,
                atualizadoEm: agoraMs,
            };
            lista[existenteIdx] = atualizado;
            return atualizado;
        }
        const item = {
            id: `fila-${++this.#seq}-${envelope.revisaoId}`,
            chaveConta,
            chaveEspaco,
            chaveRef,
            envelope,
            anexosPendentes: mapaBinarios,
            anexosConfirmados: [],
            status: 'pendente',
            tentativas: 0,
            proximaTentativaEm: agoraMs,
            criadoEm: agoraMs,
            atualizadoEm: agoraMs,
        };
        lista.push(item);
        return item;
    }
    obterItem(conta, itemId) {
        return this.#lista(chaveDaConta(conta)).find(i => i.id === itemId);
    }
    listarPorConta(conta) {
        return [...this.#lista(chaveDaConta(conta))];
    }
    listarProntos(conta, agoraMs = Date.now()) {
        return this.#lista(chaveDaConta(conta)).filter(i => (i.status === 'pendente' || i.status === 'falha-temporaria') && i.proximaTentativaEm <= agoraMs);
    }
    marcarEnviando(conta, itemId, agoraMs = Date.now()) {
        const item = this.#exigirItem(conta, itemId);
        const atualizado = { ...item, status: 'enviando', atualizadoEm: agoraMs };
        this.#substituir(conta, atualizado);
        return atualizado;
    }
    /** Registra que um anexo já foi confirmado no remoto, evitando reenvio em repetições. */
    marcarAnexoConfirmado(conta, itemId, hash, agoraMs = Date.now()) {
        const item = this.#exigirItem(conta, itemId);
        const confirmados = item.anexosConfirmados.includes(hash)
            ? item.anexosConfirmados
            : [...item.anexosConfirmados, hash];
        const pendentes = { ...item.anexosPendentes };
        delete pendentes[hash];
        const atualizado = {
            ...item,
            anexosConfirmados: confirmados,
            anexosPendentes: pendentes,
            atualizadoEm: agoraMs,
        };
        this.#substituir(conta, atualizado);
        return atualizado;
    }
    marcarConcluido(conta, itemId, agoraMs = Date.now()) {
        const item = this.#exigirItem(conta, itemId);
        const atualizado = {
            ...item,
            status: 'concluido',
            anexosPendentes: {},
            atualizadoEm: agoraMs,
        };
        this.#substituir(conta, atualizado);
        return atualizado;
    }
    registrarFalha(conta, itemId, erro, agoraMs = Date.now(), aleatorio = Math.random) {
        const item = this.#exigirItem(conta, itemId);
        const tentativas = item.tentativas + 1;
        const recuperavel = erro instanceof ErroSincronizacao ? erro.recuperavel : false;
        const mensagem = erro instanceof Error ? erro.message : 'Falha desconhecida no envio.';
        const podeTentarNovamente = recuperavel && tentativas < this.#limites.maxTentativas;
        const atualizado = {
            ...item,
            status: podeTentarNovamente ? 'falha-temporaria' : 'falha-permanente',
            tentativas,
            proximaTentativaEm: podeTentarNovamente
                ? agoraMs + calcularEsperaBackoff(tentativas, this.#limites, aleatorio)
                : agoraMs,
            atualizadoEm: agoraMs,
            ultimoErro: mensagem,
        };
        this.#substituir(conta, atualizado);
        return atualizado;
    }
    /** Remove todos os itens da fila de uma conta (ex.: ao desconectar ou revogar). */
    descartarConta(conta) {
        this.#itensPorConta.delete(chaveDaConta(conta));
    }
    exportarConta(conta) {
        return this.listarPorConta(conta);
    }
    importarConta(conta, itens) {
        const chave = chaveDaConta(conta);
        const filtrados = itens.filter(i => i.chaveConta === chave);
        this.#itensPorConta.set(chave, filtrados.map(i => ({ ...i })));
    }
    #exigirItem(conta, itemId) {
        const item = this.obterItem(conta, itemId);
        if (!item) {
            throw new ErroSincronizacao('conta-divergente', `Item ${itemId} não pertence à conta ${chaveDaConta(conta)}.`);
        }
        return item;
    }
    #substituir(conta, item) {
        const lista = this.#lista(chaveDaConta(conta));
        const idx = lista.findIndex(i => i.id === item.id);
        if (idx >= 0)
            lista[idx] = item;
    }
}
