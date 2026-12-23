/**
 * Motor puro do DAG de revisões imutáveis, resolução de pastas duplicadas,
 * retenção de histórico e seleção segura de anexos órfãos.
 */
import { chaveDaRef } from '../refs.js';
import { anexosObrigatoriosFaltantes, verificarCompatibilidadeEnvelope } from './envelope.js';
import { LIMITES_SINCRONIZACAO_PADRAO, VERSAO_ENVELOPE_ATUAL, } from './tipos.js';
/** Deduplica revisões por `revisaoId`, preservando a primeira ocorrência válida. */
export function deduplicarRevisoes(revisoes) {
    const porId = new Map();
    for (const rev of revisoes) {
        if (!porId.has(rev.revisaoId))
            porId.set(rev.revisaoId, rev);
    }
    return [...porId.values()];
}
/**
 * Calcula as pontas (folhas) do DAG de revisões de uma entidade.
 * Uma revisão é ponta quando nenhuma outra revisão conhecida a referencia em `pais`.
 * Relógio (`criadoEm`) nunca escolhe vencedor; a ordenação é puramente determinística por `revisaoId`.
 */
export function calcularPontas(revisoes) {
    const unicas = deduplicarRevisoes(revisoes);
    const referenciadosComoPai = new Set();
    for (const rev of unicas) {
        for (const pai of rev.pais) {
            if (pai !== rev.revisaoId)
                referenciadosComoPai.add(pai);
        }
    }
    return unicas
        .filter(rev => !referenciadosComoPai.has(rev.revisaoId))
        .sort((a, b) => (a.revisaoId < b.revisaoId ? -1 : a.revisaoId > b.revisaoId ? 1 : 0));
}
/** Avalia o estado convergente, excluído, em conflito ou incompatível de uma entidade a partir do seu DAG. */
export function avaliarEstadoEntidade(chaveRef, revisoes, opcoes) {
    const filtradas = revisoes.filter(r => chaveDaRef(r.ref) === chaveRef);
    const pontas = calcularPontas(filtradas);
    const versaoEnvelopeSuportada = opcoes.versaoEnvelopeSuportada ?? VERSAO_ENVELOPE_ATUAL;
    const disponiveis = opcoes.anexosDisponiveis ?? new Set();
    if (pontas.length === 0) {
        return {
            chaveRef,
            situacao: 'vazio',
            pontas: [],
            incompativeis: [],
            anexosFaltantes: [],
            completo: true,
        };
    }
    const incompativeis = pontas.filter(p => !verificarCompatibilidadeEnvelope(p, opcoes.versaoDocumentoSuportada, versaoEnvelopeSuportada).compativel);
    const faltantesSet = new Set();
    for (const p of pontas) {
        for (const h of anexosObrigatoriosFaltantes(p, disponiveis))
            faltantesSet.add(h);
    }
    const anexosFaltantes = [...faltantesSet].sort();
    const completo = anexosFaltantes.length === 0;
    if (incompativeis.length > 0) {
        return { chaveRef, situacao: 'incompativel', pontas, incompativeis, anexosFaltantes, completo };
    }
    if (pontas.length > 1) {
        return { chaveRef, situacao: 'conflito', pontas, incompativeis: [], anexosFaltantes, completo };
    }
    const unica = pontas[0];
    if (unica.operacao === 'exclusao') {
        return {
            chaveRef,
            situacao: 'excluido',
            pontas,
            exclusao: unica,
            incompativeis: [],
            anexosFaltantes,
            completo,
        };
    }
    return {
        chaveRef,
        situacao: 'sincronizado',
        pontas,
        atual: unica,
        incompativeis: [],
        anexosFaltantes,
        completo,
    };
}
/** Agrupa revisões de várias entidades por `chaveDaRef(rev.ref)`. */
export function agruparRevisoesPorEntidade(revisoes) {
    const grupos = new Map();
    for (const rev of deduplicarRevisoes(revisoes)) {
        const chave = chaveDaRef(rev.ref);
        let lista = grupos.get(chave);
        if (!lista) {
            lista = [];
            grupos.set(chave, lista);
        }
        lista.push(rev);
    }
    return grupos;
}
/**
 * Resolve criação concorrente de pastas com o mesmo nome (comum no Google Drive).
 * Escolhe uma pasta canônica determinística (mais antiga, desempate por `id`) e preserva
 * todas as demais na lista de leitura para que nenhum arquivo válido se perca.
 */
export function resolverPastasDuplicadas(pastas) {
    if (pastas.length === 0) {
        return { canonica: null, todas: [], todasIds: [], temDuplicatas: false };
    }
    const ordenadas = [...pastas].sort((a, b) => {
        const ta = Date.parse(a.criadoEm);
        const tb = Date.parse(b.criadoEm);
        if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb)
            return ta - tb;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return {
        canonica: ordenadas[0],
        todas: ordenadas,
        todasIds: ordenadas.map(p => p.id),
        temDuplicatas: ordenadas.length > 1,
    };
}
/**
 * Seleciona revisões históricas que podem ser podadas sem jamais descartar pontas ativas,
 * ramos em conflito, revisões dentro da janela de retenção (30 dias) ou o mínimo de revisões.
 */
export function podarHistorico(revisoes, opcoes) {
    const limites = opcoes.limites ?? LIMITES_SINCRONIZACAO_PADRAO;
    const unicas = deduplicarRevisoes(revisoes);
    const pontasIds = new Set(calcularPontas(unicas).map(p => p.revisaoId));
    const corteMs = opcoes.agoraMs - limites.retencaoHistoricoDias * 24 * 60 * 60 * 1000;
    // Ordena mais recentes primeiro apenas para retenção mínima; pontas são sempre preservadas.
    const ordenadas = [...unicas].sort((a, b) => {
        const ta = Date.parse(a.criadoEm);
        const tb = Date.parse(b.criadoEm);
        if (ta !== tb)
            return tb - ta;
        return a.revisaoId < b.revisaoId ? -1 : a.revisaoId > b.revisaoId ? 1 : 0;
    });
    const retidas = [];
    const descartaveis = [];
    for (const rev of ordenadas) {
        const ehPonta = pontasIds.has(rev.revisaoId);
        const dentroDaJanela = Date.parse(rev.criadoEm) >= corteMs;
        const abaixoDoMinimo = retidas.length < limites.retencaoMinRevisoes;
        if (ehPonta || dentroDaJanela || abaixoDoMinimo) {
            retidas.push(rev);
        }
        else {
            descartaveis.push(rev);
        }
    }
    return { retidas, descartaveis };
}
/**
 * Seleciona anexos órfãos elegíveis para remoção segura.
 * Exige `listagemCompleta: true`, verifica referências em todas as revisões retidas
 * e respeita a margem para dispositivos offline (`margemOrfaoMs`).
 */
export function selecionarAnexosOrfaos(opcoes) {
    if (!opcoes.listagemCompleta)
        return [];
    const limites = opcoes.limites ?? LIMITES_SINCRONIZACAO_PADRAO;
    const referenciados = new Set();
    for (const rev of opcoes.revisoesRetidas) {
        for (const anexo of rev.anexos)
            referenciados.add(anexo.hash);
    }
    return opcoes.anexosRemotos.filter(obj => {
        if (obj.tipo !== 'anexo')
            return false;
        if (referenciados.has(obj.chaveLogica))
            return false;
        const criadoMs = Date.parse(obj.criadoEm);
        if (Number.isNaN(criadoMs))
            return false;
        return opcoes.agoraMs - criadoMs >= limites.margemOrfaoMs;
    });
}
