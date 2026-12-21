// @ts-check
// Parser SMF (Standard MIDI File) puro: sem I/O, sem `node:` e sem Buffer; roda no navegador e no Node.
//
// Regras fixadas aqui (IN09a):
// - Formatos 0 e 1 com divisão PPQ são `editavel`. Formato 2 e divisão SMPTE são `somente-leitura`: o arquivo é
//   lido e os eventos ficam disponíveis, mas nenhuma nota é pareada nem convertida (sem conversão silenciosa).
// - Pareamento note-on/note-off: FIFO por (pista, canal, altura). O primeiro note-off fecha o note-on mais
//   antigo ainda aberto da mesma chave. Note-on de velocidade 0 é note-off. Eventos no mesmo tick mantêm a
//   ordem do arquivo; a ordem global é (tick, pista, ordem na pista).
// - Nota sem fechamento: é fechada no fim da pista (tick do End of Track, ou do último evento) e marcada com
//   `semFechamento: true` mais um aviso `NOTA_SEM_FECHAMENTO` com o caminho do evento. Note-off sem note-on vira
//   aviso `NOTA_OFF_SEM_ON` e o evento fica em `destino: 'preservado'`. Nada é descartado em silêncio.
// - Erro estrutural (truncamento, chunk inválido, varint longo, status inválido) devolve `{ ok: false, erro }`
//   sem resultado parcial. Problemas por item (recuperáveis) vão em `avisos`.
// - Limites são conferidos antes de alocar (ver `LIMITES_MIDI`). Um chamador só pode reduzi-los.
// - Eventos de canal com running status são guardados em `bytes` já expandidos (status explícito); eventos
//   meta/sysex guardam os bytes originais (status, comprimento em varint e dados) como visão da cópia dos bytes.

/**
 * @typedef {Object} ProblemaMidi
 * @property {string} codigo
 * @property {string} caminho
 * @property {string} mensagem
 */

/** Tetos aplicados antes de alocar. */
export const LIMITES_MIDI = Object.freeze({
    bytesArquivo: 16 * 1024 * 1024,
    eventosTotais: 1_000_000,
    pistas: 256,
    chunks: 1024,
    bytesVarint: 4,
});

export const CODIGOS_MIDI = Object.freeze({
    ARQUIVO_INVALIDO: 'ARQUIVO_INVALIDO',
    LIMITE_BYTES: 'LIMITE_BYTES',
    LIMITE_EVENTOS: 'LIMITE_EVENTOS',
    LIMITE_PISTAS: 'LIMITE_PISTAS',
    LIMITE_CHUNKS: 'LIMITE_CHUNKS',
    CABECALHO_INVALIDO: 'CABECALHO_INVALIDO',
    FORMATO_INVALIDO: 'FORMATO_INVALIDO',
    DIVISAO_INVALIDA: 'DIVISAO_INVALIDA',
    CHUNK_TRUNCADO: 'CHUNK_TRUNCADO',
    EVENTO_TRUNCADO: 'EVENTO_TRUNCADO',
    VARINT_LONGO: 'VARINT_LONGO',
    RUNNING_STATUS_AUSENTE: 'RUNNING_STATUS_AUSENTE',
    STATUS_INVALIDO: 'STATUS_INVALIDO',
    DADO_INVALIDO: 'DADO_INVALIDO',
    TICK_EXCEDE: 'TICK_EXCEDE',
    BASE64_INVALIDO: 'BASE64_INVALIDO',
    // Avisos
    NOTA_SEM_FECHAMENTO: 'NOTA_SEM_FECHAMENTO',
    NOTA_OFF_SEM_ON: 'NOTA_OFF_SEM_ON',
    META_INVALIDA: 'META_INVALIDA',
    FIM_DE_PISTA_AUSENTE: 'FIM_DE_PISTA_AUSENTE',
    BYTES_APOS_FIM_DE_PISTA: 'BYTES_APOS_FIM_DE_PISTA',
    PISTAS_DIVERGEM_DO_CABECALHO: 'PISTAS_DIVERGEM_DO_CABECALHO',
    SOMENTE_LEITURA: 'SOMENTE_LEITURA',
});

/** Controlador 64 (pedal de sustain). Valores >= 64 significam pedal pressionado. */
export const CC_PEDAL_SUSTAIN = 64;
/** Centro do pitch bend de 14 bits. */
export const CENTRO_PITCH_BEND = 8192;
/** Tempo padrão (µs por semínima) antes do primeiro evento 0x51. */
export const TEMPO_PADRAO_US = 500_000;

/**
 * @typedef {'note-on' | 'note-off' | 'cc' | 'pitch-bend' | 'program' | 'pressao-canal' | 'aftertouch-poli'
 *   | 'meta' | 'tempo' | 'compasso' | 'sysex'} TipoEventoMidi
 */

/**
 * Evento bruto de uma pista, com tick absoluto.
 * `destino` diz o que o importador faz com ele: `nota` (note-on/off), `controle` (vira controle temporal),
 * `mapa` (tempo/compasso, alimenta o mapa temporal) ou `preservado` (só guardado para exportação).
 * @typedef {Object} EventoMidi
 * @property {number} pista
 * @property {number} ordem Índice do evento na pista.
 * @property {number} tick Tick absoluto.
 * @property {TipoEventoMidi} tipo
 * @property {'nota' | 'controle' | 'mapa' | 'preservado'} destino
 * @property {Uint8Array} bytes Bytes crus do evento (sem delta); running status já expandido.
 * @property {number} [canal] 0-15
 * @property {number} [altura]
 * @property {number} [velocidade] note-on; para note-off é a velocidade de liberação (64 se veio de note-on 0).
 * @property {boolean} [velocidadeZero] note-off que veio de note-on com velocidade 0.
 * @property {number} [controlador]
 * @property {number} [valor] CC 0-127, pressão 0-127, pitch bend 0-16383 (centro 8192).
 * @property {number} [programa]
 * @property {number} [tipoMeta]
 * @property {Uint8Array} [dados] Dados de meta/sysex.
 * @property {number} [usPorSemiminima] Evento `tempo`.
 * @property {number} [numerador] Evento `compasso`.
 * @property {number} [denominador] Evento `compasso`.
 * @property {number} [clocksPorClique] Evento `compasso`.
 * @property {number} [trintaEDoisPorSemiminima] Evento `compasso`.
 */

/**
 * @typedef {Object} PistaMidi
 * @property {number} indice
 * @property {string} [nome]
 * @property {EventoMidi[]} eventos
 * @property {number} fimTick Tick do End of Track (ou do último evento, se ausente).
 * @property {boolean} temFimDePista
 * @property {number} ordemChunk Posição do chunk entre todos os chunks do arquivo.
 */

/**
 * Nota pareada, ainda em ticks.
 * @typedef {Object} NotaMidi
 * @property {number} pista
 * @property {number} canal
 * @property {number} altura
 * @property {number} velocidade 1-127
 * @property {number} [velocidadeOff]
 * @property {number} tickInicio
 * @property {number} tickFim
 * @property {number} ordemOn Índice do note-on na pista (base dos IDs estáveis).
 * @property {number | null} ordemOff Índice do note-off, ou `null` se sem fechamento.
 * @property {boolean} semFechamento
 */

/**
 * @typedef {Object} ChunkDesconhecido
 * @property {string} id Quatro caracteres.
 * @property {number} ordemChunk
 * @property {Uint8Array} bytes Dados do chunk (sem o cabeçalho de 8 bytes).
 */

/**
 * @typedef {{ tipo: 'ppq', ppq: number } | { tipo: 'smpte', fps: number, ticksPorQuadro: number }} DivisaoMidi
 */

/**
 * @typedef {Object} ResultadoMidi
 * @property {true} ok
 * @property {0 | 1 | 2} formato
 * @property {DivisaoMidi} divisao
 * @property {'editavel' | 'somente-leitura'} classificacao
 * @property {string} [explicacao] Presente quando `somente-leitura`.
 * @property {Uint8Array} bytes Cópia dos bytes originais (base do `midiOrigin`).
 * @property {PistaMidi[]} pistas
 * @property {ChunkDesconhecido[]} chunksDesconhecidos
 * @property {NotaMidi[]} notas Pareadas e ordenadas por (tickInicio, pista, ordemOn); vazio se somente leitura.
 * @property {ProblemaMidi[]} avisos
 * @property {number} totalEventos
 */

/** @typedef {{ ok: false, erro: ProblemaMidi, avisos: ProblemaMidi[] }} FalhaMidi */

class ErroMidi extends Error {
    /** @param {string} codigo @param {string} caminho @param {string} mensagem */
    constructor(codigo, caminho, mensagem) {
        super(mensagem);
        this.codigo = codigo;
        this.caminho = caminho;
    }
}

/**
 * @param {Partial<typeof LIMITES_MIDI> | undefined} pedidos
 * @returns {typeof LIMITES_MIDI}
 */
function limitesEfetivos(pedidos) {
    if (!pedidos) return LIMITES_MIDI;
    /** @type {Record<string, number>} */
    const saida = { ...LIMITES_MIDI };
    for (const [k, base] of Object.entries(LIMITES_MIDI)) {
        const v = /** @type {Record<string, unknown>} */ (pedidos)[k];
        if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) saida[k] = Math.min(base, v);
    }
    return /** @type {typeof LIMITES_MIDI} */ (saida);
}

/**
 * @param {Uint8Array} dados
 * @param {number} pos
 * @param {number} fim Exclusivo.
 * @param {string} caminho
 * @param {number} maxBytes
 * @returns {{ valor: number, pos: number }}
 */
function lerVarint(dados, pos, fim, caminho, maxBytes) {
    let valor = 0;
    for (let i = 0; i < maxBytes; i += 1) {
        if (pos >= fim) throw new ErroMidi(CODIGOS_MIDI.EVENTO_TRUNCADO, caminho, 'Número de comprimento variável truncado.');
        const b = dados[pos++];
        valor = valor * 128 + (b & 0x7f);
        if ((b & 0x80) === 0) return { valor, pos };
    }
    throw new ErroMidi(CODIGOS_MIDI.VARINT_LONGO, caminho, `Número de comprimento variável com mais de ${maxBytes} bytes.`);
}

/** @param {Uint8Array} d @param {number} p */
function u32(d, p) {
    return d[p] * 0x1000000 + d[p + 1] * 0x10000 + d[p + 2] * 0x100 + d[p + 3];
}

/** @param {Uint8Array} d @param {number} p */
function id4(d, p) {
    return String.fromCharCode(d[p], d[p + 1], d[p + 2], d[p + 3]);
}

/**
 * @typedef {Object} EstadoParser
 * @property {Uint8Array} dados
 * @property {typeof LIMITES_MIDI} limites
 * @property {number} eventos
 * @property {ProblemaMidi[]} avisos
 */

/**
 * @param {EstadoParser} estado
 * @param {number} indice
 * @param {number} ini
 * @param {number} fim
 * @param {number} ordemChunk
 * @param {boolean} parear
 * @returns {{ pista: PistaMidi, notas: NotaMidi[] }}
 */
function lerPista(estado, indice, ini, fim, ordemChunk, parear) {
    const { dados, limites, avisos } = estado;
    /** @type {EventoMidi[]} */
    const eventos = [];
    /** @type {NotaMidi[]} */
    const notas = [];
    /** @type {Map<number, NotaMidi[]>} */
    const abertas = new Map();
    /** @type {PistaMidi} */
    const pista = { indice, eventos, fimTick: 0, temFimDePista: false, ordemChunk };
    let pos = ini;
    let tick = 0;
    let running = -1;

    while (pos < fim) {
        const caminho = `pistas[${indice}].eventos[${eventos.length}]`;
        if (estado.eventos >= limites.eventosTotais) {
            throw new ErroMidi(CODIGOS_MIDI.LIMITE_EVENTOS, caminho, `O arquivo excede o limite de ${limites.eventosTotais} eventos.`);
        }
        const delta = lerVarint(dados, pos, fim, caminho, limites.bytesVarint);
        pos = delta.pos;
        tick += delta.valor;
        if (!Number.isSafeInteger(tick)) throw new ErroMidi(CODIGOS_MIDI.TICK_EXCEDE, caminho, 'Tick absoluto excede o maior inteiro seguro.');
        if (pos >= fim) throw new ErroMidi(CODIGOS_MIDI.EVENTO_TRUNCADO, caminho, 'Evento sem byte de status.');

        const inicioEvento = pos;
        let status = dados[pos];
        /** @type {Uint8Array} */
        let bytes;
        /** @type {EventoMidi} */
        let ev;

        if (status >= 0xf0) {
            running = -1; // sysex e meta cancelam o running status
            pos += 1;
            if (status === 0xff) {
                if (pos >= fim) throw new ErroMidi(CODIGOS_MIDI.EVENTO_TRUNCADO, caminho, 'Evento meta sem tipo.');
                const tipoMeta = dados[pos++];
                const comp = lerVarint(dados, pos, fim, caminho, limites.bytesVarint);
                pos = comp.pos;
                if (comp.valor > fim - pos) throw new ErroMidi(CODIGOS_MIDI.EVENTO_TRUNCADO, caminho, `Evento meta declara ${comp.valor} bytes e restam ${fim - pos} na pista.`);
                const d = dados.subarray(pos, pos + comp.valor);
                pos += comp.valor;
                bytes = dados.subarray(inicioEvento, pos);
                ev = { pista: indice, ordem: eventos.length, tick, tipo: 'meta', destino: 'preservado', bytes, tipoMeta, dados: d };
                if (tipoMeta === 0x51) {
                    if (d.length === 3) {
                        const us = d[0] * 65536 + d[1] * 256 + d[2];
                        if (us >= 1) { ev.tipo = 'tempo'; ev.destino = 'mapa'; ev.usPorSemiminima = us; }
                        else avisos.push({ codigo: CODIGOS_MIDI.META_INVALIDA, caminho, mensagem: 'Evento de tempo com 0 µs por semínima foi ignorado (preservado).' });
                    } else avisos.push({ codigo: CODIGOS_MIDI.META_INVALIDA, caminho, mensagem: `Evento de tempo com ${d.length} bytes (esperado 3) foi ignorado (preservado).` });
                } else if (tipoMeta === 0x58) {
                    if (d.length === 4 && d[0] >= 1 && d[1] <= 16) {
                        ev.tipo = 'compasso'; ev.destino = 'mapa';
                        ev.numerador = d[0]; ev.denominador = 2 ** d[1]; ev.clocksPorClique = d[2]; ev.trintaEDoisPorSemiminima = d[3];
                    } else avisos.push({ codigo: CODIGOS_MIDI.META_INVALIDA, caminho, mensagem: 'Evento de compasso inválido foi ignorado (preservado).' });
                } else if (tipoMeta === 0x03 && pista.nome === undefined) {
                    pista.nome = new TextDecoder('utf-8').decode(d);
                } else if (tipoMeta === 0x2f) {
                    if (d.length !== 0) avisos.push({ codigo: CODIGOS_MIDI.META_INVALIDA, caminho, mensagem: 'End of Track com dados.' });
                }
            } else if (status === 0xf0 || status === 0xf7) {
                const comp = lerVarint(dados, pos, fim, caminho, limites.bytesVarint);
                pos = comp.pos;
                if (comp.valor > fim - pos) throw new ErroMidi(CODIGOS_MIDI.EVENTO_TRUNCADO, caminho, `Sysex declara ${comp.valor} bytes e restam ${fim - pos} na pista.`);
                const d = dados.subarray(pos, pos + comp.valor);
                pos += comp.valor;
                bytes = dados.subarray(inicioEvento, pos);
                ev = { pista: indice, ordem: eventos.length, tick, tipo: 'sysex', destino: 'preservado', bytes, tipoMeta: status, dados: d };
            } else {
                throw new ErroMidi(CODIGOS_MIDI.STATUS_INVALIDO, caminho, `Status 0x${status.toString(16)} não é permitido em arquivo MIDI.`);
            }
        } else {
            let explicito = true;
            if (status < 0x80) {
                if (running < 0) throw new ErroMidi(CODIGOS_MIDI.RUNNING_STATUS_AUSENTE, caminho, 'Byte de dados sem running status anterior.');
                status = running;
                explicito = false;
            } else {
                pos += 1;
                running = status;
            }
            const tipoCanal = status >> 4;
            const canal = status & 0x0f;
            const nDados = tipoCanal === 0xc || tipoCanal === 0xd ? 1 : 2;
            if (fim - pos < nDados) throw new ErroMidi(CODIGOS_MIDI.EVENTO_TRUNCADO, caminho, 'Evento de canal truncado.');
            const d1 = dados[pos];
            const d2 = nDados === 2 ? dados[pos + 1] : 0;
            if (d1 > 0x7f || d2 > 0x7f) throw new ErroMidi(CODIGOS_MIDI.DADO_INVALIDO, caminho, 'Byte de dados com bit alto ligado.');
            pos += nDados;
            bytes = explicito ? dados.subarray(inicioEvento, pos) : (nDados === 2 ? Uint8Array.of(status, d1, d2) : Uint8Array.of(status, d1));
            const base = { pista: indice, ordem: eventos.length, tick, bytes, canal };
            switch (tipoCanal) {
                case 0x8: ev = { ...base, tipo: 'note-off', destino: 'nota', altura: d1, velocidade: d2 }; break;
                case 0x9:
                    ev = d2 === 0
                        ? { ...base, tipo: 'note-off', destino: 'nota', altura: d1, velocidade: 64, velocidadeZero: true }
                        : { ...base, tipo: 'note-on', destino: 'nota', altura: d1, velocidade: d2 };
                    break;
                case 0xa: ev = { ...base, tipo: 'aftertouch-poli', destino: 'preservado', altura: d1, valor: d2 }; break;
                case 0xb: ev = { ...base, tipo: 'cc', destino: 'controle', controlador: d1, valor: d2 }; break;
                case 0xc: ev = { ...base, tipo: 'program', destino: 'controle', programa: d1, valor: d1 }; break;
                case 0xd: ev = { ...base, tipo: 'pressao-canal', destino: 'controle', valor: d1 }; break;
                default: ev = { ...base, tipo: 'pitch-bend', destino: 'controle', valor: d1 | (d2 << 7) }; break;
            }
        }

        estado.eventos += 1;
        eventos.push(ev);

        if (parear && ev.destino === 'nota' && ev.canal !== undefined && ev.altura !== undefined) {
            const chave = ev.canal * 128 + ev.altura;
            if (ev.tipo === 'note-on') {
                /** @type {NotaMidi} */
                const nota = { pista: indice, canal: ev.canal, altura: ev.altura, velocidade: ev.velocidade ?? 1, tickInicio: tick, tickFim: tick, ordemOn: ev.ordem, ordemOff: null, semFechamento: true };
                const fila = abertas.get(chave);
                if (fila) fila.push(nota); else abertas.set(chave, [nota]);
                notas.push(nota);
            } else {
                const fila = abertas.get(chave);
                const nota = fila?.shift();
                if (nota) {
                    nota.tickFim = tick;
                    nota.ordemOff = ev.ordem;
                    nota.semFechamento = false;
                    if (!ev.velocidadeZero) nota.velocidadeOff = ev.velocidade;
                } else {
                    ev.destino = 'preservado';
                    avisos.push({ codigo: CODIGOS_MIDI.NOTA_OFF_SEM_ON, caminho, mensagem: `Note-off sem note-on aberto (canal ${ev.canal}, altura ${ev.altura}); evento preservado, nenhuma nota criada.` });
                }
            }
        }

        if (ev.tipo === 'meta' && ev.tipoMeta === 0x2f) {
            pista.temFimDePista = true;
            if (pos < fim) avisos.push({ codigo: CODIGOS_MIDI.BYTES_APOS_FIM_DE_PISTA, caminho, mensagem: `${fim - pos} bytes após o End of Track foram ignorados (continuam nos bytes originais).` });
            break;
        }
    }

    pista.fimTick = tick;
    if (!pista.temFimDePista) {
        avisos.push({ codigo: CODIGOS_MIDI.FIM_DE_PISTA_AUSENTE, caminho: `pistas[${indice}]`, mensagem: 'Pista sem End of Track; o fim foi assumido no último evento.' });
    }
    if (parear) {
        for (const nota of notas) {
            if (!nota.semFechamento) continue;
            nota.tickFim = pista.fimTick;
            avisos.push({
                codigo: CODIGOS_MIDI.NOTA_SEM_FECHAMENTO,
                caminho: `pistas[${indice}].eventos[${nota.ordemOn}]`,
                mensagem: `Nota sem note-off (canal ${nota.canal}, altura ${nota.altura}); fechada no fim da pista (tick ${pista.fimTick}).`,
            });
        }
    }
    return { pista, notas };
}

/**
 * Lê um SMF. Nunca lança por conteúdo inválido: devolve `{ ok: false, erro }` (erro estrutural) ou o resultado
 * com `avisos` por item.
 * @param {Uint8Array | ArrayBuffer} entrada
 * @param {{ limites?: Partial<typeof LIMITES_MIDI> }} [opcoes] Só podem reduzir os tetos.
 * @returns {ResultadoMidi | FalhaMidi}
 */
export function lerMidi(entrada, opcoes = {}) {
    /** @type {ProblemaMidi[]} */
    const avisos = [];
    try {
        return lerMidiInterno(entrada, limitesEfetivos(opcoes.limites), avisos);
    } catch (e) {
        if (e instanceof ErroMidi) return { ok: false, erro: { codigo: e.codigo, caminho: e.caminho, mensagem: e.message }, avisos };
        throw e;
    }
}

/**
 * @param {Uint8Array | ArrayBuffer} entrada
 * @param {typeof LIMITES_MIDI} limites
 * @param {ProblemaMidi[]} avisos
 * @returns {ResultadoMidi}
 */
function lerMidiInterno(entrada, limites, avisos) {
    const origem = entrada instanceof ArrayBuffer ? new Uint8Array(entrada) : entrada;
    if (!(origem instanceof Uint8Array)) throw new ErroMidi(CODIGOS_MIDI.ARQUIVO_INVALIDO, 'arquivo', 'Entrada deve ser Uint8Array ou ArrayBuffer.');
    if (origem.length > limites.bytesArquivo) {
        throw new ErroMidi(CODIGOS_MIDI.LIMITE_BYTES, 'arquivo', `Arquivo com ${origem.length} bytes excede o limite de ${limites.bytesArquivo}.`);
    }
    if (origem.length < 14) throw new ErroMidi(CODIGOS_MIDI.CHUNK_TRUNCADO, 'cabecalho', 'Arquivo menor que o cabeçalho MThd.');
    const dados = origem.slice();
    if (id4(dados, 0) !== 'MThd') throw new ErroMidi(CODIGOS_MIDI.CABECALHO_INVALIDO, 'cabecalho', 'Arquivo não começa com MThd.');
    const compCab = u32(dados, 4);
    if (compCab < 6) throw new ErroMidi(CODIGOS_MIDI.CABECALHO_INVALIDO, 'cabecalho', `MThd com comprimento ${compCab} (mínimo 6).`);
    if (compCab > dados.length - 8) throw new ErroMidi(CODIGOS_MIDI.CHUNK_TRUNCADO, 'cabecalho', `MThd declara ${compCab} bytes e restam ${dados.length - 8}.`);
    const formato = (dados[8] << 8) | dados[9];
    const declaradas = (dados[10] << 8) | dados[11];
    const rawDivisao = (dados[12] << 8) | dados[13];
    if (formato > 2) throw new ErroMidi(CODIGOS_MIDI.FORMATO_INVALIDO, 'cabecalho.formato', `Formato SMF ${formato} não existe (0, 1 ou 2).`);
    if (declaradas > limites.pistas) throw new ErroMidi(CODIGOS_MIDI.LIMITE_PISTAS, 'cabecalho.pistas', `O cabeçalho declara ${declaradas} pistas; o limite é ${limites.pistas}.`);
    if (formato === 0 && declaradas !== 1) avisos.push({ codigo: CODIGOS_MIDI.PISTAS_DIVERGEM_DO_CABECALHO, caminho: 'cabecalho.pistas', mensagem: `Formato 0 declara ${declaradas} pistas (esperado 1).` });

    /** @type {DivisaoMidi} */
    let divisao;
    if (rawDivisao & 0x8000) {
        const fps = 256 - (rawDivisao >> 8);
        const ticksPorQuadro = rawDivisao & 0xff;
        if (![24, 25, 29, 30].includes(fps) || ticksPorQuadro === 0) throw new ErroMidi(CODIGOS_MIDI.DIVISAO_INVALIDA, 'cabecalho.divisao', 'Divisão SMPTE inválida.');
        divisao = { tipo: 'smpte', fps, ticksPorQuadro };
    } else {
        if (rawDivisao === 0) throw new ErroMidi(CODIGOS_MIDI.DIVISAO_INVALIDA, 'cabecalho.divisao', 'PPQ 0 é inválido.');
        divisao = { tipo: 'ppq', ppq: rawDivisao };
    }

    /** @type {string[]} */
    const motivos = [];
    if (formato === 2) motivos.push('formato 2 (pistas independentes, cada uma com sua própria sequência)');
    if (divisao.tipo === 'smpte') motivos.push('divisão SMPTE (tempo absoluto em quadros de vídeo, sem relação com andamento)');
    const somenteLeitura = motivos.length > 0;

    /** @type {EstadoParser} */
    const estado = { dados, limites, eventos: 0, avisos };
    /** @type {PistaMidi[]} */
    const pistas = [];
    /** @type {ChunkDesconhecido[]} */
    const desconhecidos = [];
    /** @type {NotaMidi[]} */
    let notas = [];
    let pos = 8 + compCab;
    let chunks = 1;
    while (pos < dados.length) {
        if (dados.length - pos < 8) throw new ErroMidi(CODIGOS_MIDI.CHUNK_TRUNCADO, `chunks[${chunks}]`, `Restam ${dados.length - pos} bytes, menos que um cabeçalho de chunk (8).`);
        if (chunks >= limites.chunks) throw new ErroMidi(CODIGOS_MIDI.LIMITE_CHUNKS, `chunks[${chunks}]`, `O arquivo excede o limite de ${limites.chunks} chunks.`);
        const id = id4(dados, pos);
        const comp = u32(dados, pos + 4);
        const ini = pos + 8;
        if (comp > dados.length - ini) throw new ErroMidi(CODIGOS_MIDI.CHUNK_TRUNCADO, `chunks[${chunks}]`, `Chunk "${id}" declara ${comp} bytes e restam ${dados.length - ini}.`);
        if (id === 'MTrk') {
            if (pistas.length >= limites.pistas) throw new ErroMidi(CODIGOS_MIDI.LIMITE_PISTAS, `pistas[${pistas.length}]`, `O arquivo excede o limite de ${limites.pistas} pistas.`);
            const r = lerPista(estado, pistas.length, ini, ini + comp, chunks, !somenteLeitura);
            pistas.push(r.pista);
            notas = notas.concat(r.notas);
        } else {
            desconhecidos.push({ id, ordemChunk: chunks, bytes: dados.slice(ini, ini + comp) });
        }
        chunks += 1;
        pos = ini + comp;
    }
    if (pistas.length !== declaradas) {
        avisos.push({ codigo: CODIGOS_MIDI.PISTAS_DIVERGEM_DO_CABECALHO, caminho: 'cabecalho.pistas', mensagem: `O cabeçalho declara ${declaradas} pistas e o arquivo tem ${pistas.length}.` });
    }
    notas.sort((a, b) => a.tickInicio - b.tickInicio || a.pista - b.pista || a.ordemOn - b.ordemOn);

    /** @type {ResultadoMidi} */
    const resultado = {
        ok: true,
        formato: /** @type {0 | 1 | 2} */ (formato),
        divisao,
        classificacao: somenteLeitura ? 'somente-leitura' : 'editavel',
        bytes: dados,
        pistas,
        chunksDesconhecidos: desconhecidos,
        notas,
        avisos,
        totalEventos: estado.eventos,
    };
    if (somenteLeitura) {
        resultado.explicacao = `Leitura protegida: ${motivos.join(' e ')}. Os eventos foram lidos e os bytes originais preservados, mas nenhuma nota foi convertida para quadros do projeto.`;
        avisos.push({ codigo: CODIGOS_MIDI.SOMENTE_LEITURA, caminho: 'cabecalho', mensagem: resultado.explicacao });
    }
    return resultado;
}

/**
 * Seleciona notas e controles por pista e/ou canal (omitido = todos). Mantém a ordem global (tick, pista, ordem).
 * @param {ResultadoMidi} resultado
 * @param {{ pistas?: number[], canais?: number[] }} [selecao]
 * @returns {{ notas: NotaMidi[], controles: EventoMidi[] }}
 */
export function selecionarEventos(resultado, selecao = {}) {
    const pistas = selecao.pistas ? new Set(selecao.pistas) : null;
    const canais = selecao.canais ? new Set(selecao.canais) : null;
    const notas = resultado.notas.filter((n) => (!pistas || pistas.has(n.pista)) && (!canais || canais.has(n.canal)));
    /** @type {EventoMidi[]} */
    const controles = [];
    for (const p of resultado.pistas) {
        if (pistas && !pistas.has(p.indice)) continue;
        for (const e of p.eventos) {
            if (e.destino === 'controle' && (!canais || (e.canal !== undefined && canais.has(e.canal)))) controles.push(e);
        }
    }
    controles.sort((a, b) => a.tick - b.tick || a.pista - b.pista || a.ordem - b.ordem);
    return { notas, controles };
}

/**
 * Notas e controles por (pista, canal), para o usuário escolher o que importar.
 * @param {ResultadoMidi} resultado
 * @returns {Array<{ pista: number, nomePista?: string, canal: number, notas: number, controles: number }>}
 */
export function resumirPistasCanais(resultado) {
    /** @type {Map<string, { pista: number, nomePista?: string, canal: number, notas: number, controles: number }>} */
    const mapa = new Map();
    /** @param {number} pista @param {number} canal */
    const item = (pista, canal) => {
        const k = `${pista}:${canal}`;
        let v = mapa.get(k);
        if (!v) { v = { pista, nomePista: resultado.pistas[pista]?.nome, canal, notas: 0, controles: 0 }; mapa.set(k, v); }
        return v;
    };
    for (const n of resultado.notas) item(n.pista, n.canal).notas += 1;
    for (const p of resultado.pistas) for (const e of p.eventos) if (e.destino === 'controle' && e.canal !== undefined) item(p.indice, e.canal).controles += 1;
    return [...mapa.values()].sort((a, b) => a.pista - b.pista || a.canal - b.canal);
}

const ALFABETO = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** @type {Int8Array} */
const INVERSO = (() => {
    const t = new Int8Array(128).fill(-1);
    for (let i = 0; i < ALFABETO.length; i += 1) t[ALFABETO.charCodeAt(i)] = i;
    return t;
})();

/**
 * Base64 padrão (com `=`), sem `btoa`/Buffer. Aceita arquivos até `LIMITES_MIDI.bytesArquivo`.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesParaBase64(bytes) {
    /** @type {string[]} */
    const partes = [];
    let atual = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
        atual += ALFABETO[(n >> 18) & 63] + ALFABETO[(n >> 12) & 63]
            + (i + 1 < bytes.length ? ALFABETO[(n >> 6) & 63] : '=')
            + (i + 2 < bytes.length ? ALFABETO[n & 63] : '=');
        if (atual.length >= 8192) { partes.push(atual); atual = ''; }
    }
    partes.push(atual);
    return partes.join('');
}

/**
 * Inverso de `bytesParaBase64`. Lança `RangeError` (código `BASE64_INVALIDO`) para texto inválido.
 * @param {string} texto
 * @returns {Uint8Array}
 */
export function base64ParaBytes(texto) {
    if (typeof texto !== 'string' || texto.length % 4 !== 0) throw new RangeError(`${CODIGOS_MIDI.BASE64_INVALIDO}: tamanho inválido.`);
    const pad = texto.endsWith('==') ? 2 : texto.endsWith('=') ? 1 : 0;
    const saida = new Uint8Array((texto.length / 4) * 3 - pad);
    let o = 0;
    for (let i = 0; i < texto.length; i += 4) {
        let n = 0;
        for (let j = 0; j < 4; j += 1) {
            const c = texto.charCodeAt(i + j);
            const eh = c === 61 && i + j >= texto.length - pad;
            const v = eh ? 0 : c < 128 ? INVERSO[c] : -1;
            if (v < 0) throw new RangeError(`${CODIGOS_MIDI.BASE64_INVALIDO}: caractere inválido na posição ${i + j}.`);
            n = (n << 6) | v;
        }
        if (o < saida.length) saida[o++] = (n >> 16) & 255;
        if (o < saida.length) saida[o++] = (n >> 8) & 255;
        if (o < saida.length) saida[o++] = n & 255;
    }
    return saida;
}
