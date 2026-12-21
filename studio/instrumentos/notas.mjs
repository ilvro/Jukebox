// @ts-check
// Converte um resultado de `lerMidi` em notas e controles do contrato de `documento.mjs` (quadros do projeto).
// Puro, sem I/O. Base dos comandos de notas (IN11a) e da importação/exportação (IN09b).
//
// Decisões:
// - Origem das notas importadas: `manual` (valor já existente em `ORIGENS_NOTA`; `inferida` é só para modelo).
// - IDs determinísticos e estáveis, independentes da seleção por pista/canal:
//     nota     `<prefixo>-n-p<pista>-e<índice do note-on na pista>`
//     controle `<prefixo>-c-p<pista>-e<índice do evento na pista>`
// - Cada tick vira quadro por `tickParaQuadro` (instante absoluto arredondado uma vez). A duração é a diferença
//   dos quadros de fim e de início; se der menos de 1 quadro, vale 1 e há aviso `NOTA_DURACAO_AJUSTADA`.
// - Controles: CC -> `controle` (CC64 é o pedal; >= 64 = pressionado), pitch bend 14 bits -> `pitch-bend`
//   com `valor - 8192` (-8192..8191), program change -> `programa`, channel pressure -> `pressao-canal`.
//   Aftertouch polifônico, sysex e meta ficam preservados em `resultado.pistas[].eventos`; só são contados aqui.
// - `deslocamentoFrames` (inteiro com sinal) ancora a partitura na linha do tempo do projeto sem mexer no mapa.

import { CC_PEDAL_SUSTAIN, CENTRO_PITCH_BEND, bytesParaBase64, selecionarEventos } from './midi.mjs';
import { mapaDoMidi, mapaParaJson, tickParaQuadro } from './tempo-midi.mjs';

/**
 * @typedef {import('./documento.mjs').Nota} Nota
 * @typedef {import('./documento.mjs').ControleTemporal} ControleTemporal
 * @typedef {import('./documento.mjs').Partitura} Partitura
 * @typedef {{ codigo: string, caminho: string, mensagem: string }} ProblemaNotas
 */

export const CODIGOS_NOTAS_MIDI = Object.freeze({
    SOMENTE_LEITURA: 'SOMENTE_LEITURA',
    TAXA_INVALIDA: 'TAXA_INVALIDA',
    CONVERSAO_INVALIDA: 'CONVERSAO_INVALIDA',
    NOTA_DURACAO_AJUSTADA: 'NOTA_DURACAO_AJUSTADA',
    ITEM_ANTES_DA_ORIGEM: 'ITEM_ANTES_DA_ORIGEM',
});

/**
 * Pedal de sustain pressionado (valor >= 64).
 * @param {number} valor
 */
export function pedalPressionado(valor) {
    return valor >= 64;
}

/**
 * @typedef {Object} OpcoesImportacaoMidi
 * @property {number} sampleRate Taxa do projeto.
 * @property {number[]} [pistas] Índices de pista (omitido = todas).
 * @property {number[]} [canais] Canais 0-15 (omitido = todos).
 * @property {number} [deslocamentoFrames] Âncora em quadros, somada depois do arredondamento.
 * @property {'recusar' | 'descartar'} [antesDaOrigem] Itens que caem em quadro negativo (por um deslocamento negativo):
 *   `recusar` (padrão) falha a importação; `descartar` os omite com um aviso `ITEM_ANTES_DA_ORIGEM` por item.
 * @property {string} [prefixoId] Padrão `midi`.
 */

/**
 * @typedef {Object} ResumoImportacaoMidi
 * @property {number} notas
 * @property {number} controles
 * @property {number} pedal Eventos CC64 importados.
 * @property {number} notasSemFechamento
 * @property {{ sysex: number, meta: number, aftertouchPoli: number, outros: number }} preservados Eventos não editáveis de todo o arquivo (continuam em `resultado.pistas`).
 */

/**
 * @param {import('./midi.mjs').ResultadoMidi} resultado
 * @param {OpcoesImportacaoMidi} opcoes
 * @returns {{ ok: true, notas: Nota[], controles: ControleTemporal[], tempoMap: import('./tempo-midi.mjs').MapaTempoJson, avisos: ProblemaNotas[], resumo: ResumoImportacaoMidi }
 *   | { ok: false, erro: ProblemaNotas }}
 */
export function importarNotasMidi(resultado, opcoes) {
    if (resultado.classificacao !== 'editavel') {
        return { ok: false, erro: { codigo: CODIGOS_NOTAS_MIDI.SOMENTE_LEITURA, caminho: 'classificacao', mensagem: resultado.explicacao ?? 'MIDI em leitura protegida.' } };
    }
    const { sampleRate } = opcoes;
    if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0) {
        return { ok: false, erro: { codigo: CODIGOS_NOTAS_MIDI.TAXA_INVALIDA, caminho: 'sampleRate', mensagem: 'sampleRate deve ser um inteiro seguro positivo.' } };
    }
    const mapaRes = mapaDoMidi(resultado);
    if (!mapaRes.ok) return { ok: false, erro: mapaRes.erro };
    const { mapa } = mapaRes;
    const prefixo = opcoes.prefixoId ?? 'midi';
    const desloc = opcoes.deslocamentoFrames ?? 0;
    if (!Number.isSafeInteger(desloc)) return { ok: false, erro: { codigo: CODIGOS_NOTAS_MIDI.CONVERSAO_INVALIDA, caminho: 'deslocamentoFrames', mensagem: 'deslocamentoFrames deve ser um inteiro seguro.' } };
    const descartar = opcoes.antesDaOrigem === 'descartar';
    /** @param {number} tick Quadro com o deslocamento já somado (pode ser negativo; quem chama decide). */
    const quadro = (tick) => tickParaQuadro(mapa, tick, sampleRate) + desloc;
    /** @param {number} frame @param {string} caminho @returns {boolean} true = descartar o item */
    const antes = (frame, caminho) => {
        if (frame >= 0) return false;
        if (!descartar) throw new RangeError(`${caminho} cai no quadro ${frame} (antes de 0); use antesDaOrigem: 'descartar' ou outra âncora.`);
        avisos.push({ codigo: CODIGOS_NOTAS_MIDI.ITEM_ANTES_DA_ORIGEM, caminho, mensagem: `Item no quadro ${frame} fica antes do início do projeto e foi omitido.` });
        return true;
    };
    const sel = selecionarEventos(resultado, { pistas: opcoes.pistas, canais: opcoes.canais });
    /** @type {ProblemaNotas[]} */
    const avisos = [...resultado.avisos, ...mapaRes.avisos];
    /** @type {Nota[]} */
    const notas = [];
    /** @type {ControleTemporal[]} */
    const controles = [];
    let pedal = 0;
    let semFechamento = 0;

    try {
        for (const n of sel.notas) {
            const caminhoNota = `pistas[${n.pista}].eventos[${n.ordemOn}]`;
            const inicio = quadro(n.tickInicio);
            if (antes(inicio, caminhoNota)) continue;
            const fim = quadro(n.tickFim);
            let duracao = fim - inicio;
            if (duracao < 1) {
                duracao = 1;
                avisos.push({ codigo: CODIGOS_NOTAS_MIDI.NOTA_DURACAO_AJUSTADA, caminho: `pistas[${n.pista}].eventos[${n.ordemOn}]`, mensagem: `Nota de ${n.tickFim - n.tickInicio} ticks cabe em menos de 1 quadro a ${sampleRate} Hz; duração ajustada para 1 quadro.` });
            }
            if (n.semFechamento) semFechamento += 1;
            notas.push({ id: `${prefixo}-n-p${n.pista}-e${n.ordemOn}`, startFrame: inicio, durationFrames: duracao, pitch: n.altura, velocity: n.velocidade, channel: n.canal, origin: 'manual' });
        }
        for (const e of sel.controles) {
            const frame = quadro(e.tick);
            if (antes(frame, `pistas[${e.pista}].eventos[${e.ordem}]`)) continue;
            const base = { id: `${prefixo}-c-p${e.pista}-e${e.ordem}`, frame, channel: /** @type {number} */ (e.canal) };
            if (e.tipo === 'cc') {
                if (e.controlador === CC_PEDAL_SUSTAIN) pedal += 1;
                controles.push({ ...base, type: 'controle', controller: e.controlador, value: /** @type {number} */ (e.valor) });
            } else if (e.tipo === 'pitch-bend') {
                controles.push({ ...base, type: 'pitch-bend', value: /** @type {number} */ (e.valor) - CENTRO_PITCH_BEND });
            } else if (e.tipo === 'program') {
                controles.push({ ...base, type: 'programa', value: /** @type {number} */ (e.programa) });
            } else {
                controles.push({ ...base, type: 'pressao-canal', value: /** @type {number} */ (e.valor) });
            }
        }
    } catch (e) {
        if (e instanceof RangeError) return { ok: false, erro: { codigo: CODIGOS_NOTAS_MIDI.CONVERSAO_INVALIDA, caminho: 'conversao', mensagem: e.message } };
        throw e;
    }

    const preservados = { sysex: 0, meta: 0, aftertouchPoli: 0, outros: 0 };
    for (const p of resultado.pistas) {
        for (const e of p.eventos) {
            if (e.destino !== 'preservado') continue;
            if (e.tipo === 'sysex') preservados.sysex += 1;
            else if (e.tipo === 'meta') preservados.meta += 1;
            else if (e.tipo === 'aftertouch-poli') preservados.aftertouchPoli += 1;
            else preservados.outros += 1;
        }
    }
    return {
        ok: true,
        notas,
        controles,
        tempoMap: mapaParaJson(mapa),
        avisos,
        resumo: { notas: notas.length, controles: controles.length, pedal, notasSemFechamento: semFechamento, preservados },
    };
}

/**
 * Monta uma partitura (revisão 1, origem `manual`) com `midiOrigin` (bytes em base64, divisão e mapa de tempo).
 * Notas e controles já estão em quadros do projeto; o MIDI original continua intacto para exportação.
 * @param {import('./midi.mjs').ResultadoMidi} resultado
 * @param {OpcoesImportacaoMidi & { id: string, sourceTakeId?: string }} opcoes
 * @returns {{ ok: true, partitura: Partitura, avisos: ProblemaNotas[], resumo: ResumoImportacaoMidi } | { ok: false, erro: ProblemaNotas }}
 */
export function criarPartituraDeMidi(resultado, opcoes) {
    const r = importarNotasMidi(resultado, opcoes);
    if (!r.ok) return r;
    /** @type {Partitura} */
    const partitura = {
        id: opcoes.id,
        revision: 1,
        sampleRate: opcoes.sampleRate,
        notes: r.notas,
        controls: r.controles,
        origin: 'manual',
        midiOrigin: {
            bytesBase64: bytesParaBase64(resultado.bytes),
            division: resultado.divisao,
            tempoMap: r.tempoMap,
            // Para exportar com o mapa original: onde está o tick 0 no projeto e o que foi importado.
            anchorFrames: opcoes.deslocamentoFrames ?? 0,
            ...(opcoes.pistas ? { importedPistas: [...opcoes.pistas] } : {}),
            ...(opcoes.canais ? { importedCanais: [...opcoes.canais] } : {}),
        },
    };
    if (opcoes.sourceTakeId !== undefined) partitura.sourceTakeId = opcoes.sourceTakeId;
    return { ok: true, partitura, avisos: r.avisos, resumo: r.resumo };
}
