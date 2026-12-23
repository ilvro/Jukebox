/** Versão do formato do envelope de sincronização (separada da versão do documento do app). */
export const VERSAO_ENVELOPE_ATUAL = 1;
export const LIMITES_SINCRONIZACAO_PADRAO = Object.freeze({
    maxBytesEnvelopeJson: 2 * 1024 * 1024,
    maxBytesAnexo: 25 * 1024 * 1024,
    maxAnexosPorEnvelope: 64,
    intervaloAgrupamentoMs: 3_000,
    intervaloMinimoEnvioMs: 1_000,
    maxTentativas: 6,
    backoffBaseMs: 1_000,
    backoffMaxMs: 60_000,
    retencaoHistoricoDias: 30,
    retencaoMinRevisoes: 10,
    margemOrfaoMs: 24 * 60 * 60 * 1000,
    tamanhoPaginaListagem: 100,
});
export class ErroSincronizacao extends Error {
    codigo;
    recuperavel;
    constructor(codigo, mensagem, recuperavel = false) {
        super(mensagem);
        this.name = 'ErroSincronizacao';
        this.codigo = codigo;
        this.recuperavel = recuperavel;
    }
}
export function chaveDaConta(conta) {
    return `${conta.provedor}:${conta.contaId}`;
}
export function chaveDoEspaco(espaco) {
    return espaco.tipo === 'pessoal' ? 'pessoal' : `campanha:${espaco.campanhaId}`;
}
