/**
 * Motor de sincronização e reconciliação (GD1).
 * Coordena envio idempotente (anexos antes da revisão), listagem incremental com fallback
 * para reconstrução paginada sem índice local, e tolerância a pastas/arquivos duplicados.
 */
import { type Ref } from '../refs.ts';
import { type ResolucaoPastas } from './dag.ts';
import { FilaSincronizacao } from './fila.ts';
import { type AnexoBinario, type CursorSincronizacao, type EnvelopeRevisao, type EspacoSincronizacao, type EstadoEntidade, type ItemFila, type LimitesSincronizacao, type ProvedorRemoto } from './tipos.ts';
export interface OpcoesMotorSincronizacao {
    provedor: ProvedorRemoto;
    espaco: EspacoSincronizacao;
    fila?: FilaSincronizacao;
    nomePastaRaiz?: string;
    limites?: LimitesSincronizacao;
    aleatorio?: () => number;
}
export interface ResultadoSincronizacao {
    modo: 'incremental' | 'reconstrucao';
    revisoesBaixadas: number;
    anexosBaixados: number;
    pastasLidas: number;
    temPastasDuplicadas: boolean;
    cursor: CursorSincronizacao;
}
export declare class MotorSincronizacao {
    #private;
    readonly provedor: ProvedorRemoto;
    readonly espaco: EspacoSincronizacao;
    readonly fila: FilaSincronizacao;
    readonly limites: LimitesSincronizacao;
    constructor(opcoes: OpcoesMotorSincronizacao);
    obterCursor(): CursorSincronizacao;
    definirCursor(cursor: CursorSincronizacao | null): void;
    /** Garante pasta canônica para escrita e retorna todas as pastas duplicadas para leitura segura. */
    prepararPastas(): Promise<ResolucaoPastas>;
    /** Enfileira uma revisão local e seus anexos binários na fila isolada da conta atual. */
    enfileirar(envelope: EnvelopeRevisao, anexos?: readonly AnexoBinario[], agoraMs?: number): ItemFila;
    /**
     * Envia um item específico da fila de forma idempotente:
     * 1. Envia primeiro todos os anexos obrigatórios ainda não confirmados.
     * 2. Só após os anexos confirmados, envia a revisão imutável.
     * 3. Falha no meio preserva `anexosConfirmados` para retomada limpa.
     */
    enviarItem(itemId: string, agoraMs?: number): Promise<ItemFila>;
    /** Processa todos os itens prontos da fila da conta ativa. */
    processarFila(agoraMs?: number): Promise<readonly ItemFila[]>;
    /**
     * Reconstrução completa sem índice local: percorre todas as páginas de todas as pastas
     * (inclusive pastas duplicadas), deduplica por `revisaoId`/`hash` e baixa anexos obrigatórios.
     */
    reconstruirSemIndice(agoraIso?: string): Promise<ResultadoSincronizacao>;
    /**
     * Sincronização incremental por cursor; cai automaticamente para `reconstruirSemIndice()`
     * quando o cursor está ausente ou foi invalidado pelo provedor.
     */
    sincronizar(agoraIso?: string): Promise<ResultadoSincronizacao>;
    listarRevisoes(): readonly EnvelopeRevisao[];
    obterAnexo(hash: string): AnexoBinario | undefined;
    avaliarEntidade(ref: Ref, versaoDocumentoSuportada: number): EstadoEntidade;
}
