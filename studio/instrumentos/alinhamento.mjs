// @ts-check
// Alinhamento de grupos sincronizados em quadros do projeto (domínio puro: sem áudio real, I/O nem reamostragem).
//
// Convenções:
// - Linha do tempo do grupo: quadro 0 = início do grupo. O membro ocupa `[offsetFrames, offsetFrames + lengthFrames)`
//   e mostra os quadros `[trimStartFrames, trimStartFrames + lengthFrames)` da sua mídia, já na taxa do projeto.
// - Grupo normalizado: o início mais cedo dos membros é `paddingStartFrames` (silêncio inicial explícito) e
//   `lengthFrames = união dos intervalos + paddingStartFrames + paddingEndFrames`. As operações devolvem o
//   grupo normalizado e o `deslocamentoAplicado` (quadros somados a todos os offsets pela normalização).
// - Conversões de taxa partem sempre do valor absoluto na taxa original (`converterQuadrosEntreTaxas`, a
//   mesma regra da ST03: meio para cima, aritmética inteira) e nunca são encadeadas. Deslocamentos com sinal
//   convertem o módulo e reaplicam o sinal (meio para cima em módulo).
// - Atraso positivo: o membro chega depois da referência (`membro[n] = referencia[n - atraso]`).

import { converterComprimentoEntreTaxas, converterQuadrosEntreTaxas, ehDuracaoQuadrosValida, ehInteiroSeguro, ehQuadroValido } from '../tempo.mjs';
import { criarChaveDerivadoPcm } from '../recursos.mjs';

/** @typedef {import('./documento.mjs').Grupo} Grupo */
/** @typedef {import('./documento.mjs').MembroGrupo} MembroGrupo */
/** @typedef {{ codigo: string, caminho: string, mensagem: string }} ErroAlinhamento */
/** @typedef {{ ok: true, grupo: Grupo, deslocamentoAplicado: number } | { ok: false, erro: ErroAlinhamento }} ResultadoGrupo */

export const TOLERANCIA_DERIVA_PADRAO = 1;

export const CODIGOS_ALINHAMENTO = Object.freeze({
    MEMBRO_INEXISTENTE: 'MEMBRO_INEXISTENTE',
    MEMBRO_DUPLICADO: 'MEMBRO_DUPLICADO',
    MEMBRO_SEM_COMPRIMENTO: 'MEMBRO_SEM_COMPRIMENTO',
    PARAMETRO_INVALIDO: 'PARAMETRO_INVALIDO',
    ORIGEM_REMOVIDA: 'ORIGEM_REMOVIDA',
    ORIGEM_FORA_DO_RECORTE: 'ORIGEM_FORA_DO_RECORTE',
    GRUPO_VAZIO: 'GRUPO_VAZIO',
    GRUPO_NAO_NORMALIZADO: 'GRUPO_NAO_NORMALIZADO',
    PCM_AUSENTE: 'PCM_AUSENTE',
});

/** @param {string} codigo @param {string} mensagem @param {string} [caminho] @returns {{ ok: false, erro: ErroAlinhamento }} */
const falha = (codigo, mensagem, caminho = '$') => ({ ok: false, erro: { codigo, caminho, mensagem } });

// ---------------------------------------------------------------------------
// Conversão de taxa (só quadros)
// ---------------------------------------------------------------------------

/**
 * Posição absoluta (>= 0) da taxa original para a do projeto.
 * @param {number} quadrosOrigem
 * @param {number} taxaOrigem
 * @param {number} taxaProjeto
 */
export function converterPosicaoParaProjeto(quadrosOrigem, taxaOrigem, taxaProjeto) {
    return converterQuadrosEntreTaxas(quadrosOrigem, taxaOrigem, taxaProjeto);
}

/**
 * Deslocamento com sinal: converte o módulo e reaplica o sinal.
 * @param {number} deslocamentoOrigem inteiro seguro com sinal
 * @param {number} taxaOrigem
 * @param {number} taxaProjeto
 */
export function converterDeslocamentoParaProjeto(deslocamentoOrigem, taxaOrigem, taxaProjeto) {
    if (!ehInteiroSeguro(deslocamentoOrigem)) throw new RangeError(`Deslocamento inválido: ${deslocamentoOrigem}`);
    const modulo = converterQuadrosEntreTaxas(Math.abs(deslocamentoOrigem), taxaOrigem, taxaProjeto);
    return deslocamentoOrigem < 0 ? -modulo : modulo;
}

/**
 * Membro em quadros do projeto a partir de valores absolutos na taxa original da mídia. Guarda a chave da
 * variante PCM na taxa do projeto (identificação do ST03; nenhum áudio é reamostrado aqui).
 * @param {{ sourceId: string, role: string, hash?: string, originalSampleRate: number, originalFrames: number, offsetOriginalFrames?: number, trimStartOriginalFrames?: number }} dados
 * @param {number} taxaProjeto
 * @returns {MembroGrupo}
 */
export function criarMembroAlinhado(dados, taxaProjeto) {
    /** @type {MembroGrupo} */
    const membro = {
        sourceId: dados.sourceId,
        role: dados.role,
        offsetFrames: converterDeslocamentoParaProjeto(dados.offsetOriginalFrames ?? 0, dados.originalSampleRate, taxaProjeto),
        lengthFrames: converterComprimentoEntreTaxas(dados.originalFrames, dados.originalSampleRate, taxaProjeto),
        originalSampleRate: dados.originalSampleRate,
        originalFrames: dados.originalFrames,
    };
    const trim = converterQuadrosEntreTaxas(dados.trimStartOriginalFrames ?? 0, dados.originalSampleRate, taxaProjeto);
    if (trim > 0) membro.trimStartFrames = trim;
    if (dados.hash !== undefined) membro.variantKey = criarChaveDerivadoPcm({ hash: dados.hash, sampleRate: taxaProjeto });
    return membro;
}

// ---------------------------------------------------------------------------
// União, normalização e operações de grupo
// ---------------------------------------------------------------------------

/**
 * União `[inicio, fim)` dos membros que têm offset e comprimento válidos; `null` se nenhum.
 * @param {MembroGrupo[]} membros
 * @returns {{ inicio: number, fim: number, comprimento: number } | null}
 */
export function uniaoDosMembros(membros) {
    let inicio = Infinity;
    let fim = -Infinity;
    for (const m of membros) {
        if (!ehInteiroSeguro(m?.offsetFrames) || !ehDuracaoQuadrosValida(m?.lengthFrames)) continue;
        inicio = Math.min(inicio, m.offsetFrames);
        fim = Math.max(fim, m.offsetFrames + /** @type {number} */ (m.lengthFrames));
    }
    return inicio === Infinity ? null : { inicio, fim, comprimento: fim - inicio };
}

/**
 * Normaliza: o início mais cedo vira `paddingStartFrames` e o comprimento é união + paddings.
 * Exige que todos os membros tenham `lengthFrames`.
 * @param {Grupo} grupo
 * @returns {ResultadoGrupo}
 */
export function normalizarGrupo(grupo) {
    if (grupo.members.length === 0) return falha(CODIGOS_ALINHAMENTO.GRUPO_VAZIO, 'O grupo não tem membros.', '$.members');
    const semComprimento = grupo.members.findIndex((m) => !ehDuracaoQuadrosValida(m.lengthFrames));
    if (semComprimento >= 0) return falha(CODIGOS_ALINHAMENTO.MEMBRO_SEM_COMPRIMENTO, `O membro "${grupo.members[semComprimento].sourceId}" não tem lengthFrames.`, `$.members[${semComprimento}].lengthFrames`);
    const uniao = /** @type {NonNullable<ReturnType<typeof uniaoDosMembros>>} */ (uniaoDosMembros(grupo.members));
    const paddingStart = grupo.paddingStartFrames ?? 0;
    const paddingEnd = grupo.paddingEndFrames ?? 0;
    const deslocamentoAplicado = paddingStart - uniao.inicio;
    return {
        ok: true,
        deslocamentoAplicado,
        grupo: {
            ...structuredClone(grupo),
            members: grupo.members.map((m) => ({ ...structuredClone(m), offsetFrames: m.offsetFrames + deslocamentoAplicado })),
            paddingStartFrames: paddingStart,
            paddingEndFrames: paddingEnd,
            lengthFrames: uniao.comprimento + paddingStart + paddingEnd,
        },
    };
}

/** Comprimento comum do grupo (união + paddings), sem alterar nada. @param {Grupo} grupo */
export function comprimentoComum(grupo) {
    const r = normalizarGrupo(grupo);
    return r.ok ? r.grupo.lengthFrames : null;
}

/**
 * Cria um grupo normalizado a partir de membros em quadros do projeto.
 * @param {{ id: string, name?: string, composition: Grupo['composition'], members: MembroGrupo[], originSourceId: string, sampleRate: number, paddingStartFrames?: number, paddingEndFrames?: number }} dados
 * @returns {ResultadoGrupo}
 */
export function criarGrupoAlinhado(dados) {
    const ids = new Set(dados.members.map((m) => m.sourceId));
    if (ids.size !== dados.members.length) return falha(CODIGOS_ALINHAMENTO.MEMBRO_DUPLICADO, 'Fonte repetida no grupo.', '$.members');
    if (!ids.has(dados.originSourceId)) return falha(CODIGOS_ALINHAMENTO.MEMBRO_INEXISTENTE, `A origem "${dados.originSourceId}" não é membro do grupo.`, '$.originSourceId');
    return normalizarGrupo({ ...structuredClone(dados), lengthFrames: 1 });
}

/** @param {Grupo} grupo @param {string} sourceId */
const indiceDe = (grupo, sourceId) => grupo.members.findIndex((m) => m.sourceId === sourceId);

/**
 * Escolhe a origem comum (referência de medição); não move membros.
 * @param {Grupo} grupo
 * @param {string} sourceId
 * @returns {ResultadoGrupo}
 */
export function definirOrigem(grupo, sourceId) {
    if (indiceDe(grupo, sourceId) < 0) return falha(CODIGOS_ALINHAMENTO.MEMBRO_INEXISTENTE, `"${sourceId}" não é membro do grupo.`, '$.sourceId');
    return { ok: true, grupo: { ...structuredClone(grupo), originSourceId: sourceId }, deslocamentoAplicado: 0 };
}

/**
 * Soma `deltaFrames` (inteiro com sinal) ao offset do membro e renormaliza. Não estica nem reamostra.
 * @param {Grupo} grupo
 * @param {string} sourceId
 * @param {number} deltaFrames
 * @returns {ResultadoGrupo}
 */
export function deslocarMembro(grupo, sourceId, deltaFrames) {
    const i = indiceDe(grupo, sourceId);
    if (i < 0) return falha(CODIGOS_ALINHAMENTO.MEMBRO_INEXISTENTE, `"${sourceId}" não é membro do grupo.`, '$.sourceId');
    if (!ehInteiroSeguro(deltaFrames) || !ehInteiroSeguro(grupo.members[i].offsetFrames + deltaFrames)) return falha(CODIGOS_ALINHAMENTO.PARAMETRO_INVALIDO, 'deltaFrames deve ser um inteiro seguro com sinal.', '$.deltaFrames');
    const copia = structuredClone(grupo);
    copia.members[i].offsetFrames += deltaFrames;
    return normalizarGrupo(copia);
}

/**
 * Define o padding explícito de silêncio no início e no fim.
 * @param {Grupo} grupo
 * @param {{ inicioFrames?: number, fimFrames?: number }} padding
 * @returns {ResultadoGrupo}
 */
export function definirPadding(grupo, padding) {
    const inicio = padding.inicioFrames ?? grupo.paddingStartFrames ?? 0;
    const fim = padding.fimFrames ?? grupo.paddingEndFrames ?? 0;
    if (!ehQuadroValido(inicio) || !ehQuadroValido(fim)) return falha(CODIGOS_ALINHAMENTO.PARAMETRO_INVALIDO, 'O padding deve ser um inteiro seguro >= 0.', '$.padding');
    return normalizarGrupo({ ...structuredClone(grupo), paddingStartFrames: inicio, paddingEndFrames: fim });
}

/**
 * @param {Grupo} grupo
 * @param {MembroGrupo} membro
 * @returns {ResultadoGrupo}
 */
export function adicionarMembro(grupo, membro) {
    if (indiceDe(grupo, membro.sourceId) >= 0) return falha(CODIGOS_ALINHAMENTO.MEMBRO_DUPLICADO, `"${membro.sourceId}" já é membro do grupo.`, '$.sourceId');
    return normalizarGrupo({ ...structuredClone(grupo), members: [...structuredClone(grupo.members), structuredClone(membro)] });
}

/**
 * Remove um membro (a origem não pode ser removida: escolha outra antes). Os demais conservam o alinhamento
 * relativo; o comprimento comum é recalculado.
 * @param {Grupo} grupo
 * @param {string} sourceId
 * @returns {ResultadoGrupo}
 */
export function removerMembro(grupo, sourceId) {
    if (indiceDe(grupo, sourceId) < 0) return falha(CODIGOS_ALINHAMENTO.MEMBRO_INEXISTENTE, `"${sourceId}" não é membro do grupo.`, '$.sourceId');
    if (grupo.originSourceId === sourceId) return falha(CODIGOS_ALINHAMENTO.ORIGEM_REMOVIDA, 'A origem do grupo não pode ser removida; escolha outra origem antes.', '$.sourceId');
    return normalizarGrupo({ ...structuredClone(grupo), members: structuredClone(grupo.members.filter((m) => m.sourceId !== sourceId)) });
}

/**
 * Recorta o grupo no intervalo `[inicio, fim)` da sua linha do tempo (grupo normalizado), preservando o
 * alinhamento: cada membro mantém a relação quadro de grupo -> quadro de mídia (usa `trimStartFrames`).
 * Membros sem quadros no recorte saem do grupo e são listados em `descartados`. O novo grupo começa no
 * quadro `inicio`; o silêncio antes/depois dos membros vira padding explícito.
 * @param {Grupo} grupo
 * @param {number} inicio
 * @param {number} fim
 * @returns {{ ok: true, grupo: Grupo, descartados: string[] } | { ok: false, erro: ErroAlinhamento }}
 */
export function recortarGrupo(grupo, inicio, fim) {
    const normal = normalizarGrupo(grupo);
    if (!normal.ok) return normal;
    const g = normal.grupo;
    if (!ehQuadroValido(inicio) || !ehQuadroValido(fim) || inicio >= fim || fim > g.lengthFrames) {
        return falha(CODIGOS_ALINHAMENTO.PARAMETRO_INVALIDO, `Recorte inválido [${inicio}, ${fim}) para um grupo de ${g.lengthFrames} quadros.`, '$.intervalo');
    }
    /** @type {MembroGrupo[]} */
    const membros = [];
    /** @type {string[]} */
    const descartados = [];
    for (const m of g.members) {
        const mInicio = m.offsetFrames;
        const mFim = mInicio + /** @type {number} */ (m.lengthFrames);
        const a = Math.max(mInicio, inicio);
        const b = Math.min(mFim, fim);
        if (a >= b) {
            descartados.push(m.sourceId);
            continue;
        }
        const novo = { ...structuredClone(m), offsetFrames: a - inicio, lengthFrames: b - a };
        const trim = (m.trimStartFrames ?? 0) + (a - mInicio);
        if (trim > 0) novo.trimStartFrames = trim;
        membros.push(novo);
    }
    if (descartados.includes(g.originSourceId)) return falha(CODIGOS_ALINHAMENTO.ORIGEM_FORA_DO_RECORTE, 'A origem do grupo não tem quadros no recorte.', '$.intervalo');
    const uniao = /** @type {NonNullable<ReturnType<typeof uniaoDosMembros>>} */ (uniaoDosMembros(membros));
    return {
        ok: true,
        descartados,
        grupo: { ...structuredClone(g), members: membros, paddingStartFrames: uniao.inicio, paddingEndFrames: fim - inicio - uniao.fim, lengthFrames: fim - inicio },
    };
}

// ---------------------------------------------------------------------------
// Medição de atraso e deriva
// ---------------------------------------------------------------------------

/**
 * Atraso inteiro do membro em relação à referência por correlação cruzada `r[d] = sum ref[n] * membro[n + d]`
 * em `d` de `-janelaMaxima` a `+janelaMaxima`. Empate: menor `|d|`, e entre `+d` e `-d` o positivo. Com
 * impulsos conhecidos; não infere nada por nome ou duração. `confianca = pico / (pico + max(0, segundoPico))`
 * (1 = pico único); sem pico positivo o atraso é `null`.
 * @param {Float32Array} referencia
 * @param {Float32Array} membro
 * @param {{ janelaMaxima: number }} opcoes
 * @returns {{ atrasoFrames: number | null, pico: number, segundoPico: number, confianca: number | null }}
 */
export function medirAtraso(referencia, membro, { janelaMaxima }) {
    if (!ehQuadroValido(janelaMaxima)) throw new RangeError(`janelaMaxima inválida: ${janelaMaxima}`);
    /** @type {number[]} */
    const naoNulos = [];
    for (let n = 0; n < referencia.length; n++) if (referencia[n] !== 0) naoNulos.push(n);
    /** @param {number} d */
    const correlacao = (d) => {
        let soma = 0;
        for (const n of naoNulos) {
            const j = n + d;
            if (j >= 0 && j < membro.length) soma += referencia[n] * membro[j];
        }
        return soma;
    };
    /** @type {Array<[number, number]>} [atraso, correlação] em ordem de preferência (|d| crescente, positivo primeiro) */
    const candidatos = [];
    for (let k = 0; k <= janelaMaxima; k++) {
        candidatos.push([k, correlacao(k)]);
        if (k > 0) candidatos.push([-k, correlacao(-k)]);
    }
    let melhor = candidatos[0];
    for (const c of candidatos) if (c[1] > melhor[1]) melhor = c;
    if (!(melhor[1] > 0)) return { atrasoFrames: null, pico: Math.max(0, melhor[1]), segundoPico: 0, confianca: null };
    const segundo = Math.max(0, ...candidatos.filter((c) => Math.abs(c[0] - melhor[0]) > 1).map((c) => c[1]));
    return { atrasoFrames: melhor[0], pico: melhor[1], segundoPico: segundo, confianca: melhor[1] / (melhor[1] + segundo) };
}

/**
 * Deriva = atraso no fim - atraso no início, em quadros. Só relata: não corrige nem estica. Com atraso
 * indisponível (`null`), `excede` é `null` (não aceitar como sincronizado sem medição).
 * @param {number | null} atrasoInicio
 * @param {number | null} atrasoFim
 * @param {{ tolerancia?: number }} [opcoes]
 * @returns {{ derivaFrames: number | null, excede: boolean | null, tolerancia: number }}
 */
export function avaliarDeriva(atrasoInicio, atrasoFim, opcoes = {}) {
    const tolerancia = opcoes.tolerancia ?? TOLERANCIA_DERIVA_PADRAO;
    if (atrasoInicio === null || atrasoFim === null) return { derivaFrames: null, excede: null, tolerancia };
    const derivaFrames = atrasoFim - atrasoInicio;
    return { derivaFrames, excede: Math.abs(derivaFrames) > tolerancia, tolerancia };
}

// ---------------------------------------------------------------------------
// Mixagem de verificação
// ---------------------------------------------------------------------------

/**
 * Soma os membros alinhados em um buffer de `grupo.lengthFrames` quadros por canal (canais = o máximo entre
 * os membros; canal ausente no membro não contribui). O PCM já deve estar na taxa do projeto; mídia mais
 * curta que `trim + length` conta como silêncio. Soma em duplo e converte no fim. Só para verificação.
 * @param {Grupo} grupo normalizado (início mais cedo = `paddingStartFrames`)
 * @param {Map<string, Float32Array[]>} pcmPorFonte
 * @returns {{ ok: true, canais: Float32Array[] } | { ok: false, erro: ErroAlinhamento }}
 */
export function somarGrupoAlinhado(grupo, pcmPorFonte) {
    const normal = normalizarGrupo(grupo);
    if (!normal.ok) return normal;
    if (normal.deslocamentoAplicado !== 0 || normal.grupo.lengthFrames !== grupo.lengthFrames) {
        return falha(CODIGOS_ALINHAMENTO.GRUPO_NAO_NORMALIZADO, 'O grupo não está normalizado (offsets, paddings ou lengthFrames divergem): normalize antes de somar.');
    }
    let numeroCanais = 0;
    for (const m of grupo.members) {
        const pcm = pcmPorFonte.get(m.sourceId);
        if (!pcm || pcm.length === 0) return falha(CODIGOS_ALINHAMENTO.PCM_AUSENTE, `Sem PCM para o membro "${m.sourceId}".`, '$.pcm');
        numeroCanais = Math.max(numeroCanais, pcm.length);
    }
    const acumulado = Array.from({ length: numeroCanais }, () => new Float64Array(grupo.lengthFrames));
    for (const m of grupo.members) {
        const pcm = /** @type {Float32Array[]} */ (pcmPorFonte.get(m.sourceId));
        const trim = m.trimStartFrames ?? 0;
        pcm.forEach((canal, c) => {
            const quantos = Math.min(/** @type {number} */ (m.lengthFrames), canal.length - trim);
            for (let i = 0; i < quantos; i++) acumulado[c][m.offsetFrames + i] += canal[trim + i];
        });
    }
    return { ok: true, canais: acumulado.map((c) => Float32Array.from(c)) };
}
