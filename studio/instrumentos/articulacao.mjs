// @ts-check
// Perfis explícitos de articulação de destino (IN17). Domínio puro, sem DOM, sem Web Audio, sem I/O.
//
// Capacidades modeladas como perfis editáveis:
// - extensão MIDI (registro explícito de limites ou transposição mínima por oitavas, nunca descarte silencioso);
// - respiração artificial em frases longas (exige prévia confirmada: bloqueia com `RESPIRACAO_REQUER_PREVIA`);
// - ataque lento (antecipação determinística com proteção da origem em quadro 0);
// - legato (extensão de duração até o próximo ataque da mesma voz dentro da frase);
// - vibrato (curva determinística de CC1/modulação);
// - glide / pitch-bend (rampa determinística de pitch-bend com registro de limite do alcance em semitons).
//
// O perfil `neutro` é identidade exata (conserva notas e controles bit-a-bit).
// Toda aplicação no documento passa por `transacao` (`revisoes.mjs`), devolvendo `direta`/`inversa` para
// desfazer com restauração exata. `dobrarLinha: true` cria nova partitura independente e nova receita derivada
// sem alterar nem substituir a partitura/receita original.

import { clonarProjeto } from '../projeto.mjs';
import { ehInteiroSeguro, ehQuadroValido, ehTaxaAmostragemValida } from '../tempo.mjs';
import { lerExtensaoInstrumentos } from './documento.mjs';
import { novoId, transacao } from './revisoes.mjs';

/**
 * @typedef {import('./documento.mjs').Nota} Nota
 * @typedef {import('./documento.mjs').ControleTemporal} ControleTemporal
 * @typedef {import('./documento.mjs').Partitura} Partitura
 * @typedef {import('./documento.mjs').Receita} Receita
 * @typedef {import('./revisoes.mjs').ComandoExtensaoInstrumentos} ComandoExtensaoInstrumentos
 */

/**
 * @typedef {Object} ExtensaoMidi
 * @property {number} min Altura MIDI mínima confortável (0-127).
 * @property {number} max Altura MIDI máxima confortável (0-127).
 */

/**
 * @typedef {Object} ConfigVibrato
 * @property {number} taxaHz Frequência de referência do vibrato (> 0).
 * @property {number} profundidadeCents Profundidade em cents (>= 0).
 */

/**
 * @typedef {Object} PerfilArticulacao
 * @property {string} id
 * @property {string} nome
 * @property {ExtensaoMidi | null} extensaoMidi
 * @property {number} ataqueLentoMs
 * @property {boolean} legato
 * @property {number} [glideMs]
 * @property {ConfigVibrato | null} vibrato
 * @property {number | null} respiracaoMaxSeg
 * @property {number} [respiracaoPausaMs]
 * @property {number} pitchBendSemitons
 */

/**
 * @typedef {{ startFrame: number, endFrame: number }} IntervaloFrase
 * @typedef {'registrar-limite' | 'transpor-oitava'} PoliticaExtensao
 * @typedef {{ codigo: string, caminho: string, mensagem: string }} ErroArticulacao
 * @typedef {{ codigo: string, notaId?: string, mensagem: string, detalhes?: Record<string, unknown> }} RegistroArticulacao
 */

/**
 * @typedef {Object} NotaForaExtensao
 * @property {string} id
 * @property {number} pitchOriginal
 * @property {number} pitchFinal
 * @property {number} min
 * @property {number} max
 * @property {'abaixo' | 'acima'} direcao
 * @property {number} oitavasTranspostas
 */

/**
 * @typedef {Object} ItemPreviaRespiracao
 * @property {string} notaId
 * @property {number} canal
 * @property {number} startFrame
 * @property {number} duracaoAntesFrames
 * @property {number} duracaoDepoisFrames
 * @property {number} encurtamentoFrames
 * @property {string} motivo
 */

export const CC_MODULACAO = 1;
const PAUSA_RESPIRACAO_PADRAO_MS = 120;
const PITCH_BEND_MAX = 8191;
const PITCH_BEND_MIN = -8192;

export const CODIGOS_ARTICULACAO = Object.freeze({
    PARTITURA_INVALIDA: 'PARTITURA_INVALIDA',
    PARTITURA_INEXISTENTE: 'PARTITURA_INEXISTENTE',
    PERFIL_INVALIDO: 'PERFIL_INVALIDO',
    FRASE_INVALIDA: 'FRASE_INVALIDA',
    OPCAO_INVALIDA: 'OPCAO_INVALIDA',
    RESPIRACAO_REQUER_PREVIA: 'RESPIRACAO_REQUER_PREVIA',
    EXTENSAO_EXCEDIDA: 'EXTENSAO_EXCEDIDA',
    EXTENSAO_TRANSPOSTA: 'EXTENSAO_TRANSPOSTA',
    ATAQUE_LIMITADO_ORIGEM: 'ATAQUE_LIMITADO_ORIGEM',
    GLIDE_LIMITADO_BEND: 'GLIDE_LIMITADO_BEND',
    RESPIRACAO_APLICADA: 'RESPIRACAO_APLICADA',
    EXTENSAO_BLOQUEADA: 'EXTENSAO_BLOQUEADA',
});

const K = CODIGOS_ARTICULACAO;

/**
 * Catálogo editável de perfis explícitos de destino.
 * Cada entrada pode ser usada diretamente por ID ou clonada/customizada antes de planejar.
 * @type {Record<string, PerfilArticulacao>}
 */
export const PERFIS_ARTICULACAO = {
    neutro: {
        id: 'neutro',
        nome: 'Neutro',
        extensaoMidi: null,
        ataqueLentoMs: 0,
        legato: false,
        glideMs: 0,
        vibrato: null,
        respiracaoMaxSeg: null,
        pitchBendSemitons: 2,
    },
    cordas: {
        id: 'cordas',
        nome: 'Cordas',
        extensaoMidi: { min: 40, max: 96 },
        ataqueLentoMs: 65,
        legato: true,
        glideMs: 0,
        vibrato: { taxaHz: 5.5, profundidadeCents: 18 },
        respiracaoMaxSeg: 8,
        pitchBendSemitons: 2,
    },
    'sintetizador-baixo': {
        id: 'sintetizador-baixo',
        nome: 'Sintetizador baixo',
        extensaoMidi: { min: 28, max: 67 },
        ataqueLentoMs: 0,
        legato: true,
        glideMs: 35,
        vibrato: null,
        respiracaoMaxSeg: null,
        pitchBendSemitons: 2,
    },
    sopro: {
        id: 'sopro',
        nome: 'Sopro',
        extensaoMidi: { min: 46, max: 82 },
        ataqueLentoMs: 35,
        legato: true,
        glideMs: 0,
        vibrato: { taxaHz: 5.0, profundidadeCents: 15 },
        respiracaoMaxSeg: 4.5,
        pitchBendSemitons: 2,
    },
};

/**
 * @param {string} codigo
 * @param {string} caminho
 * @param {string} mensagem
 * @returns {{ ok: false, erro: ErroArticulacao }}
 */
const falha = (codigo, caminho, mensagem) => ({ ok: false, erro: { codigo, caminho, mensagem } });

/** @param {number} ms @param {number} sampleRate */
const msParaQuadros = (ms, sampleRate) => Math.floor((ms / 1000) * sampleRate + 0.5);

/** @param {number} v @param {number} min @param {number} max */
const limitar = (v, min, max) => Math.min(max, Math.max(min, v));

/**
 * Resolve um perfil por ID (do catálogo `PERFIS_ARTICULACAO`) ou valida um objeto de perfil editado.
 * @param {string | PerfilArticulacao} entrada
 * @returns {{ ok: true, perfil: PerfilArticulacao } | { ok: false, erro: ErroArticulacao }}
 */
export function resolverPerfilArticulacao(entrada) {
    const bruto = typeof entrada === 'string' ? PERFIS_ARTICULACAO[entrada] : entrada;
    if (!bruto || typeof bruto !== 'object') {
        return falha(K.PERFIL_INVALIDO, 'perfil', `Perfil de articulação desconhecido ou inválido: "${String(entrada)}".`);
    }
    if (typeof bruto.id !== 'string' || bruto.id.trim().length === 0) {
        return falha(K.PERFIL_INVALIDO, 'perfil.id', 'perfil.id deve ser uma string não vazia.');
    }
    if (bruto.extensaoMidi !== null && bruto.extensaoMidi !== undefined) {
        const { min, max } = bruto.extensaoMidi;
        if (!ehInteiroSeguro(min) || !ehInteiroSeguro(max) || min < 0 || max > 127 || min > max) {
            return falha(K.PERFIL_INVALIDO, 'perfil.extensaoMidi', 'extensaoMidi deve ter min e max inteiros em 0..127 com min <= max.');
        }
    }
    if (typeof bruto.ataqueLentoMs !== 'number' || !Number.isFinite(bruto.ataqueLentoMs) || bruto.ataqueLentoMs < 0) {
        return falha(K.PERFIL_INVALIDO, 'perfil.ataqueLentoMs', 'ataqueLentoMs deve ser um número >= 0.');
    }
    if (typeof bruto.legato !== 'boolean') {
        return falha(K.PERFIL_INVALIDO, 'perfil.legato', 'legato deve ser booleano.');
    }
    const glideMs = bruto.glideMs ?? 0;
    if (typeof glideMs !== 'number' || !Number.isFinite(glideMs) || glideMs < 0) {
        return falha(K.PERFIL_INVALIDO, 'perfil.glideMs', 'glideMs deve ser um número >= 0.');
    }
    if (bruto.vibrato !== null && bruto.vibrato !== undefined) {
        if (typeof bruto.vibrato.taxaHz !== 'number' || !Number.isFinite(bruto.vibrato.taxaHz) || bruto.vibrato.taxaHz <= 0
            || typeof bruto.vibrato.profundidadeCents !== 'number' || !Number.isFinite(bruto.vibrato.profundidadeCents) || bruto.vibrato.profundidadeCents < 0) {
            return falha(K.PERFIL_INVALIDO, 'perfil.vibrato', 'vibrato exige taxaHz > 0 e profundidadeCents >= 0.');
        }
    }
    if (bruto.respiracaoMaxSeg !== null && bruto.respiracaoMaxSeg !== undefined) {
        if (typeof bruto.respiracaoMaxSeg !== 'number' || !Number.isFinite(bruto.respiracaoMaxSeg) || bruto.respiracaoMaxSeg <= 0) {
            return falha(K.PERFIL_INVALIDO, 'perfil.respiracaoMaxSeg', 'respiracaoMaxSeg deve ser um número > 0 ou null.');
        }
    }
    const pitchBendSemitons = bruto.pitchBendSemitons ?? 2;
    if (typeof pitchBendSemitons !== 'number' || !Number.isFinite(pitchBendSemitons) || pitchBendSemitons <= 0) {
        return falha(K.PERFIL_INVALIDO, 'perfil.pitchBendSemitons', 'pitchBendSemitons deve ser um número > 0.');
    }
    const respiracaoPausaMs = bruto.respiracaoPausaMs ?? PAUSA_RESPIRACAO_PADRAO_MS;
    if (typeof respiracaoPausaMs !== 'number' || !Number.isFinite(respiracaoPausaMs) || respiracaoPausaMs <= 0) {
        return falha(K.PERFIL_INVALIDO, 'perfil.respiracaoPausaMs', 'respiracaoPausaMs deve ser um número > 0.');
    }
    /** @type {PerfilArticulacao} */
    const perfil = {
        id: bruto.id,
        nome: typeof bruto.nome === 'string' && bruto.nome.trim().length > 0 ? bruto.nome : bruto.id,
        extensaoMidi: bruto.extensaoMidi ? { min: bruto.extensaoMidi.min, max: bruto.extensaoMidi.max } : null,
        ataqueLentoMs: bruto.ataqueLentoMs,
        legato: bruto.legato,
        glideMs,
        vibrato: bruto.vibrato ? { taxaHz: bruto.vibrato.taxaHz, profundidadeCents: bruto.vibrato.profundidadeCents } : null,
        respiracaoMaxSeg: bruto.respiracaoMaxSeg ?? null,
        respiracaoPausaMs,
        pitchBendSemitons,
    };
    return { ok: true, perfil };
}

/**
 * Gera um ID determinístico livre dentro de `usados`.
 * @param {Set<string>} usados
 * @param {string} base
 */
function idControleLivre(usados, base) {
    if (!usados.has(base)) {
        usados.add(base);
        return base;
    }
    for (let i = 2; i < 100000; i++) {
        const candidato = `${base}-${i}`;
        if (!usados.has(candidato)) {
            usados.add(candidato);
            return candidato;
        }
    }
    throw new Error(`Não foi possível gerar ID único para controle "${base}".`);
}

/**
 * Calcula a transposição mínima em oitavas (múltiplos de 12) para aproximar `pitch` de `[min, max]`.
 * Nunca descarta a nota; respeita sempre 0..127.
 * @param {number} pitch
 * @param {number} min
 * @param {number} max
 */
function transporMinimoOitavas(pitch, min, max) {
    let atual = pitch;
    let oitavas = 0;
    while (atual < min && atual + 12 <= 127) {
        atual += 12;
        oitavas += 1;
    }
    while (atual > max && atual - 12 >= 0) {
        atual -= 12;
        oitavas -= 1;
    }
    return { pitchFinal: atual, oitavasTranspostas: oitavas };
}

/**
 * Planeja uma adaptação de articulação sem mutar a partitura.
 *
 * - Perfil `neutro` devolve cópia exata (identidade de notas e controles, zero alterações).
 * - `frase` opcional `{ startFrame, endFrame }` limita a transformação à frase `[startFrame, endFrame)`,
 *   preservando notas externas intactas.
 * - Extensão: detecta `notasForaExtensao`; `'registrar-limite'` mantém notas e registra limites;
 *   `'transpor-oitava'` transpõe o mínimo de oitavas para caber e registra cada ajuste.
 * - Respiração artificial: quando `respiracaoMaxSeg` exige encurtar frases longas, calcula `previaRespiracao`
 *   e bloqueia com `RESPIRACAO_REQUER_PREVIA` se `!confirmarRespiracao`.
 *
 * @param {{
 *   partitura: Partitura,
 *   perfil: string | PerfilArticulacao,
 *   frase?: IntervaloFrase,
 *   confirmarRespiracao?: boolean,
 *   politicaExtensao?: PoliticaExtensao,
 * }} opcoes
 */
export function planejarAdaptacaoArticulacao({
    partitura,
    perfil,
    frase,
    confirmarRespiracao = false,
    politicaExtensao = 'registrar-limite',
}) {
    if (!partitura || typeof partitura !== 'object' || !Array.isArray(partitura.notes) || !Array.isArray(partitura.controls) || !ehTaxaAmostragemValida(partitura.sampleRate)) {
        return falha(K.PARTITURA_INVALIDA, 'partitura', 'Partitura inválida: exige sampleRate válido e listas notes/controls.');
    }
    if (politicaExtensao !== 'registrar-limite' && politicaExtensao !== 'transpor-oitava') {
        return falha(K.OPCAO_INVALIDA, 'politicaExtensao', "politicaExtensao deve ser 'registrar-limite' ou 'transpor-oitava'.");
    }
    if (typeof confirmarRespiracao !== 'boolean') {
        return falha(K.OPCAO_INVALIDA, 'confirmarRespiracao', 'confirmarRespiracao deve ser booleano.');
    }
    if (frase !== undefined) {
        if (!frase || typeof frase !== 'object' || !ehQuadroValido(frase.startFrame) || !ehQuadroValido(frase.endFrame) || frase.startFrame >= frase.endFrame) {
            return falha(K.FRASE_INVALIDA, 'frase', 'frase deve ser { startFrame, endFrame } com quadros válidos e startFrame < endFrame.');
        }
    }

    const resPerfil = resolverPerfilArticulacao(perfil);
    if (!resPerfil.ok) return resPerfil;
    const p = resPerfil.perfil;

    const notasCopia = /** @type {Nota[]} */ (clonarProjeto(partitura.notes));
    const controlesCopia = /** @type {ControleTemporal[]} */ (clonarProjeto(partitura.controls));

    // Perfil neutro: identidade bit-a-bit exata.
    if (p.id === 'neutro') {
        return {
            ok: /** @type {const} */ (true),
            neutro: true,
            semMudanca: true,
            perfil: p,
            partitura: { ...clonarProjeto(partitura), notes: notasCopia, controls: controlesCopia },
            notas: notasCopia,
            controles: controlesCopia,
            notasForaExtensao: /** @type {NotaForaExtensao[]} */ ([]),
            previaRespiracao: /** @type {ItemPreviaRespiracao[]} */ ([]),
            limites: /** @type {RegistroArticulacao[]} */ ([]),
            avisos: /** @type {RegistroArticulacao[]} */ ([]),
            controlesAdicionados: /** @type {ControleTemporal[]} */ ([]),
            notasAlteradasIds: /** @type {string[]} */ ([]),
            parametrosAplicados: {
                perfilId: p.id,
                politicaExtensao,
                confirmarRespiracao,
                ataqueLentoFrames: 0,
                legato: false,
                glideFrames: 0,
                vibratoValorCC1: null,
                respiracaoMaxFrames: null,
                frase: frase ? { startFrame: frase.startFrame, endFrame: frase.endFrame } : null,
            },
        };
    }

    const sr = partitura.sampleRate;
    const ataqueLentoFrames = p.ataqueLentoMs > 0 ? msParaQuadros(p.ataqueLentoMs, sr) : 0;
    const glideFrames = (p.glideMs ?? 0) > 0 ? Math.max(1, msParaQuadros(p.glideMs ?? 0, sr)) : 0;
    const respiracaoMaxFrames = p.respiracaoMaxSeg !== null ? Math.max(1, Math.floor(p.respiracaoMaxSeg * sr + 0.5)) : null;
    const respiracaoPausaFrames = Math.max(1, msParaQuadros(p.respiracaoPausaMs ?? PAUSA_RESPIRACAO_PADRAO_MS, sr));
    const vibratoValorCC1 = p.vibrato && p.vibrato.profundidadeCents > 0
        ? limitar(Math.floor((p.vibrato.profundidadeCents / 50) * 127 + 0.5), 1, 127)
        : null;

    /** @param {Nota} n */
    const naFrase = (n) => frase === undefined || (n.startFrame >= frase.startFrame && n.startFrame < frase.endFrame);
    const alvos = notasCopia.filter(naFrase);
    /** @type {Set<string>} */
    const alteradas = new Set();
    /** @type {NotaForaExtensao[]} */
    const notasForaExtensao = [];
    /** @type {RegistroArticulacao[]} */
    const limites = [];
    /** @type {RegistroArticulacao[]} */
    const avisos = [];

    // 1. Extensão MIDI: detecta todas as notas fora da faixa confortável do perfil.
    if (p.extensaoMidi) {
        const { min, max } = p.extensaoMidi;
        for (const n of alvos) {
            if (n.pitch >= min && n.pitch <= max) continue;
            const direcao = n.pitch < min ? 'abaixo' : 'acima';
            const pitchOriginal = n.pitch;
            if (politicaExtensao === 'transpor-oitava') {
                const { pitchFinal, oitavasTranspostas } = transporMinimoOitavas(pitchOriginal, min, max);
                if (pitchFinal !== pitchOriginal) {
                    n.pitch = pitchFinal;
                    alteradas.add(n.id);
                }
                notasForaExtensao.push({ id: n.id, pitchOriginal, pitchFinal, min, max, direcao, oitavasTranspostas });
                const reg = {
                    codigo: K.EXTENSAO_TRANSPOSTA,
                    notaId: n.id,
                    mensagem: `Nota "${n.id}" (${pitchOriginal}) transposta em ${oitavasTranspostas} oitava(s) para ${pitchFinal} (extensão ${min}–${max}).`,
                    detalhes: { pitchOriginal, pitchFinal, min, max, oitavasTranspostas },
                };
                limites.push(reg);
                avisos.push(reg);
            } else {
                notasForaExtensao.push({ id: n.id, pitchOriginal, pitchFinal: pitchOriginal, min, max, direcao, oitavasTranspostas: 0 });
                const reg = {
                    codigo: K.EXTENSAO_EXCEDIDA,
                    notaId: n.id,
                    mensagem: `Nota "${n.id}" (altura MIDI ${pitchOriginal}) está ${direcao} da extensão de "${p.nome}" (${min}–${max}); mantida sem descarte.`,
                    detalhes: { pitchOriginal, min, max, direcao },
                };
                limites.push(reg);
                avisos.push(reg);
            }
        }
    }

    // 2. Legato: estende notas da frase até o próximo ataque da mesma voz (canal) na frase.
    if (p.legato) {
        /** @type {Map<number, Nota[]>} */
        const porCanal = new Map();
        for (const n of alvos) {
            const lista = porCanal.get(n.channel) ?? [];
            lista.push(n);
            porCanal.set(n.channel, lista);
        }
        for (const lista of porCanal.values()) {
            const ord = [...lista].sort((a, b) => a.startFrame - b.startFrame || a.pitch - b.pitch || (a.id < b.id ? -1 : 1));
            for (const n of ord) {
                const proxima = ord.find((m) => m.startFrame > n.startFrame);
                if (!proxima) continue;
                const fimAtual = n.startFrame + n.durationFrames;
                if (proxima.startFrame > fimAtual) {
                    n.durationFrames = proxima.startFrame - n.startFrame;
                    alteradas.add(n.id);
                }
            }
        }
    }

    // 3. Respiração artificial: detecta frases contínuas acima de `respiracaoMaxSeg`.
    // Calcula prévia determinística; bloqueia se `!confirmarRespiracao`.
    /** @type {ItemPreviaRespiracao[]} */
    const previaRespiracao = [];
    if (respiracaoMaxFrames !== null) {
        /** @type {Map<number, Nota[]>} */
        const porCanal = new Map();
        for (const n of alvos) {
            const lista = porCanal.get(n.channel) ?? [];
            lista.push(n);
            porCanal.set(n.channel, lista);
        }
        for (const [canal, lista] of [...porCanal].sort((a, b) => a[0] - b[0])) {
            const ord = [...lista].sort((a, b) => a.startFrame - b.startFrame || a.pitch - b.pitch || (a.id < b.id ? -1 : 1));
            let inicioContinuo = ord.length > 0 ? ord[0].startFrame : 0;
            let fimContinuo = ord.length > 0 ? ord[0].startFrame : 0;
            for (const n of ord) {
                // Se já houve pausa natural suficiente antes desta nota, reinicia o fôlego.
                if (n.startFrame - fimContinuo >= respiracaoPausaFrames) {
                    inicioContinuo = n.startFrame;
                }
                const fimNota = n.startFrame + n.durationFrames;
                if (fimNota - inicioContinuo > respiracaoMaxFrames) {
                    const limiteFim = inicioContinuo + respiracaoMaxFrames;
                    // Encurta a nota para abrir uma respiração, preservando pelo menos 1 quadro.
                    const fimAlvo = Math.min(fimNota - respiracaoPausaFrames, limiteFim);
                    const duracaoDepois = Math.max(1, Math.min(n.durationFrames - 1, fimAlvo - n.startFrame));
                    if (duracaoDepois < n.durationFrames) {
                        previaRespiracao.push({
                            notaId: n.id,
                            canal,
                            startFrame: n.startFrame,
                            duracaoAntesFrames: n.durationFrames,
                            duracaoDepoisFrames: duracaoDepois,
                            encurtamentoFrames: n.durationFrames - duracaoDepois,
                            motivo: `Frase contínua excede ${p.respiracaoMaxSeg}s (limite ${respiracaoMaxFrames} quadros).`,
                        });
                        if (confirmarRespiracao) {
                            n.durationFrames = duracaoDepois;
                            alteradas.add(n.id);
                            avisos.push({
                                codigo: K.RESPIRACAO_APLICADA,
                                notaId: n.id,
                                mensagem: `Respiração artificial aplicada na nota "${n.id}": encurtada em ${previaRespiracao[previaRespiracao.length - 1].encurtamentoFrames} quadros.`,
                            });
                        }
                    }
                    // Reinicia o fôlego a partir do fim efetivo desta nota.
                    const fimEfetivo = n.startFrame + (confirmarRespiracao ? n.durationFrames : duracaoDepois);
                    inicioContinuo = fimEfetivo + respiracaoPausaFrames;
                    fimContinuo = fimEfetivo;
                } else {
                    fimContinuo = Math.max(fimContinuo, fimNota);
                }
            }
        }
    }

    if (previaRespiracao.length > 0 && !confirmarRespiracao) {
        return {
            ok: /** @type {const} */ (false),
            erro: {
                codigo: K.RESPIRACAO_REQUER_PREVIA,
                caminho: 'confirmarRespiracao',
                mensagem: `Respiração artificial encurtaria ${previaRespiracao.length} nota(s); confirme a prévia (confirmarRespiracao: true) antes de aplicar.`,
            },
            previaRespiracao,
            notasForaExtensao,
            limites,
            avisos,
        };
    }

    // 4. Ataque lento: antecipa o ataque preservando o instante de término musical, limitado à origem (quadro 0).
    if (ataqueLentoFrames > 0) {
        for (const n of alvos) {
            const antecipacao = Math.min(n.startFrame, ataqueLentoFrames);
            if (antecipacao < ataqueLentoFrames) {
                const reg = {
                    codigo: K.ATAQUE_LIMITADO_ORIGEM,
                    notaId: n.id,
                    mensagem: `Ataque lento da nota "${n.id}" limitado pela origem (quadro 0): antecipado em ${antecipacao} de ${ataqueLentoFrames} quadros.`,
                    detalhes: { desejadoFrames: ataqueLentoFrames, aplicadoFrames: antecipacao },
                };
                limites.push(reg);
                avisos.push(reg);
            }
            if (antecipacao > 0) {
                n.startFrame -= antecipacao;
                n.durationFrames += antecipacao;
                alteradas.add(n.id);
            }
        }
    }

    // 5. Controles temporais determinísticos (vibrato via CC1 e glide via pitch-bend).
    const idsControlesUsados = new Set(controlesCopia.map((c) => c.id));
    /** @type {ControleTemporal[]} */
    const controlesAdicionados = [];

    // 5a. Vibrato (CC1)
    if (vibratoValorCC1 !== null) {
        const atrasoEntrada = Math.max(ataqueLentoFrames, msParaQuadros(80, sr));
        for (const n of alvos) {
            const frameEntrada = n.startFrame + Math.min(Math.floor(n.durationFrames / 3), atrasoEntrada);
            const frameFim = n.startFrame + n.durationFrames;
            /** @type {ControleTemporal} */
            const cEntrada = {
                id: idControleLivre(idsControlesUsados, `art-vib-${n.id}-on`),
                type: 'controle',
                controller: CC_MODULACAO,
                frame: frameEntrada,
                channel: n.channel,
                value: vibratoValorCC1,
            };
            /** @type {ControleTemporal} */
            const cFim = {
                id: idControleLivre(idsControlesUsados, `art-vib-${n.id}-off`),
                type: 'controle',
                controller: CC_MODULACAO,
                frame: frameFim,
                channel: n.channel,
                value: 0,
            };
            controlesCopia.push(cEntrada, cFim);
            controlesAdicionados.push(cEntrada, cFim);
        }
    }

    // 5b. Glide (pitch-bend) entre notas consecutivas com alturas diferentes no mesmo canal
    if (glideFrames > 0) {
        /** @type {Map<number, Nota[]>} */
        const porCanal = new Map();
        for (const n of alvos) {
            const lista = porCanal.get(n.channel) ?? [];
            lista.push(n);
            porCanal.set(n.channel, lista);
        }
        const alcance = p.pitchBendSemitons;
        for (const lista of porCanal.values()) {
            const ord = [...lista].sort((a, b) => a.startFrame - b.startFrame || a.pitch - b.pitch || (a.id < b.id ? -1 : 1));
            for (let i = 1; i < ord.length; i++) {
                const anterior = ord[i - 1];
                const atual = ord[i];
                if (atual.startFrame <= anterior.startFrame) continue;
                const deltaSemitons = anterior.pitch - atual.pitch;
                if (deltaSemitons === 0) continue;
                // Só aplica glide quando a transição é ligada ou muito próxima (<= 2 * glideFrames).
                const fimAnterior = anterior.startFrame + anterior.durationFrames;
                if (atual.startFrame - fimAnterior > glideFrames * 2) continue;

                let semitonsEfetivos = deltaSemitons;
                if (Math.abs(deltaSemitons) > alcance) {
                    semitonsEfetivos = Math.sign(deltaSemitons) * alcance;
                    const reg = {
                        codigo: K.GLIDE_LIMITADO_BEND,
                        notaId: atual.id,
                        mensagem: `Glide da nota "${atual.id}" (${deltaSemitons} semitons) limitado ao alcance de pitch-bend (±${alcance} semitons).`,
                        detalhes: { deltaSemitons, alcanceSemitons: alcance, aplicadoSemitons: semitonsEfetivos },
                    };
                    limites.push(reg);
                    avisos.push(reg);
                }

                const bendInicial = limitar(
                    Math.round((semitonsEfetivos / alcance) * PITCH_BEND_MAX),
                    PITCH_BEND_MIN,
                    PITCH_BEND_MAX,
                );
                const frameChegada = Math.min(atual.startFrame + atual.durationFrames, atual.startFrame + glideFrames);

                /** @type {ControleTemporal} */
                const cInicio = {
                    id: idControleLivre(idsControlesUsados, `art-glide-${atual.id}-ini`),
                    type: 'pitch-bend',
                    frame: atual.startFrame,
                    channel: atual.channel,
                    value: bendInicial,
                };
                /** @type {ControleTemporal} */
                const cCentro = {
                    id: idControleLivre(idsControlesUsados, `art-glide-${atual.id}-fim`),
                    type: 'pitch-bend',
                    frame: frameChegada,
                    channel: atual.channel,
                    value: 0,
                };
                controlesCopia.push(cInicio, cCentro);
                controlesAdicionados.push(cInicio, cCentro);
            }
        }
    }

    // Marca notas alteradas com origem manual (preserva origem das intocadas).
    for (const n of notasCopia) {
        if (alteradas.has(n.id)) n.origin = 'manual';
    }

    const semMudanca = alteradas.size === 0 && controlesAdicionados.length === 0;
    const partituraAdaptada = {
        ...clonarProjeto(partitura),
        notes: notasCopia,
        controls: controlesCopia,
    };

    return {
        ok: /** @type {const} */ (true),
        neutro: false,
        semMudanca,
        perfil: p,
        partitura: partituraAdaptada,
        notas: notasCopia,
        controles: controlesCopia,
        notasForaExtensao,
        previaRespiracao,
        limites,
        avisos,
        controlesAdicionados,
        notasAlteradasIds: [...alteradas],
        parametrosAplicados: {
            perfilId: p.id,
            politicaExtensao,
            confirmarRespiracao,
            ataqueLentoFrames,
            legato: p.legato,
            glideFrames,
            vibratoValorCC1,
            respiracaoMaxFrames,
            frase: frase ? { startFrame: frase.startFrame, endFrame: frase.endFrame } : null,
        },
    };
}

/**
 * Aplica uma adaptação de articulação de forma reversível no projeto, via `transacao`.
 *
 * - `dobrarLinha: false` (padrão): aplica na partitura manual (ou cria revisão manual se a partitura for
 *   inferida bruta), devolvendo `direta`/`inversa` para desfazer restaurando notas e controles exatos.
 * - `dobrarLinha: true`: cria nova partitura independente + nova receita derivada sem alterar nem substituir
 *   a partitura/receita original (`dobrouLinha: true`), 100% reversível via `inversa`.
 *
 * @param {any} projeto
 * @param {{
 *   scoreId: string,
 *   perfil: string | PerfilArticulacao,
 *   frase?: IntervaloFrase,
 *   confirmarRespiracao?: boolean,
 *   politicaExtensao?: PoliticaExtensao,
 *   dobrarLinha?: boolean,
 *   gerarId?: (prefixo?: string) => string,
 *   receita?: { instrument?: Receita['instrument'], parameters?: Record<string, unknown>, latencyFrames?: number, tailFrames?: number },
 * }} opcoes
 */
export function aplicarAdaptacaoArticulacaoReversivel(projeto, {
    scoreId,
    perfil,
    frase,
    confirmarRespiracao = false,
    politicaExtensao = 'registrar-limite',
    dobrarLinha = false,
    gerarId,
    receita,
}) {
    const leitura = lerExtensaoInstrumentos(projeto);
    if (leitura.estado === 'futura') {
        return falha(K.EXTENSAO_BLOQUEADA, 'extensions.instrumentos', 'A extensão de instrumentos é de versão futura: somente leitura.');
    }
    if (leitura.estado === 'invalida') {
        return falha(K.EXTENSAO_BLOQUEADA, leitura.problemas[0].caminho, leitura.problemas[0].mensagem);
    }
    if (leitura.estado === 'ausente') {
        return falha(K.PARTITURA_INEXISTENTE, 'scoreId', `Partitura inexistente: "${scoreId}".`);
    }
    const base = leitura.dados.scores.find((s) => s.id === scoreId);
    if (!base) {
        return falha(K.PARTITURA_INEXISTENTE, 'scoreId', `Partitura inexistente: "${scoreId}".`);
    }

    const plano = planejarAdaptacaoArticulacao({
        partitura: base,
        perfil,
        frase,
        confirmarRespiracao,
        politicaExtensao,
    });
    if (!plano.ok) return plano;

    const opcoesId = gerarId ? { gerarId } : {};

    return transacao(projeto, (dados) => {
        const alvo = dados.scores.find((s) => s.id === scoreId);
        if (!alvo) {
            return { erro: { codigo: K.PARTITURA_INEXISTENTE, caminho: 'scoreId', mensagem: `Partitura inexistente: "${scoreId}".` } };
        }
        const usados = new Set([...dados.takes, ...dados.scores, ...dados.recipes].map((x) => x.id));

        if (dobrarLinha) {
            const novoScoreId = novoId(opcoesId, 'partitura', usados);
            /** @type {Partitura} */
            const partituraDobrada = {
                ...clonarProjeto(alvo),
                id: novoScoreId,
                revision: 1,
                origin: 'manual',
                derivedFromScoreId: alvo.id,
                notes: clonarProjeto(plano.notas),
                controls: clonarProjeto(plano.controles),
            };
            dados.scores.push(partituraDobrada);

            const receitaBase = dados.recipes.find((r) => r.scoreId === alvo.id);
            const novaReceitaId = novoId(opcoesId, 'receita', usados);
            const instrumento = receita?.instrument
                ? clonarProjeto(receita.instrument)
                : (receitaBase
                    ? { ...clonarProjeto(receitaBase.instrument), preset: plano.perfil.id }
                    : { bankHash: `perfil:${plano.perfil.id}`, name: plano.perfil.nome, preset: plano.perfil.id });

            /** @type {Receita} */
            const novaReceita = {
                id: novaReceitaId,
                scoreId: novoScoreId,
                scoreRevision: 1,
                instrument: instrumento,
                parameters: {
                    ...(receitaBase ? clonarProjeto(receitaBase.parameters) : {}),
                    ...(receita?.parameters ? clonarProjeto(receita.parameters) : {}),
                    articulacao: {
                        ...plano.parametrosAplicados,
                        dobradaDeScoreId: alvo.id,
                    },
                },
                sampleRate: alvo.sampleRate,
                latencyFrames: receita?.latencyFrames ?? receitaBase?.latencyFrames ?? 0,
                tailFrames: receita?.tailFrames ?? receitaBase?.tailFrames ?? 0,
                outputHashes: [],
            };
            dados.recipes.push(novaReceita);

            return {
                scoreId: novoScoreId,
                scoreOriginalId: alvo.id,
                recipeId: novaReceitaId,
                dobrouLinha: true,
                criouRevisaoManual: false,
                plano,
            };
        }

        // Modo direto (`dobrarLinha === false`)
        if (plano.semMudanca) {
            return {
                scoreId: alvo.id,
                scoreOriginalId: alvo.id,
                recipeId: null,
                dobrouLinha: false,
                criouRevisaoManual: false,
                plano,
            };
        }

        if (alvo.origin === 'inferida') {
            const novoScoreId = novoId(opcoesId, 'partitura', usados);
            /** @type {Partitura} */
            const revisao = {
                ...clonarProjeto(alvo),
                id: novoScoreId,
                revision: 1,
                origin: 'manual',
                derivedFromScoreId: alvo.id,
                notes: clonarProjeto(plano.notas),
                controls: clonarProjeto(plano.controles),
            };
            dados.scores.push(revisao);
            return {
                scoreId: novoScoreId,
                scoreOriginalId: alvo.id,
                recipeId: null,
                dobrouLinha: false,
                criouRevisaoManual: true,
                plano,
            };
        }

        alvo.notes = clonarProjeto(plano.notas);
        alvo.controls = clonarProjeto(plano.controles);
        return {
            scoreId: alvo.id,
            scoreOriginalId: alvo.id,
            recipeId: null,
            dobrouLinha: false,
            criouRevisaoManual: false,
            plano,
        };
    });
}
