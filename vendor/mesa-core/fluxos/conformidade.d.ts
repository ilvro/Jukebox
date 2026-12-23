/**
 * Suíte de conformidade reutilizável dos adaptadores do Editor de Fluxos (FG15).
 *
 * Pura (sem DOM): cada aplicativo chama `verificarConformidadeDoAdaptador` com seu catálogo, exemplos e
 * função de percurso, e recebe uma lista legível de falhas. Eixos: edição (ida e volta simples ↔ avançado),
 * preservação (ramos sem representação simples e versão futura), erro (outro domínio), cancelamento e versão
 * (formato comum × catálogo local). A acessibilidade do editor montado fica no módulo de interface (conformidade-ui).
 */
import { type CatalogoDeFluxo, type DocumentoFluxo } from './formato.ts';
import { type AdaptadorSimples } from './conversao.ts';
export type EixoConformidade = 'edicao' | 'preservacao' | 'erro' | 'cancelamento' | 'versao';
export interface FalhaConformidade {
    readonly eixo: EixoConformidade;
    readonly caso: string;
    readonly mensagem: string;
}
export interface ExemploConformidade {
    readonly nome: string;
    readonly documento: DocumentoFluxo;
    /**
     * `true` (padrão): o exemplo tem representação simples e deve fazer a ida e volta sem perda.
     * `false`: tem ramo sem representação simples; deve permanecer intacto e bloquear a volta.
     */
    readonly representavelNoSimples?: boolean;
}
export interface PercursoMinimo {
    readonly estado: string;
    readonly intencoes: readonly unknown[];
}
export interface OpcoesConformidade<TSimples = unknown> {
    readonly catalogo: CatalogoDeFluxo;
    readonly adaptadorSimples?: AdaptadorSimples<TSimples>;
    readonly exemplos: readonly ExemploConformidade[];
    /** Percorre/ensaia um documento bruto com o adaptador do aplicativo (nada é aplicado). */
    readonly percorrer: (documento: unknown) => PercursoMinimo;
}
export interface RelatorioConformidade {
    readonly falhas: readonly FalhaConformidade[];
    readonly puladas: readonly {
        readonly eixo: EixoConformidade;
        readonly motivo: string;
    }[];
    readonly verificacoes: number;
}
export declare function formatarFalhasConformidade(falhas: readonly FalhaConformidade[]): string;
export declare function verificarConformidadeDoAdaptador<TSimples>(opcoes: OpcoesConformidade<TSimples>): RelatorioConformidade;
