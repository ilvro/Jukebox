/**
 * Núcleo puro do Editor de Fluxos — Acompanhamento em sessão e histórico privado (FG12).
 *
 * Mantém histórico privado limitado por ocorrência, separa visual e textualmente
 * "Simulação" e "Ao vivo", permite inspeção sem repetir execução e preserva revisões
 * em andamento quando o fluxo é editado.
 */
import { type DocumentoFluxo } from './formato.ts';
import type { ControladorExecucaoFluxo, DecisaoPendenteFluxo, EstadoExecucaoFluxo, InstantaneoExecucaoFluxo } from './motor.ts';
export type ModoExecucaoFluxo = 'simulacao' | 'ao-vivo';
export interface FalhaExecucaoFluxo {
    readonly noId: string;
    readonly mensagem: string;
    readonly passosJaOcorridos: readonly string[];
}
export interface RegistroDeExecucaoFluxo {
    readonly ocorrenciaId: string;
    readonly idRegra?: string;
    readonly modo: ModoExecucaoFluxo;
    readonly revisao: number;
    readonly estado: EstadoExecucaoFluxo;
    readonly noAtual?: string;
    readonly nosPercorridos: readonly string[];
    readonly ramosIgnorados: readonly string[];
    readonly duracaoMs: number;
    readonly decisaoPendente?: DecisaoPendenteFluxo;
    readonly falha?: FalhaExecucaoFluxo;
    readonly ultimoResultado: string;
    /** Indicação textual acessível equivalente aos destaques visuais no canvas. */
    readonly resumoTextual: string;
    readonly iniciadoEm: number;
    readonly concluidoEm?: number;
    /** Marcador explícito: registros de execução nunca devem ser enviados à projeção/sala. */
    readonly privado: true;
}
export declare function gerarResumoTextualExecucao(registro: Omit<RegistroDeExecucaoFluxo, 'resumoTextual'>): string;
/**
 * Deriva um `RegistroDeExecucaoFluxo` privado e acessível a partir de um instantâneo do motor.
 */
export declare function derivarRegistroDeExecucao(fluxo: DocumentoFluxo, instantaneo: InstantaneoExecucaoFluxo): RegistroDeExecucaoFluxo;
export interface MonitorDeFluxos {
    registrarExecucao(fluxo: DocumentoFluxo, controlador: ControladorExecucaoFluxo): RegistroDeExecucaoFluxo;
    atualizarInstantaneo(fluxo: DocumentoFluxo, instantaneo: InstantaneoExecucaoFluxo): RegistroDeExecucaoFluxo;
    /** Consulta somente leitura por ocorrência — inspecionar não repete execução. */
    consultar(ocorrenciaId: string): RegistroDeExecucaoFluxo | undefined;
    listarHistorico(filtro?: {
        readonly modo?: ModoExecucaoFluxo;
        readonly idRegra?: string;
    }): readonly RegistroDeExecucaoFluxo[];
    interromper(ocorrenciaId: string, motivo?: string): boolean;
    /** Cria nova revisão editada para o próximo disparo sem alterar execuções em andamento. */
    criarNovaRevisaoParaEdicao(fluxoAtual: DocumentoFluxo, editar: (copia: DocumentoFluxo) => DocumentoFluxo): DocumentoFluxo;
}
/**
 * Cria um monitor privado de acompanhamento de execuções em sessão, com histórico limitado.
 */
export declare function criarMonitorDeFluxos(opcoes?: {
    readonly limiteHistorico?: number;
}): MonitorDeFluxos;
