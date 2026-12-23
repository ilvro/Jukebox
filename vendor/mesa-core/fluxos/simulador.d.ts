/**
 * Núcleo puro do Editor de Fluxos — Simulador passo a passo (FG11).
 *
 * Reutiliza o motor real (`executarFluxo`) com adaptadores 100% fictícios e relógio simulado.
 * Nenhum comando real, áudio, registro, pedido ou publicação ocorre durante o ensaio.
 */
import { type CatalogoDeFluxo, type DocumentoFluxo, type ValorParametro } from './formato.ts';
import { type EstadoCondicao, type InstantaneoExecucaoFluxo } from './motor.ts';
export interface PreviaMudancaSimulada {
    readonly ordem: number;
    readonly noId: string;
    readonly tipo: string;
    readonly rotulo?: string;
    readonly parametros: Readonly<Record<string, ValorParametro>>;
    readonly descricao: string;
}
export interface MotivoDecisaoSimulada {
    readonly noId: string;
    readonly tipo: string;
    readonly estado: string;
    readonly saidaEscolhida?: string;
    readonly motivo: string;
}
export interface EstadoSimuladorFluxo {
    readonly iniciado: boolean;
    readonly tempoSimuladoMs: number;
    readonly temEsperaPendente: boolean;
    readonly instantaneo?: InstantaneoExecucaoFluxo;
    readonly caminhoPercorrido: readonly string[];
    readonly motivosDecisoes: readonly MotivoDecisaoSimulada[];
    readonly previaMudancas: readonly PreviaMudancaSimulada[];
}
export interface OpcoesSimuladorFluxo {
    readonly semente?: number;
    readonly fotografiaInicial?: Readonly<Record<string, unknown>>;
    readonly respostasCondicoes?: Readonly<Record<string, {
        readonly estado: EstadoCondicao;
        readonly motivo?: string;
    }>>;
    readonly respostasConfirmacoes?: Readonly<Record<string, {
        readonly aprovar: boolean;
        readonly motivo?: string;
    }>>;
}
export interface SimuladorDeFluxo {
    definirRespostaCondicao(noId: string, estado: EstadoCondicao, motivo?: string): void;
    definirRespostaConfirmacao(noId: string, aprovar: boolean, motivo?: string): void;
    definirSemente(semente: number): void;
    definirFotografiaInicial(fotografia: Readonly<Record<string, unknown>>): void;
    avancarPasso(): Promise<EstadoSimuladorFluxo>;
    executarTudo(): Promise<EstadoSimuladorFluxo>;
    pularEspera(): Promise<EstadoSimuladorFluxo>;
    confirmar(noId: string, aprovar: boolean, motivo?: string): Promise<EstadoSimuladorFluxo>;
    reiniciar(): EstadoSimuladorFluxo;
    obterEstado(): EstadoSimuladorFluxo;
}
/**
 * Cria um simulador interativo de fluxo passo a passo.
 * Nunca muta o documento nem produz efeitos colaterais no domínio do aplicativo.
 */
export declare function criarSimuladorDeFluxo(fluxo: DocumentoFluxo, catalogo: CatalogoDeFluxo, opcoes?: OpcoesSimuladorFluxo): SimuladorDeFluxo;
