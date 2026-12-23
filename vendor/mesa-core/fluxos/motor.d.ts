/**
 * Núcleo puro do Editor de Fluxos — Motor de execução (FG06, FG07, FG08, FG09).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 * Roda em Node, testes unitários e Worker da Mesa.
 */
import { type CatalogoDeFluxo, type CategoriaNoFluxo, type ConexaoFluxo, type DefinicaoNoCatalogo, type DocumentoFluxo, type NoFluxo } from './formato.ts';
import { type EntradaVariavelLocal, type OpcaoPonderada } from './variaveis.ts';
export interface RelogioFluxo {
    agora(): number;
    agendar(ms: number, aoDisparar: () => void): () => void;
}
export interface RelogioSimulado extends RelogioFluxo {
    avancar(ms: number): void;
    pularProximaEspera(): boolean;
    pendentes(): number;
    limpar(): void;
}
export declare function criarRelogioReal(): RelogioFluxo;
export declare function criarRelogioSimulado(tempoInicialMs?: number): RelogioSimulado;
export type EstadoCondicao = 'verdadeiro' | 'falso' | 'desconhecido' | 'erro';
export interface ResultadoCondicao {
    readonly estado: EstadoCondicao;
    readonly motivo?: string;
    readonly valor?: unknown;
}
export interface ResultadoAcao {
    readonly estado: 'ok' | 'erro' | 'cancelado';
    readonly motivo?: string;
    readonly efeito?: unknown;
}
export type EstadoExecucaoFluxo = 'em-andamento' | 'aguardando-espera' | 'aguardando-confirmacao' | 'concluido' | 'interrompido-erro' | 'interrompido-desconhecido' | 'cancelado' | 'incerto';
export interface PassoExecutadoFluxo {
    readonly ordem: number;
    readonly noId: string;
    readonly tipo: string;
    readonly categoria: CategoriaNoFluxo;
    readonly estado: 'ok' | 'verdadeiro' | 'falso' | 'desconhecido' | 'erro' | 'cancelado' | 'aguardando' | 'incerto';
    readonly saidaEscolhida?: string;
    readonly motivo?: string;
    readonly usouFotografiaInicial?: boolean;
    readonly efeito?: unknown;
    readonly sementeUsada?: number;
    readonly iniciadoEm: number;
    readonly concluidoEm?: number;
}
export interface DecisaoPendenteFluxo {
    readonly ocorrenciaId: string;
    readonly noId: string;
    readonly mensagem: string;
    readonly solicitadaEm: number;
    readonly resolvida: boolean;
}
export interface InstantaneoExecucaoFluxo {
    readonly ocorrenciaId: string;
    readonly idRegra?: string;
    readonly revisao: number;
    readonly modo: 'ao-vivo' | 'simulacao';
    readonly estado: EstadoExecucaoFluxo;
    readonly noAtual?: string;
    readonly passos: readonly PassoExecutadoFluxo[];
    readonly acoesRealizadas: readonly string[];
    readonly variaveisLocais: Readonly<Record<string, EntradaVariavelLocal>>;
    readonly decisaoPendente?: DecisaoPendenteFluxo;
    readonly esperaPendente?: {
        readonly noId: string;
        readonly duracaoMs: number;
        readonly agendadaEm: number;
    };
    readonly motivoFinal?: string;
    readonly erroNoId?: string;
    readonly requerRevisaoManual?: boolean;
    readonly iniciadoEm: number;
    readonly concluidoEm?: number;
}
export interface AdaptadorExecucaoFluxo {
    avaliarCondicao(no: NoFluxo, contexto: Readonly<Record<string, unknown>>, info: {
        readonly ocorrenciaId: string;
        readonly usouFotografiaInicial: boolean;
    }): ResultadoCondicao | Promise<ResultadoCondicao>;
    executarAcao(no: NoFluxo, contexto: Readonly<Record<string, unknown>>, info: {
        readonly ocorrenciaId: string;
    }): ResultadoAcao | Promise<ResultadoAcao>;
    lerContextoAtual?(): Readonly<Record<string, unknown>> | Promise<Readonly<Record<string, unknown>>>;
    revalidarContexto?(info: {
        readonly ocorrenciaId: string;
        readonly noId: string;
        readonly motivo: 'espera' | 'confirmacao';
    }): {
        readonly valido: boolean;
        readonly motivo?: string;
    } | Promise<{
        readonly valido: boolean;
        readonly motivo?: string;
    }>;
    solicitarConfirmacao?(decisao: DecisaoPendenteFluxo): void;
}
export interface OpcoesExecucaoFluxo {
    readonly ocorrenciaId: string;
    readonly fotografiaInicial?: Readonly<Record<string, unknown>>;
    readonly relogio?: RelogioFluxo;
    readonly semente?: number;
    readonly modo?: 'ao-vivo' | 'simulacao';
    readonly maxPassos?: number;
    readonly aoAtualizar?: (instantaneo: InstantaneoExecucaoFluxo) => void;
    /** Hook interno opcional (usado pelo simulador FG11 para modo passo a passo). */
    readonly aguardarPermissaoPasso?: (noId: string) => Promise<void>;
}
export interface ControladorExecucaoFluxo {
    readonly ocorrenciaId: string;
    readonly revisaoFixada: number;
    readonly promessa: Promise<InstantaneoExecucaoFluxo>;
    estadoAtual(): InstantaneoExecucaoFluxo;
    /** Confirma ou cancela uma decisão pendente; idempotente por `ocorrenciaId + noId`. */
    confirmarDecisao(noId: string, aprovar: boolean, motivo?: string): boolean;
    /** Cancela imediatamente a ocorrência, limpando timers e impedindo disparos tardios. */
    cancelar(motivo?: string): void;
}
export declare function extrairDuracaoEsperaMs(no: NoFluxo, def: DefinicaoNoCatalogo): number | null;
export declare function ehNoConfirmacao(no: NoFluxo, def: DefinicaoNoCatalogo): boolean;
export declare function extrairOpcoesSorteio(no: NoFluxo, def: DefinicaoNoCatalogo): readonly OpcaoPonderada[] | null;
export declare function encontrarConexaoPorSaidas(conexoes: readonly ConexaoFluxo[], saidasPreferenciais: readonly string[]): ConexaoFluxo | undefined;
/**
 * Executa uma ocorrência de um `DocumentoFluxo`, fixando sua `revisao` no disparo.
 * Nunca muta o `fluxo` de entrada.
 */
export declare function executarFluxo(fluxo: DocumentoFluxo, catalogo: CatalogoDeFluxo, adaptador: AdaptadorExecucaoFluxo, opcoes: OpcoesExecucaoFluxo): ControladorExecucaoFluxo;
/**
 * Marca uma execução que estava ativa no momento de uma recarga da página/app
 * como `'incerto'` para revisão manual, sem retomada automática (FG07).
 */
export declare function marcarIncertoAposRecarga(instantaneo: InstantaneoExecucaoFluxo, agoraMs?: number): InstantaneoExecucaoFluxo;
