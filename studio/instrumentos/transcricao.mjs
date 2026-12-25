// @ts-check
// Domínio puro de transcrição de notas (IN10a e IN10b).
// Sem DOM, Web Audio, rede ou I/O. Quadros inteiros seguros; intervalos `[startFrame, endFrame)`.

import { ehDuracaoQuadrosValida, ehInteiroSeguro, ehQuadroValido, ehTaxaAmostragemValida } from '../tempo.mjs';

/** @typedef {import('./documento.mjs').Nota} Nota */
/** @typedef {import('./documento.mjs').ControleTemporal} ControleTemporal */
/** @typedef {import('./documento.mjs').Partitura} Partitura */

/** Abaixo deste RMS (amplitude normalizada, 1,0 = fundo de escala) o trecho é tratado como silêncio (~ -120 dBFS). */
export const LIMIAR_SILENCIO_RMS = 1e-6;

export const CODIGOS_TRANSCRICAO = Object.freeze({
    ENTRADA_INVALIDA: 'ENTRADA_INVALIDA',
    TAXA_INVALIDA: 'TAXA_INVALIDA',
    REGIAO_INVALIDA: 'REGIAO_INVALIDA',
    ESCOLHA_INVALIDA: 'ESCOLHA_INVALIDA',
    SILENCIO_REQUER_REVISAO: 'SILENCIO_REQUER_REVISAO',
    PARTITURA_INVALIDA: 'PARTITURA_INVALIDA',
    CANDIDATA_INVALIDA: 'CANDIDATA_INVALIDA',
});

export const ESCOLHAS_CONCILIACAO = Object.freeze(['manter-manual', 'substituir-regiao', 'nova-tomada']);

/**
 * @typedef {Object} CandidatoTranscricao
 * @property {string} id
 * @property {string} nome
 * @property {'monofonico' | 'polifonico' | 'controle-deterministico'} tipo
 * @property {string} repositorio
 * @property {string} versao
 * @property {string} licenca
 * @property {boolean} suportaPolifonia
 * @property {boolean} suportaConfianca
 * @property {boolean} suportaPitchBend
 * @property {boolean} requerSeparacaoAutomatica
 * @property {'disponivel-localmente' | 'ausente-localmente'} estadoAmbiente
 * @property {'controle-local' | 'bloqueado-sem-runtime' | 'aprovado'} estadoDecisao
 * @property {string} recomendacaoOficial
 * @property {Record<string, string | number | boolean>} parametrosFixados
 * @property {string} observacoes
 */

/** Catálogo fixado de candidatos de transcrição (IN10a). */
export const CANDIDATOS_TRANSCRICAO = /** @type {readonly CandidatoTranscricao[]} */ (Object.freeze([
    Object.freeze({
        id: 'yin-pyin-monofonico',
        nome: 'YIN / pYIN (método melódico monofônico)',
        tipo: 'monofonico',
        repositorio: 'https://github.com/librosa/librosa',
        versao: 'pyin-ref-0.10',
        licenca: 'ISC',
        suportaPolifonia: false,
        suportaConfianca: true,
        suportaPitchBend: true,
        requerSeparacaoAutomatica: false,
        estadoAmbiente: 'ausente-localmente',
        estadoDecisao: 'bloqueado-sem-runtime',
        recomendacaoOficial: 'Linha melódica ou baixo monofônico limpo; inadequado para acordes/pedal.',
        parametrosFixados: Object.freeze({
            fminHz: 32.7,
            fmaxHz: 2093.0,
            frameLength: 2048,
            hopLength: 256,
        }),
        observacoes: 'Referência clássica para baixo e melodia limpa. Permanece bloqueado até instalação local e medição real.',
    }),
    Object.freeze({
        id: 'basic-pitch',
        nome: 'Spotify Basic Pitch (polifônico)',
        tipo: 'polifonico',
        repositorio: 'https://github.com/spotify/basic-pitch',
        versao: '0.4.0',
        licenca: 'Apache-2.0',
        suportaPolifonia: true,
        suportaConfianca: true,
        suportaPitchBend: true,
        requerSeparacaoAutomatica: false,
        estadoAmbiente: 'ausente-localmente',
        estadoDecisao: 'bloqueado-sem-runtime',
        recomendacaoOficial: 'Recomendação oficial de um instrumento por vez; não requer separação automática quando o canal já é limpo.',
        parametrosFixados: Object.freeze({
            onsetThreshold: 0.5,
            frameThreshold: 0.3,
            minimumNoteLengthMs: 58,
            melodiaTrick: true,
        }),
        observacoes: 'Modelo neural leve para transcrição polifônica com suporte a pitch bend. Runtime ausente localmente; bloqueado até medição real.',
    }),
    Object.freeze({
        id: 'controle-canal-limpo',
        nome: 'Controle determinístico local (canal limpo)',
        tipo: 'controle-deterministico',
        repositorio: 'local://studio/instrumentos/transcricao.mjs',
        versao: '1.0.0',
        licenca: 'Interno (Jukebox)',
        suportaPolifonia: true,
        suportaConfianca: false,
        suportaPitchBend: false,
        requerSeparacaoAutomatica: false,
        estadoAmbiente: 'disponivel-localmente',
        estadoDecisao: 'controle-local',
        recomendacaoOficial: 'Valida o protocolo de benchmark, conversão absoluta para quadros e fluxo de canal manual limpo sem separação automática.',
        parametrosFixados: Object.freeze({
            arredondamento: 'Math.round(seg * sampleRate)',
            inventarConfianca: false,
            inventarPitchBend: false,
        }),
        observacoes: 'Não é um transcritor neural; serve como controle determinístico do harness e contrato de dados.',
    }),
]));

/**
 * @typedef {Object} EventoPitchBendBruto
 * @property {number} timeSeconds Tempo absoluto em segundos relativo à origem da análise.
 * @property {number} value Valor inteiro MIDI de pitch bend (-8192..8191).
 * @property {number} [channel]
 */

/**
 * @typedef {Object} EventoTranscricaoBruto
 * @property {number} startSeconds Tempo absoluto de início em segundos relativo à origem.
 * @property {number} [endSeconds] Tempo absoluto de fim em segundos relativo à origem.
 * @property {number} [durationSeconds] Duração em segundos (usada apenas se `endSeconds` for omitido).
 * @property {number} pitch Altura MIDI (0..127).
 * @property {number} [velocity] Velocidade MIDI (1..127), padrão 80.
 * @property {number} [channel] Canal MIDI (0..15), padrão 0.
 * @property {number} [confidence] Confiança explícita do modelo (0..1). Nunca é inventada se ausente.
 * @property {EventoPitchBendBruto[]} [pitchBend] Bends explícitos do modelo. Nunca são inventados se ausentes.
 */

/**
 * @typedef {Object} MetadadosModeloTranscricao
 * @property {string} tool
 * @property {string} [model]
 * @property {string} version
 * @property {Record<string, unknown>} parameters
 */

/**
 * @typedef {Object} CandidataTranscricao
 * @property {number} sampleRate
 * @property {number} origemSegundos
 * @property {MetadadosModeloTranscricao} metadadosModelo
 * @property {EventoTranscricaoBruto[]} saidaBruta
 * @property {Nota[]} notes
 * @property {ControleTemporal[]} controls
 * @property {boolean} silencioSuspeito
 * @property {number | null} rmsTrecho
 * @property {{ suportaConfianca: boolean, suportaPitchBend: boolean }} contrato
 */

/**
 * @typedef {Object} RegiaoQuadros
 * @property {number} startFrame
 * @property {number} endFrame
 */

/**
 * @typedef {Object} ErroTranscricao
 * @property {string} codigo
 * @property {string} mensagem
 */

/**
 * Clona valor JSON-compatível sem mutar a entrada.
 * @template T
 * @param {T} valor
 * @returns {T}
 */
function clonar(valor) {
    return JSON.parse(JSON.stringify(valor));
}

/**
 * @param {number} valor
 * @param {number} min
 * @param {number} max
 */
function limitarInteiro(valor, min, max) {
    return Math.min(max, Math.max(min, Math.round(valor)));
}

/**
 * Converte tempo absoluto (segundos) para quadro inteiro via arredondamento único, sem acumular deltas.
 * @param {number} segundosAbsolutos
 * @param {number} sampleRate
 * @returns {number}
 */
export function segundosAbsolutosParaQuadro(segundosAbsolutos, sampleRate) {
    return Math.max(0, Math.round(segundosAbsolutos * sampleRate));
}

/**
 * Normaliza a saída bruta de um transcritor para o domínio de quadros do Studio (IN10a / IN10b).
 *
 * Regras:
 * - Converte tempos absolutos em segundos para quadros inteiros por arredondamento único (`Math.round(seg * sampleRate)`).
 * - Preserva saída bruta, parâmetros e versão do modelo.
 * - Contrato estrito de `confidence` e `pitchBend`: só inclui se explicitamente suportado e fornecido pelo modelo; nunca inventa.
 * - Marca `silencioSuspeito: true` se `rmsTrecho < limiarSilencioRms` e ainda assim vierem notas estimadas.
 *
 * @param {{
 *   eventosBrutos: EventoTranscricaoBruto[],
 *   sampleRate: number,
 *   origemSegundos?: number,
 *   metadadosModelo: MetadadosModeloTranscricao,
 *   suportaConfianca?: boolean,
 *   suportaPitchBend?: boolean,
 *   rmsTrecho?: number,
 *   limiarSilencioRms?: number,
 *   gerarId?: (prefixo: string, indice: number) => string,
 * }} entrada
 * @returns {{ ok: true, candidata: CandidataTranscricao } | { ok: false, erro: ErroTranscricao }}
 */
export function normalizarSaidaTranscricao(entrada) {
    if (!entrada || typeof entrada !== 'object') {
        return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.ENTRADA_INVALIDA, mensagem: 'Entrada de normalização deve ser um objeto.' } };
    }
    const {
        eventosBrutos,
        sampleRate,
        origemSegundos = 0,
        metadadosModelo,
        suportaConfianca = false,
        suportaPitchBend = false,
        rmsTrecho,
        limiarSilencioRms = LIMIAR_SILENCIO_RMS,
        gerarId,
    } = entrada;

    if (!ehTaxaAmostragemValida(sampleRate)) {
        return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.TAXA_INVALIDA, mensagem: 'sampleRate deve ser um inteiro seguro positivo.' } };
    }
    if (!Array.isArray(eventosBrutos)) {
        return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.ENTRADA_INVALIDA, mensagem: 'eventosBrutos deve ser um array.' } };
    }
    if (typeof origemSegundos !== 'number' || !Number.isFinite(origemSegundos) || origemSegundos < 0) {
        return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.ENTRADA_INVALIDA, mensagem: 'origemSegundos deve ser um número finito >= 0.' } };
    }
    if (!metadadosModelo || typeof metadadosModelo !== 'object' || typeof metadadosModelo.tool !== 'string' || typeof metadadosModelo.version !== 'string') {
        return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.ENTRADA_INVALIDA, mensagem: 'metadadosModelo deve conter tool e version.' } };
    }

    /** @type {Nota[]} */
    const notes = [];
    /** @type {ControleTemporal[]} */
    const controls = [];
    let indiceControle = 0;

    for (let i = 0; i < eventosBrutos.length; i += 1) {
        const ev = eventosBrutos[i];
        if (!ev || typeof ev !== 'object' || !Number.isFinite(ev.startSeconds) || !Number.isFinite(ev.pitch)) {
            return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.ENTRADA_INVALIDA, mensagem: `eventosBrutos[${i}] inválido: startSeconds e pitch finitos são obrigatórios.` } };
        }
        const inicioAbs = origemSegundos + ev.startSeconds;
        const fimAbs = Number.isFinite(ev.endSeconds)
            ? origemSegundos + /** @type {number} */ (ev.endSeconds)
            : Number.isFinite(ev.durationSeconds)
                ? inicioAbs + /** @type {number} */ (ev.durationSeconds)
                : NaN;
        if (!Number.isFinite(fimAbs) || fimAbs <= inicioAbs) {
            return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.ENTRADA_INVALIDA, mensagem: `eventosBrutos[${i}] deve ter endSeconds > startSeconds (ou durationSeconds > 0).` } };
        }

        const startFrame = segundosAbsolutosParaQuadro(inicioAbs, sampleRate);
        const endFrame = segundosAbsolutosParaQuadro(fimAbs, sampleRate);
        const durationFrames = Math.max(1, endFrame - startFrame);
        const channel = ev.channel !== undefined && Number.isFinite(ev.channel) ? limitarInteiro(ev.channel, 0, 15) : 0;
        const velocity = ev.velocity !== undefined && Number.isFinite(ev.velocity) ? limitarInteiro(ev.velocity, 1, 127) : 80;
        const pitch = limitarInteiro(ev.pitch, 0, 127);

        /** @type {Nota} */
        const nota = {
            id: gerarId ? gerarId('cand-nota', i) : `cand-nota-${i + 1}`,
            startFrame,
            durationFrames,
            pitch,
            velocity,
            channel,
            origin: 'inferida',
        };

        if (suportaConfianca && typeof ev.confidence === 'number' && Number.isFinite(ev.confidence) && ev.confidence >= 0 && ev.confidence <= 1) {
            nota.confidence = ev.confidence;
        }
        notes.push(nota);

        if (suportaPitchBend && Array.isArray(ev.pitchBend)) {
            for (const b of ev.pitchBend) {
                if (!b || typeof b !== 'object' || !Number.isFinite(b.timeSeconds) || !Number.isFinite(b.value)) continue;
                const frame = segundosAbsolutosParaQuadro(origemSegundos + b.timeSeconds, sampleRate);
                const canalBend = b.channel !== undefined && Number.isFinite(b.channel) ? limitarInteiro(b.channel, 0, 15) : channel;
                controls.push({
                    id: gerarId ? gerarId('cand-bend', indiceControle) : `cand-bend-${indiceControle + 1}`,
                    type: 'pitch-bend',
                    frame,
                    channel: canalBend,
                    value: limitarInteiro(b.value, -8192, 8191),
                });
                indiceControle += 1;
            }
        }
    }

    const rmsValido = typeof rmsTrecho === 'number' && Number.isFinite(rmsTrecho) ? rmsTrecho : null;
    const silencioSuspeito = rmsValido !== null && rmsValido < limiarSilencioRms && notes.length > 0;

    return {
        ok: true,
        candidata: {
            sampleRate,
            origemSegundos,
            metadadosModelo: clonar(metadadosModelo),
            saidaBruta: clonar(eventosBrutos),
            notes,
            controls,
            silencioSuspeito,
            rmsTrecho: rmsValido,
            contrato: {
                suportaConfianca: Boolean(suportaConfianca),
                suportaPitchBend: Boolean(suportaPitchBend),
            },
        },
    };
}

/**
 * Valida região `[startFrame, endFrame)`.
 * @param {unknown} regiao
 * @returns {regiao is RegiaoQuadros}
 */
function ehRegiaoValida(regiao) {
    if (!regiao || typeof regiao !== 'object') return false;
    const r = /** @type {Record<string, unknown>} */ (regiao);
    return ehQuadroValido(r.startFrame) && ehQuadroValido(r.endFrame) && r.startFrame < r.endFrame;
}

/**
 * @typedef {Object} DiffTranscricao
 * @property {RegiaoQuadros} regiao
 * @property {Nota[]} notasExternas
 * @property {Nota[]} notasAtravessandoBorda
 * @property {Nota[]} notasManuaisNaRegiao
 * @property {Nota[]} notasCandidatasNaRegiao
 * @property {{ existentes: Nota[], candidatas: Nota[] }} ataquesNasBordas
 * @property {boolean} requerRevisaoSilencio
 */

/**
 * Compara uma candidata transcrita com a partitura atual dentro de `regiao = { startFrame, endFrame }` (IN10b).
 * Classifica notas externas (sempre preservadas), notas que atravessam as bordas, notas contidas na região
 * e ataques exatamente nas bordas. Nunca muta entradas.
 *
 * @param {{
 *   partituraAtual: Partitura,
 *   candidata: Pick<CandidataTranscricao, 'notes' | 'silencioSuspeito'> & Partial<CandidataTranscricao>,
 *   regiao: RegiaoQuadros,
 * }} entrada
 * @returns {{ ok: true, diff: DiffTranscricao } | { ok: false, erro: ErroTranscricao }}
 */
export function compararCandidataComPartitura(entrada) {
    if (!entrada || typeof entrada !== 'object') {
        return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.ENTRADA_INVALIDA, mensagem: 'Entrada de comparação inválida.' } };
    }
    const { partituraAtual, candidata, regiao } = entrada;
    if (!partituraAtual || !Array.isArray(partituraAtual.notes)) {
        return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.PARTITURA_INVALIDA, mensagem: 'partituraAtual deve possuir notes.' } };
    }
    if (!candidata || !Array.isArray(candidata.notes)) {
        return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.CANDIDATA_INVALIDA, mensagem: 'candidata deve possuir notes.' } };
    }
    if (!ehRegiaoValida(regiao)) {
        return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.REGIAO_INVALIDA, mensagem: 'regiao deve ter startFrame e endFrame inteiros seguros com startFrame < endFrame.' } };
    }

    /** @type {Nota[]} */
    const notasExternas = [];
    /** @type {Nota[]} */
    const notasAtravessandoBorda = [];
    /** @type {Nota[]} */
    const notasManuaisNaRegiao = [];
    /** @type {Nota[]} */
    const ataquesExistentes = [];

    for (const nota of partituraAtual.notes) {
        const fim = nota.startFrame + nota.durationFrames;
        if (nota.startFrame === regiao.startFrame || nota.startFrame === regiao.endFrame) {
            ataquesExistentes.push(clonar(nota));
        }
        if (fim <= regiao.startFrame || nota.startFrame >= regiao.endFrame) {
            notasExternas.push(clonar(nota));
        } else if (nota.startFrame < regiao.startFrame || fim > regiao.endFrame) {
            notasAtravessandoBorda.push(clonar(nota));
        } else {
            notasManuaisNaRegiao.push(clonar(nota));
        }
    }

    /** @type {Nota[]} */
    const notasCandidatasNaRegiao = [];
    /** @type {Nota[]} */
    const ataquesCandidatas = [];

    for (const nota of candidata.notes) {
        const fim = nota.startFrame + nota.durationFrames;
        if (nota.startFrame === regiao.startFrame || nota.startFrame === regiao.endFrame) {
            ataquesCandidatas.push(clonar(nota));
        }
        if (nota.startFrame >= regiao.startFrame && nota.startFrame < regiao.endFrame && fim <= regiao.endFrame) {
            notasCandidatasNaRegiao.push(clonar(nota));
        }
    }

    return {
        ok: true,
        diff: {
            regiao: { startFrame: regiao.startFrame, endFrame: regiao.endFrame },
            notasExternas,
            notasAtravessandoBorda,
            notasManuaisNaRegiao,
            notasCandidatasNaRegiao,
            ataquesNasBordas: {
                existentes: ataquesExistentes,
                candidatas: ataquesCandidatas,
            },
            requerRevisaoSilencio: Boolean(candidata.silencioSuspeito),
        },
    };
}

/**
 * Gera um ID livre que não colide com `usados`.
 * @param {Set<string>} usados
 * @param {string} prefixo
 * @param {((prefixo: string) => string) | undefined} gerarId
 * @returns {string}
 */
function criarIdLivre(usados, prefixo, gerarId) {
    for (let i = 1; i <= 10000; i += 1) {
        const candidato = gerarId ? gerarId(prefixo) : `${prefixo}-${i}`;
        if (!usados.has(candidato)) {
            usados.add(candidato);
            return candidato;
        }
    }
    throw new Error('Não foi possível gerar um ID único.');
}

/**
 * Concilia uma candidata transcrita com a partitura atual sem perder edições manuais nem IDs estáveis (IN10b).
 *
 * Escolhas:
 * - `'manter-manual'`: retorna a partitura atual intacta (zero perda de IDs ou edições manuais).
 * - `'substituir-regiao'`: substitui apenas notas contidas em `regiao` pelas da candidata, preservando
 *   IDs e conteúdo intactos de notas externas e de notas que atravessam as bordas.
 * - `'nova-tomada'`: cria nova partitura independente com novo ID, mantendo a partitura manual original 100% intacta.
 *
 * Bloqueia com `SILENCIO_REQUER_REVISAO` se `candidata.silencioSuspeito && !confirmouSilencio` ao aceitar
 * (`substituir-regiao` ou `nova-tomada`).
 *
 * @param {{
 *   partituraAtual: Partitura,
 *   candidata: Pick<CandidataTranscricao, 'notes' | 'silencioSuspeito'> & Partial<CandidataTranscricao>,
 *   regiao: RegiaoQuadros,
 *   escolha: 'manter-manual' | 'substituir-regiao' | 'nova-tomada',
 *   confirmouSilencio?: boolean,
 *   gerarId?: (prefixo: string) => string,
 * }} entrada
 * @returns {{
 *   ok: true,
 *   escolha: 'manter-manual' | 'substituir-regiao' | 'nova-tomada',
 *   partitura: Partitura,
 *   novaPartitura?: Partitura,
 *   alterada: boolean,
 *   diff: DiffTranscricao,
 * } | { ok: false, erro: ErroTranscricao }}
 */
export function conciliarTranscricao(entrada) {
    if (!entrada || typeof entrada !== 'object') {
        return { ok: false, erro: { codigo: CODIGOS_TRANSCRICAO.ENTRADA_INVALIDA, mensagem: 'Entrada de conciliação inválida.' } };
    }
    const { partituraAtual, candidata, regiao, escolha, confirmouSilencio = false, gerarId } = entrada;

    if (!ESCOLHAS_CONCILIACAO.includes(escolha)) {
        return {
            ok: false,
            erro: {
                codigo: CODIGOS_TRANSCRICAO.ESCOLHA_INVALIDA,
                mensagem: `escolha deve ser ${ESCOLHAS_CONCILIACAO.join(', ')}.`,
            },
        };
    }

    const comp = compararCandidataComPartitura({ partituraAtual, candidata, regiao });
    if (!comp.ok) return comp;

    if (escolha === 'manter-manual') {
        return {
            ok: true,
            escolha,
            partitura: clonar(partituraAtual),
            alterada: false,
            diff: comp.diff,
        };
    }

    if (candidata.silencioSuspeito && !confirmouSilencio) {
        return {
            ok: false,
            erro: {
                codigo: CODIGOS_TRANSCRICAO.SILENCIO_REQUER_REVISAO,
                mensagem: 'Trecho classificado como silêncio gerou notas estimadas; confirmação explícita é obrigatória antes de aceitar.',
            },
        };
    }

    if (escolha === 'substituir-regiao') {
        const preservadas = [...comp.diff.notasExternas, ...comp.diff.notasAtravessandoBorda];
        const idsUsados = new Set(preservadas.map((n) => n.id));
        const inseridas = comp.diff.notasCandidatasNaRegiao.map((n) => ({
            ...clonar(n),
            id: idsUsados.has(n.id) ? criarIdLivre(idsUsados, 'nota-transc', gerarId) : (idsUsados.add(n.id), n.id),
            origin: /** @type {const} */ ('inferida'),
        }));

        const todasNotas = [...preservadas, ...inseridas].sort(
            (a, b) => a.startFrame - b.startFrame || a.pitch - b.pitch || a.id.localeCompare(b.id)
        );

        /** @type {Partitura} */
        const atualizada = {
            ...clonar(partituraAtual),
            revision: ehInteiroSeguro(partituraAtual.revision) ? partituraAtual.revision + 1 : 2,
            notes: todasNotas,
        };

        return {
            ok: true,
            escolha,
            partitura: atualizada,
            alterada: true,
            diff: comp.diff,
        };
    }

    // escolha === 'nova-tomada'
    const idsPartitura = new Set([partituraAtual.id]);
    const novoIdPartitura = criarIdLivre(idsPartitura, 'partitura-tomada', gerarId);
    const idsNotas = new Set();
    const notasNovaTomada = candidata.notes.map((n) => ({
        ...clonar(n),
        id: criarIdLivre(idsNotas, 'nota-tomada', gerarId),
        origin: /** @type {const} */ ('inferida'),
    }));

    /** @type {Partitura} */
    const novaPartitura = {
        id: novoIdPartitura,
        revision: 1,
        sampleRate: ehTaxaAmostragemValida(candidata.sampleRate) ? candidata.sampleRate : partituraAtual.sampleRate,
        origin: 'inferida',
        derivedFromScoreId: partituraAtual.id,
        notes: notasNovaTomada,
        controls: clonar(candidata.controls ?? []),
    };

    return {
        ok: true,
        escolha,
        partitura: clonar(partituraAtual),
        novaPartitura,
        alterada: false,
        diff: comp.diff,
    };
}
