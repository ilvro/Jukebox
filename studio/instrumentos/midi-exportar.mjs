// @ts-check
// Exportação de uma partitura para SMF (Standard MIDI File). Puro: não muta a partitura nem o documento.
//
// Decisões (IN09b):
// - Formato 1 por padrão (pista 0 = condutor com tempo e compasso; pista 1 = eventos musicais e preservados).
//   `formato: 0` junta tudo numa pista. A estrutura de pistas do MIDI original NÃO é reproduzida: eventos
//   preservados de todas as pistas importadas vão para a pista musical.
// - Cada evento tem seu quadro convertido para tick por `quadroParaTick` a partir do instante absoluto, com um
//   único arredondamento (metade para cima); nada acumula erro. O tick 0 do arquivo fica em `origemFrames`
//   (padrão: `midiOrigin.anchorFrames`, ou 0). Trocar de mapa só muda os ticks escritos no arquivo; os quadros
//   do documento não são tocados.
// - Mapa `original` usa o `midiOrigin.tempoMap` (ticks reescalados para o novo `ppq`, andamento por semínima
//   intacto) e preserva meta (nome de pista, texto, marcadores...), sysex e demais eventos não editáveis do MIDI
//   original (das pistas/canais importados). Mapa `constante` (bpm + um compasso) não pode reposicionar esses
//   eventos de forma fiel: eles são recurso não representável.
// - Recurso não representável: sem `simplificar`, a exportação é recusada com `bloqueios` (todos listados);
//   com `simplificar: true`, é aplicada a simplificação indicada em cada item e a lista vai em `simplificacoes`.
//   Casos: item antes da origem (omitido), nota que colapsa em 0 ticks (vira 1 tick), notas da mesma altura/canal
//   aninhadas, que o pareamento FIFO leria trocadas (a mais cedo é encurtada), eventos preservados fora do mapa
//   original (omitidos). Falhas sem simplificação possível (mapa original ausente, tick acima do limite, opção
//   inválida) recusam sempre.
// - Velocidade de liberação (note-off) é sempre 64. Controles de canal afetam todas as notas do canal; curvas de
//   pitch bend sem RPN 0 de faixa não têm semitons presumidos (avisos).

import { LIMITES_MIDI, base64ParaBytes, lerMidi } from './midi.mjs';
import { PPQ_MAXIMO, TEMPO_US_MAXIMO, criarMapaTempo, mapaParaJson, quadroParaTick } from './tempo-midi.mjs';

/**
 * @typedef {{ codigo: string, caminho: string, mensagem: string }} ProblemaExportacao
 * @typedef {ProblemaExportacao & { acao: 'omitido' | 'ajustado', quantidade?: number }} Simplificacao
 */

export const CODIGOS_EXPORTACAO_MIDI = Object.freeze({
    OPCAO_INVALIDA: 'OPCAO_INVALIDA',
    MAPA_ORIGINAL_AUSENTE: 'MAPA_ORIGINAL_AUSENTE',
    TICK_EXCEDE: 'TICK_EXCEDE',
    ITEM_ANTES_DA_ORIGEM: 'ITEM_ANTES_DA_ORIGEM',
    NOTA_CURTA_DEMAIS: 'NOTA_CURTA_DEMAIS',
    NOTA_SOBREPOSTA_AMBIGUA: 'NOTA_SOBREPOSTA_AMBIGUA',
    EVENTO_PRESERVADO_FORA_DO_MAPA: 'EVENTO_PRESERVADO_FORA_DO_MAPA',
    EXPORTACAO_BLOQUEADA: 'EXPORTACAO_BLOQUEADA',
    // Avisos
    BEND_SEM_FAIXA: 'BEND_SEM_FAIXA',
    BEND_AFETA_CANAL: 'BEND_AFETA_CANAL',
    EVENTO_ORFAO_OMITIDO: 'EVENTO_ORFAO_OMITIDO',
    MIDI_ORIGEM_ILEGIVEL: 'MIDI_ORIGEM_ILEGIVEL',
});

const TICK_MAXIMO = 0x0fffffff;

/** @param {number} v */
function vlq(v) {
    const out = [v & 0x7f];
    let r = Math.floor(v / 128);
    while (r > 0) { out.unshift((r % 128) | 0x80); r = Math.floor(r / 128); }
    return out;
}

/** @param {number} n */
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/**
 * Tick reescalado de `de` para `para` PPQ, metade para cima (exato, em BigInt).
 * @param {number} tick @param {number} de @param {number} para
 */
function reescalar(tick, de, para) {
    if (de === para) return tick;
    return Number((2n * BigInt(tick) * BigInt(para) + BigInt(de)) / (2n * BigInt(de)));
}

/**
 * @typedef {Object} OpcoesExportacaoMidi
 * @property {number} [ppq] Padrão 480.
 * @property {'original' | 'constante'} [mapa] Padrão `original` se houver `midiOrigin.tempoMap`, senão `constante`.
 * @property {number} [bpm] Só para `constante` (padrão 120).
 * @property {{ numerador: number, denominador: number }} [compasso] Só para `constante` (padrão 4/4).
 * @property {0 | 1} [formato] Padrão 1.
 * @property {number} [origemFrames] Quadro do tick 0 (padrão `midiOrigin.anchorFrames` ou 0).
 * @property {boolean} [simplificar] Aceita as simplificações listadas em vez de recusar.
 */

/**
 * @typedef {Object} EventoSaida
 * @property {number} tick
 * @property {number} ordem Desempate no mesmo tick: condutor -2, preservado -1, note-off 0, controle 1, note-on 2.
 * @property {number} seq
 * @property {number[] | Uint8Array} bytes
 */

/**
 * @param {import('./documento.mjs').Partitura} partitura
 * @param {OpcoesExportacaoMidi} [opcoes]
 * @returns {{ ok: true, bytes: Uint8Array, formato: 0 | 1, ppq: number, tempoMap: import('./tempo-midi.mjs').MapaTempoJson, origemFrames: number, avisos: ProblemaExportacao[], simplificacoes: Simplificacao[], resumo: { notas: number, controles: number, preservados: number } }
 *   | { ok: false, erro: ProblemaExportacao, bloqueios: Simplificacao[] }}
 */
export function exportarMidi(partitura, opcoes = {}) {
    /** @param {string} codigo @param {string} caminho @param {string} mensagem */
    const fatal = (codigo, caminho, mensagem) => {
        const erro = { codigo, caminho, mensagem };
        /** @type {Simplificacao[]} */
        const bloqueios = [{ ...erro, acao: 'omitido' }];
        return { ok: /** @type {const} */ (false), erro, bloqueios };
    };
    const origemMidi = partitura.midiOrigin;
    const ppq = opcoes.ppq ?? 480;
    if (!Number.isSafeInteger(ppq) || ppq < 1 || ppq > PPQ_MAXIMO) return fatal(CODIGOS_EXPORTACAO_MIDI.OPCAO_INVALIDA, 'ppq', `ppq deve ser um inteiro de 1 a ${PPQ_MAXIMO}.`);
    const formato = opcoes.formato ?? 1;
    if (formato !== 0 && formato !== 1) return fatal(CODIGOS_EXPORTACAO_MIDI.OPCAO_INVALIDA, 'formato', 'formato deve ser 0 ou 1.');
    const modoMapa = opcoes.mapa ?? (origemMidi?.tempoMap ? 'original' : 'constante');
    if (modoMapa !== 'original' && modoMapa !== 'constante') return fatal(CODIGOS_EXPORTACAO_MIDI.OPCAO_INVALIDA, 'mapa', "mapa deve ser 'original' ou 'constante'.");
    const anchor = /** @type {any} */ (origemMidi)?.anchorFrames;
    const origem = opcoes.origemFrames ?? (Number.isSafeInteger(anchor) ? anchor : 0);
    if (!Number.isSafeInteger(origem)) return fatal(CODIGOS_EXPORTACAO_MIDI.OPCAO_INVALIDA, 'origemFrames', 'origemFrames deve ser um inteiro seguro.');
    const sampleRate = partitura.sampleRate;

    /** @type {import('./tempo-midi.mjs').MapaTempo} */
    let mapa;
    /** @type {number} */
    let ppqOriginal = ppq;
    if (modoMapa === 'original') {
        const tm = /** @type {any} */ (origemMidi?.tempoMap);
        if (!tm || !Array.isArray(tm.tempos) || !Array.isArray(tm.compassos) || !Number.isSafeInteger(tm.ppq)) {
            return fatal(CODIGOS_EXPORTACAO_MIDI.MAPA_ORIGINAL_AUSENTE, 'midiOrigin.tempoMap', 'A partitura não tem mapa de tempo MIDI original; use mapa: "constante".');
        }
        ppqOriginal = tm.ppq;
        const r = criarMapaTempo({
            ppq,
            tempos: tm.tempos.map((/** @type {any} */ t) => ({ tick: reescalar(t.tick, tm.ppq, ppq), usPorSemiminima: t.usPorSemiminima })),
            compassos: tm.compassos.map((/** @type {any} */ c) => ({ ...c, tick: reescalar(c.tick, tm.ppq, ppq) })),
        });
        if (!r.ok) return fatal(r.erro.codigo, `midiOrigin.tempoMap.${r.erro.caminho}`, r.erro.mensagem);
        mapa = r.mapa;
    } else {
        const bpm = opcoes.bpm ?? 120;
        const us = Math.round(60_000_000 / bpm);
        if (typeof bpm !== 'number' || !Number.isFinite(bpm) || bpm <= 0 || us < 1 || us > TEMPO_US_MAXIMO) return fatal(CODIGOS_EXPORTACAO_MIDI.OPCAO_INVALIDA, 'bpm', 'bpm fora do intervalo representável (1 a 16.777.215 µs por semínima).');
        const { numerador = 4, denominador = 4 } = opcoes.compasso ?? {};
        if (!Number.isInteger(numerador) || numerador < 1 || numerador > 255 || !Number.isInteger(denominador) || denominador < 1 || denominador > 65536 || (denominador & (denominador - 1)) !== 0) {
            return fatal(CODIGOS_EXPORTACAO_MIDI.OPCAO_INVALIDA, 'compasso', 'compasso deve ter numerador de 1 a 255 e denominador potência de 2.');
        }
        const r = criarMapaTempo({ ppq, tempos: [{ tick: 0, usPorSemiminima: us }], compassos: [{ tick: 0, numerador, denominador }] });
        if (!r.ok) return fatal(r.erro.codigo, r.erro.caminho, r.erro.mensagem);
        mapa = r.mapa;
    }

    /** @type {Simplificacao[]} */
    const problemas = [];
    /** @type {ProblemaExportacao[]} */
    const avisos = [];
    /** @type {EventoSaida[]} */
    const musicais = [];
    let seq = 0;

    /** @param {number} frame @returns {number | null} */
    const paraTick = (frame) => (frame < origem ? null : quadroParaTick(mapa, frame, sampleRate, { deslocamentoFrames: origem }));

    // ----- Notas -----
    /** @type {Array<{ i: number, id: string, s: number, e: number, canal: number, altura: number, velocidade: number }>} */
    const notas = [];
    for (const [i, n] of partitura.notes.entries()) {
        const s = paraTick(n.startFrame);
        if (s === null) {
            problemas.push({ codigo: CODIGOS_EXPORTACAO_MIDI.ITEM_ANTES_DA_ORIGEM, caminho: `notes[${i}]`, mensagem: `A nota "${n.id}" começa no quadro ${n.startFrame}, antes da origem do MIDI (${origem}); será omitida.`, acao: 'omitido' });
            continue;
        }
        let e = /** @type {number} */ (paraTick(n.startFrame + n.durationFrames));
        if (e <= s) {
            problemas.push({ codigo: CODIGOS_EXPORTACAO_MIDI.NOTA_CURTA_DEMAIS, caminho: `notes[${i}]`, mensagem: `A nota "${n.id}" (${n.durationFrames} quadros) vira 0 ticks com ppq ${ppq}; ficará com 1 tick.`, acao: 'ajustado' });
            e = s + 1;
        }
        notas.push({ i, id: n.id, s, e, canal: n.channel, altura: n.pitch, velocidade: n.velocity });
    }
    // Notas aninhadas da mesma chave: o FIFO leria os fins trocados. Ordem de abertura: (início, fim).
    notas.sort((a, b) => a.s - b.s || a.e - b.e || a.i - b.i);
    /** @type {Map<number, typeof notas>} */
    const porChave = new Map();
    for (const n of notas) {
        const chave = n.canal * 128 + n.altura;
        const lista = porChave.get(chave);
        if (!lista) { porChave.set(chave, [n]); continue; }
        for (const anterior of lista) {
            if (anterior.e > n.e) {
                problemas.push({ codigo: CODIGOS_EXPORTACAO_MIDI.NOTA_SOBREPOSTA_AMBIGUA, caminho: `notes[${anterior.i}]`, mensagem: `A nota "${anterior.id}" contém a nota "${n.id}" (mesmo canal e altura); um leitor MIDI pareia note-off pelo mais antigo e leria os fins trocados. A primeira será encurtada até o início da segunda.`, acao: 'ajustado' });
                anterior.e = n.s;
            }
        }
        lista.push(n);
    }
    for (const n of notas) {
        musicais.push({ tick: n.s, ordem: 2, seq: seq++, bytes: [0x90 | n.canal, n.altura, n.velocidade] });
        musicais.push({ tick: n.e, ordem: 0, seq: seq++, bytes: [0x80 | n.canal, n.altura, 64] });
    }

    // ----- Controles -----
    /** @type {Set<number>} */ const canaisComBend = new Set();
    /** @type {Map<number, { rpn0: boolean, rpn1: boolean, dado: boolean }>} */
    const rpn = new Map();
    for (const [i, c] of partitura.controls.entries()) {
        const t = paraTick(c.frame);
        if (t === null) {
            problemas.push({ codigo: CODIGOS_EXPORTACAO_MIDI.ITEM_ANTES_DA_ORIGEM, caminho: `controls[${i}]`, mensagem: `O controle "${c.id}" está no quadro ${c.frame}, antes da origem do MIDI (${origem}); será omitido.`, acao: 'omitido' });
            continue;
        }
        const ch = c.channel;
        /** @type {number[]} */
        let bytes;
        if (c.type === 'pitch-bend') {
            canaisComBend.add(ch);
            const v = c.value + 8192;
            bytes = [0xe0 | ch, v & 0x7f, v >> 7];
        } else if (c.type === 'controle') {
            const k = /** @type {number} */ (c.controller);
            const r = rpn.get(ch) ?? { rpn0: false, rpn1: false, dado: false };
            if (k === 101) r.rpn0 = c.value === 0;
            if (k === 100) r.rpn1 = c.value === 0;
            if (k === 6 && r.rpn0 && r.rpn1) r.dado = true;
            rpn.set(ch, r);
            bytes = [0xb0 | ch, k, c.value];
        } else if (c.type === 'programa') bytes = [0xc0 | ch, c.value];
        else bytes = [0xd0 | ch, c.value];
        musicais.push({ tick: t, ordem: 1, seq: seq++, bytes });
    }
    for (const ch of [...canaisComBend].sort((a, b) => a - b)) {
        if (!rpn.get(ch)?.dado) {
            avisos.push({ codigo: CODIGOS_EXPORTACAO_MIDI.BEND_SEM_FAIXA, caminho: `canal[${ch}]`, mensagem: `O canal ${ch} tem curva de pitch bend sem a faixa (RPN 0) definida; a abertura em semitons depende do instrumento e não é presumida.` });
        }
        if (notasSobrepostasNoCanal(partitura.notes, ch)) {
            avisos.push({ codigo: CODIGOS_EXPORTACAO_MIDI.BEND_AFETA_CANAL, caminho: `canal[${ch}]`, mensagem: `Pitch bend do canal ${ch} afeta todas as notas soando no canal, não notas individuais; há notas simultâneas.` });
        }
    }

    // ----- Eventos preservados do MIDI original -----
    let preservados = 0;
    if (origemMidi?.bytesBase64) {
        /** @type {ReturnType<typeof lerMidi> | null} */
        let lido = null;
        try { lido = lerMidi(base64ParaBytes(origemMidi.bytesBase64), { limites: LIMITES_MIDI }); } catch { lido = null; }
        if (!lido || !lido.ok) {
            const m = 'Não foi possível reler o MIDI original; eventos não editáveis não puderam ser preservados.';
            if (modoMapa === 'original') problemas.push({ codigo: CODIGOS_EXPORTACAO_MIDI.MIDI_ORIGEM_ILEGIVEL, caminho: 'midiOrigin.bytesBase64', mensagem: m, acao: 'omitido' });
            else avisos.push({ codigo: CODIGOS_EXPORTACAO_MIDI.MIDI_ORIGEM_ILEGIVEL, caminho: 'midiOrigin.bytesBase64', mensagem: m });
        } else {
            const pistasSel = Array.isArray(/** @type {any} */ (origemMidi).importedPistas) ? new Set(/** @type {number[]} */ (/** @type {any} */ (origemMidi).importedPistas)) : null;
            const canaisSel = Array.isArray(/** @type {any} */ (origemMidi).importedCanais) ? new Set(/** @type {number[]} */ (/** @type {any} */ (origemMidi).importedCanais)) : null;
            /** @type {Map<string, Simplificacao>} */
            const fora = new Map();
            let orfaos = 0;
            for (const p of lido.pistas) {
                if (pistasSel && !pistasSel.has(p.indice)) continue;
                for (const e of p.eventos) {
                    if (e.destino !== 'preservado') continue;
                    if (e.canal !== undefined && canaisSel && !canaisSel.has(e.canal)) continue;
                    if (e.tipo === 'note-on' || e.tipo === 'note-off') { orfaos += 1; continue; }
                    if (e.tipo === 'meta' && e.tipoMeta === 0x2f) continue;
                    if (modoMapa === 'original') {
                        musicais.push({ tick: reescalar(e.tick, ppqOriginal, ppq), ordem: -1, seq: seq++, bytes: e.bytes });
                        preservados += 1;
                    } else {
                        const rotulo = e.tipo === 'meta' ? `meta 0x${(e.tipoMeta ?? 0).toString(16)}` : e.tipo;
                        const chave = rotulo;
                        const atual = fora.get(chave);
                        if (atual) atual.quantidade = (atual.quantidade ?? 0) + 1;
                        else fora.set(chave, { codigo: CODIGOS_EXPORTACAO_MIDI.EVENTO_PRESERVADO_FORA_DO_MAPA, caminho: `midiOrigin.pistas[${p.indice}].eventos[${e.ordem}]`, mensagem: '', acao: 'omitido', quantidade: 1 });
                        const item = /** @type {Simplificacao} */ (fora.get(chave));
                        item.mensagem = `${item.quantidade} evento(s) "${rotulo}" do MIDI original (primeiro em ${item.caminho}) dependem do mapa de tempo original e não podem ser reposicionados com um mapa constante; serão omitidos.`;
                    }
                }
            }
            problemas.push(...fora.values());
            if (orfaos > 0) avisos.push({ codigo: CODIGOS_EXPORTACAO_MIDI.EVENTO_ORFAO_OMITIDO, caminho: 'midiOrigin', mensagem: `${orfaos} note-off(s) sem note-on do MIDI original não foram regravados.` });
        }
    }

    if (problemas.length > 0 && !opcoes.simplificar) {
        return {
            ok: false,
            erro: { codigo: CODIGOS_EXPORTACAO_MIDI.EXPORTACAO_BLOQUEADA, caminho: 'partitura', mensagem: `${problemas.length} recurso(s) não representável(is) neste mapa/ppq; revise a lista ou exporte com simplificar: true. A partitura não foi alterada.` },
            bloqueios: problemas,
        };
    }

    // ----- Condutor e escrita -----
    /** @type {EventoSaida[]} */
    const condutor = [];
    for (const t of mapa.tempos) {
        condutor.push({ tick: t.tick, ordem: -2, seq: seq++, bytes: [0xff, 0x51, 0x03, (t.usPorSemiminima >> 16) & 255, (t.usPorSemiminima >> 8) & 255, t.usPorSemiminima & 255] });
    }
    for (const c of mapa.compassos) {
        condutor.push({ tick: c.tick, ordem: -2, seq: seq++, bytes: [0xff, 0x58, 0x04, c.numerador, Math.log2(c.denominador), 24, 8] });
    }

    const trilhas = formato === 0 ? [[...condutor, ...musicais]] : [condutor, musicais];
    /** @type {number[][]} */
    const chunks = [];
    for (const [k, eventos] of trilhas.entries()) {
        eventos.sort((a, b) => a.tick - b.tick || a.ordem - b.ordem || a.seq - b.seq);
        /** @type {number[]} */
        const corpo = [];
        let anterior = 0;
        for (const e of eventos) {
            const delta = e.tick - anterior;
            if (e.tick > TICK_MAXIMO || delta > TICK_MAXIMO) {
                return fatal(CODIGOS_EXPORTACAO_MIDI.TICK_EXCEDE, `pistas[${k}]`, `Um evento cai no tick ${e.tick}, acima do máximo codificável (${TICK_MAXIMO}); use ppq menor ou outro mapa.`);
            }
            corpo.push(...vlq(delta), ...e.bytes);
            anterior = e.tick;
        }
        corpo.push(0x00, 0xff, 0x2f, 0x00);
        chunks.push([0x4d, 0x54, 0x72, 0x6b, ...u32(corpo.length), ...corpo]);
    }
    const bytes = Uint8Array.from([0x4d, 0x54, 0x68, 0x64, ...u32(6), 0, formato, (trilhas.length >> 8) & 255, trilhas.length & 255, (ppq >> 8) & 255, ppq & 255, ...chunks.flat()]);
    return {
        ok: true,
        bytes,
        formato,
        ppq,
        tempoMap: mapaParaJson(mapa),
        origemFrames: origem,
        avisos,
        simplificacoes: problemas,
        resumo: { notas: notas.length, controles: partitura.controls.length - problemas.filter((p) => p.caminho.startsWith('controls[')).length, preservados },
    };
}

/**
 * Há duas notas do canal soando ao mesmo tempo?
 * @param {import('./documento.mjs').Nota[]} notas
 * @param {number} canal
 */
function notasSobrepostasNoCanal(notas, canal) {
    const doCanal = notas.filter((n) => n.channel === canal).sort((a, b) => a.startFrame - b.startFrame);
    let fim = -1;
    for (const n of doCanal) {
        if (n.startFrame < fim) return true;
        fim = Math.max(fim, n.startFrame + n.durationFrames);
    }
    return false;
}

/**
 * Exporta uma partitura de um documento do projeto (sem mutá-lo).
 * @param {any} documento
 * @param {string} scoreId
 * @param {OpcoesExportacaoMidi} [opcoes]
 */
export function exportarMidiDoDocumento(documento, scoreId, opcoes = {}) {
    const partitura = documento?.extensions?.instrumentos?.data?.scores?.find((/** @type {any} */ p) => p.id === scoreId);
    if (!partitura) {
        const erro = { codigo: 'INEXISTENTE', caminho: 'scoreId', mensagem: `Partitura inexistente: "${scoreId}".` };
        /** @type {Simplificacao[]} */
        const bloqueios = [{ ...erro, acao: 'omitido' }];
        return { ok: /** @type {const} */ (false), erro, bloqueios };
    }
    return exportarMidi(partitura, opcoes);
}
