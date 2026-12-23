import { type AnexoBinario, type ContaRemota, type EnvelopeRevisao, type ItemFila, type LimitesSincronizacao } from './tipos.ts';
export declare function calcularEsperaBackoff(tentativa: number, limites?: LimitesSincronizacao, aleatorio?: () => number): number;
export declare class FilaSincronizacao {
    #private;
    constructor(limites?: LimitesSincronizacao);
    /**
     * Enfileira uma revisão para uma conta específica.
     * Se já existe um item `pendente` (ainda não em envio) para a mesma entidade e espaço nesta conta,
     * agrupa a alteração substituindo o envelope e preservando anexos já confirmados.
     */
    enfileirar(conta: ContaRemota, envelope: EnvelopeRevisao, anexosBinarios?: readonly AnexoBinario[], agoraMs?: number): ItemFila;
    obterItem(conta: ContaRemota, itemId: string): ItemFila | undefined;
    listarPorConta(conta: ContaRemota): readonly ItemFila[];
    listarProntos(conta: ContaRemota, agoraMs?: number): readonly ItemFila[];
    marcarEnviando(conta: ContaRemota, itemId: string, agoraMs?: number): ItemFila;
    /** Registra que um anexo já foi confirmado no remoto, evitando reenvio em repetições. */
    marcarAnexoConfirmado(conta: ContaRemota, itemId: string, hash: string, agoraMs?: number): ItemFila;
    marcarConcluido(conta: ContaRemota, itemId: string, agoraMs?: number): ItemFila;
    registrarFalha(conta: ContaRemota, itemId: string, erro: unknown, agoraMs?: number, aleatorio?: () => number): ItemFila;
    /** Remove todos os itens da fila de uma conta (ex.: ao desconectar ou revogar). */
    descartarConta(conta: ContaRemota): void;
    exportarConta(conta: ContaRemota): readonly ItemFila[];
    importarConta(conta: ContaRemota, itens: readonly ItemFila[]): void;
}
