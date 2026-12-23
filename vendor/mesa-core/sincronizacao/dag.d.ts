import { type EnvelopeRevisao, type EstadoEntidade, type LimitesSincronizacao, type ObjetoRemotoMeta, type PastaRemota } from './tipos.ts';
/** Deduplica revisões por `revisaoId`, preservando a primeira ocorrência válida. */
export declare function deduplicarRevisoes(revisoes: readonly EnvelopeRevisao[]): EnvelopeRevisao[];
/**
 * Calcula as pontas (folhas) do DAG de revisões de uma entidade.
 * Uma revisão é ponta quando nenhuma outra revisão conhecida a referencia em `pais`.
 * Relógio (`criadoEm`) nunca escolhe vencedor; a ordenação é puramente determinística por `revisaoId`.
 */
export declare function calcularPontas(revisoes: readonly EnvelopeRevisao[]): EnvelopeRevisao[];
export interface OpcoesAvaliacaoEntidade {
    versaoDocumentoSuportada: number;
    versaoEnvelopeSuportada?: number;
    anexosDisponiveis?: ReadonlySet<string>;
}
/** Avalia o estado convergente, excluído, em conflito ou incompatível de uma entidade a partir do seu DAG. */
export declare function avaliarEstadoEntidade(chaveRef: string, revisoes: readonly EnvelopeRevisao[], opcoes: OpcoesAvaliacaoEntidade): EstadoEntidade;
/** Agrupa revisões de várias entidades por `chaveDaRef(rev.ref)`. */
export declare function agruparRevisoesPorEntidade(revisoes: readonly EnvelopeRevisao[]): Map<string, EnvelopeRevisao[]>;
export interface ResolucaoPastas {
    /** Pasta escolhida de forma determinística para novas gravações. */
    canonica: PastaRemota | null;
    /** Todas as pastas encontradas (incluindo duplicadas): leituras devem varrer todas sem apagar conteúdo válido. */
    todas: readonly PastaRemota[];
    todasIds: readonly string[];
    temDuplicatas: boolean;
}
/**
 * Resolve criação concorrente de pastas com o mesmo nome (comum no Google Drive).
 * Escolhe uma pasta canônica determinística (mais antiga, desempate por `id`) e preserva
 * todas as demais na lista de leitura para que nenhum arquivo válido se perca.
 */
export declare function resolverPastasDuplicadas(pastas: readonly PastaRemota[]): ResolucaoPastas;
export interface ResultadoPodaHistorico {
    retidas: readonly EnvelopeRevisao[];
    descartaveis: readonly EnvelopeRevisao[];
}
/**
 * Seleciona revisões históricas que podem ser podadas sem jamais descartar pontas ativas,
 * ramos em conflito, revisões dentro da janela de retenção (30 dias) ou o mínimo de revisões.
 */
export declare function podarHistorico(revisoes: readonly EnvelopeRevisao[], opcoes: {
    agoraMs: number;
    limites?: LimitesSincronizacao;
}): ResultadoPodaHistorico;
/**
 * Seleciona anexos órfãos elegíveis para remoção segura.
 * Exige `listagemCompleta: true`, verifica referências em todas as revisões retidas
 * e respeita a margem para dispositivos offline (`margemOrfaoMs`).
 */
export declare function selecionarAnexosOrfaos(opcoes: {
    listagemCompleta: boolean;
    revisoesRetidas: readonly EnvelopeRevisao[];
    anexosRemotos: readonly ObjetoRemotoMeta[];
    agoraMs: number;
    limites?: LimitesSincronizacao;
}): readonly ObjetoRemotoMeta[];
