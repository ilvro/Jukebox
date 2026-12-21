// @ts-check
// Plano determinístico de vozes (IN13a): compila `notes` + `controls` de uma partitura e um descritor
// `sampler-wav-v1` em vozes agendadas por quadro. Puro: sem áudio, I/O nem relógio. A escuta e o render
// offline (IN13b) executam EXATAMENTE este plano; nada é decidido de novo na execução.
//
// Convenções (todas por quadro inteiro, na taxa da partitura):
// - `startFrame` é o note-on na partitura; o som começa em `soundStartFrame = startFrame + latencyFrames`
//   (todos os quadros do plano já incluem a latência; `noteOffFrame` é o note-off efetivo na partitura).
// - Ordem das vozes: (startFrame, pitch, id), com `id` por unidades de código UTF-16 (sem locale).
// - Zona escolhida entre as que cobrem altura e velocidade da nota; desempate documentado em `escolherZona`.
// - Razão de reprodução: 2^((pitch - rootPitch + bend) / 12). Bend é do canal (estado por canal), em degraus
//   constantes (sem interpolação); o bend vigente no note-on vale desde o início da voz.
// - Pedal (CC64, valor >= 64 = pressionado) é por canal; só vale se o descritor declara `pedal`. A nota solta
//   com o pedal pressionado soa até o primeiro pedal solto depois do note-off. Eventos no mesmo quadro: o
//   estado em um quadro inclui os controles daquele quadro; empate de controles no mesmo quadro por id.
//   Pedal pressionado e nunca solto segura até o fim da última nota da partitura (com aviso).
// - Notas repetidas na mesma altura não cortam a voz anterior (não há roubo nem choke).
// - Sem `loop` a voz termina quando a amostra acaba (já considerando o bend); com `loop` o loop vale também no release.
// - Fim audível da voz = note-off efetivo + release (ou fim da amostra, o que vier antes).
// - Comprimento do render = maior fim audível; cauda = comprimento - maior liberação efetiva.
// - Excesso (polifonia, extensão, vozes, duração, cauda) é erro explícito; nunca descarte nem roubo de voz.

import { validarDadosInstrumentos, CODIGOS_INSTRUMENTOS } from './documento.mjs';
import { serializarCanonico, sha256Hex } from './derivados.mjs';
import { validarDescritorInstrumento, hashDescritorInstrumento } from './instrumentos.mjs';

export const VERSAO_PLANO_SINTESE = 1;
/** Pedal pressionado a partir deste valor de CC64 (convenção MIDI). */
export const LIMIAR_PEDAL = 64;
export const CONTROLADOR_PEDAL = 64;
/** Tetos de contrato do plano (não são medições de desempenho); sobrescrevíveis em `opcoes`. */
export const LIMITE_VOZES_PADRAO = 50_000;
export const LIMITE_DURACAO_SEGUNDOS_PADRAO = 3600;
export const POLITICAS_EXCESSO = Object.freeze(['recusar']);
export const POLITICAS_CONTROLE_NAO_SUPORTADO = Object.freeze(['recusar', 'ignorar']);

export const CODIGOS_SINTESE = Object.freeze({
    DESCRITOR_INVALIDO: 'DESCRITOR_INVALIDO',
    PARTITURA_INVALIDA: 'PARTITURA_INVALIDA',
    OPCAO_INVALIDA: 'OPCAO_INVALIDA',
    POLITICA_EXCESSO_NAO_SUPORTADA: 'POLITICA_EXCESSO_NAO_SUPORTADA',
    NOTA_FORA_DA_EXTENSAO: 'NOTA_FORA_DA_EXTENSAO',
    ZONA_INEXISTENTE: 'ZONA_INEXISTENTE',
    BEND_NAO_SUPORTADO: 'BEND_NAO_SUPORTADO',
    PEDAL_NAO_SUPORTADO: 'PEDAL_NAO_SUPORTADO',
    POLIFONIA_EXCEDIDA: 'POLIFONIA_EXCEDIDA',
    LIMITE_VOZES_EXCEDIDO: 'LIMITE_VOZES_EXCEDIDO',
    LIMITE_DURACAO_EXCEDIDO: 'LIMITE_DURACAO_EXCEDIDO',
    CAUDA_EXCEDIDA: 'CAUDA_EXCEDIDA',
    // avisos
    CONTROLE_IGNORADO: 'CONTROLE_IGNORADO',
    BEND_IGNORADO: 'BEND_IGNORADO',
    PEDAL_IGNORADO: 'PEDAL_IGNORADO',
    PEDAL_SEM_SOLTAR: 'PEDAL_SEM_SOLTAR',
});

/**
 * @typedef {import('./documento.mjs').Partitura} Partitura
 * @typedef {import('./documento.mjs').Nota} Nota
 * @typedef {import('./documento.mjs').ControleTemporal} ControleTemporal
 * @typedef {import('./instrumentos.mjs').DescritorInstrumento} DescritorInstrumento
 * @typedef {import('./instrumentos.mjs').ZonaAmostra} ZonaAmostra
 */

/**
 * Erro ou aviso estruturado; campos extras (quadro, contagem, ids) são reproduzíveis.
 * @typedef {Object} ProblemaSintese
 * @property {string} codigo
 * @property {string} caminho
 * @property {string} mensagem
 * @property {Record<string, unknown>} [detalhes]
 */

/**
 * @typedef {Object} OpcoesSintese
 * @property {'recusar'} [politicaExcesso] Único valor suportado; simplificação explícita não existe nesta fase.
 * @property {'recusar' | 'ignorar'} [politicaControleNaoSuportado] Bend sem faixa declarada / pedal sem suporte:
 *   `recusar` (padrão) gera erro; `ignorar` descarta os controles com aviso explícito.
 * @property {number} [maxVozes]
 * @property {number} [maxDuracaoFrames]
 */

/**
 * @typedef {Object} SegmentoRazao
 * @property {number} frame Quadro de saída (já com latência) em que a razão passa a valer.
 * @property {number} playbackRate
 */

/**
 * @typedef {Object} Voz
 * @property {string} noteId
 * @property {number} channel
 * @property {number} pitch
 * @property {number} velocity
 * @property {string} zoneId
 * @property {string} sampleHash
 * @property {number} startFrame Note-on na partitura.
 * @property {number} soundStartFrame startFrame + latência.
 * @property {number} noteOffFrame Note-off efetivo na partitura (pedal considerado).
 * @property {boolean} heldByPedal
 * @property {number} releaseFrame Início do release (saída): noteOffFrame + latência, limitado ao fim da voz.
 * @property {number} endFrame Fim audível (exclusivo, saída).
 * @property {number} tailFrames endFrame - releaseFrame.
 * @property {boolean} endedBySample A amostra (sem loop) acabou antes do fim do release.
 * @property {number} gain Ganho da zona × velocity/127 (curva linear).
 * @property {SegmentoRazao[]} rateSegments Pelo menos um; o primeiro vale em `soundStartFrame`.
 */

/**
 * @typedef {Object} PlanoSintese
 * @property {number} version
 * @property {string} format
 * @property {string} scoreId
 * @property {number} scoreRevision
 * @property {number} sampleRate
 * @property {string} descriptorHash `instrument.bankHash` da receita.
 * @property {number} latencyFrames
 * @property {{ attackFrames: number, decayFrames: number, sustainLevel: number, releaseFrames: number }} envelope
 * @property {Voz[]} voices
 * @property {number} lastReleaseFrame Maior `releaseFrame` (0 sem vozes).
 * @property {number} tailFrames lengthFrames - lastReleaseFrame (vai em `Receita.tailFrames`).
 * @property {number} lengthFrames Comprimento do render: maior `endFrame`.
 * @property {number} peakPolyphony
 * @property {string} planHash SHA-256 do plano (sem este campo): identidade de agendamento.
 */

/**
 * @typedef {{ ok: true, plano: PlanoSintese, avisos: ProblemaSintese[] }
 *   | { ok: false, erros: ProblemaSintese[], avisos: ProblemaSintese[] }} ResultadoPlano
 */

/** @param {string} a @param {string} b */
function compararTexto(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** @param {number} n */
function estabilizar(n) {
    return Number(n.toPrecision(12));
}

/**
 * Zona para (altura, velocidade). Entre as que cobrem ambos, vence: (1) menor largura da faixa de altura;
 * (2) menor largura da faixa de velocidade; (3) menor |pitch - rootPitch|; (4) menor id (ordem de código).
 * @param {DescritorInstrumento} descritor
 * @param {number} pitch
 * @param {number} velocity
 * @returns {ZonaAmostra | null}
 */
export function escolherZona(descritor, pitch, velocity) {
    /** @type {ZonaAmostra | null} */
    let melhor = null;
    /** @param {ZonaAmostra} z */
    const chave = (z) => [z.pitchRange[1] - z.pitchRange[0], z.velocityRange[1] - z.velocityRange[0], Math.abs(pitch - z.rootPitch)];
    for (const z of descritor.zones) {
        if (pitch < z.pitchRange[0] || pitch > z.pitchRange[1]) continue;
        if (velocity < z.velocityRange[0] || velocity > z.velocityRange[1]) continue;
        if (!melhor) { melhor = z; continue; }
        const a = chave(z), b = chave(melhor);
        let cmp = 0;
        for (let i = 0; i < 3 && cmp === 0; i++) cmp = a[i] - b[i];
        if (cmp === 0) cmp = compararTexto(z.id, melhor.id);
        if (cmp < 0) melhor = z;
    }
    return melhor;
}

/**
 * Razão de reprodução de uma nota; `bendSemitons` é o desvio de bend vigente.
 * @param {number} pitch @param {number} rootPitch @param {number} [bendSemitons]
 */
export function razaoDeReproducao(pitch, rootPitch, bendSemitons = 0) {
    return estabilizar(Math.pow(2, (pitch - rootPitch + bendSemitons) / 12));
}

/**
 * Valor de pitch bend (-8192..8191) em semitons: o extremo vale a faixa declarada.
 * @param {number} valor @param {number} faixaSemitons
 */
export function bendEmSemitons(valor, faixaSemitons) {
    return (valor < 0 ? valor / 8192 : valor / 8191) * faixaSemitons;
}

/**
 * Linha do tempo de estados por quadro (ordenada por frame, depois id): último valor com frame <= quadro.
 * @typedef {{ frame: number, id: string, valor: number }} Evento
 */

/** @param {Evento[]} eventos @param {number} frame @returns {number} índice do último evento com frame <= `frame`, ou -1 */
function ultimoAte(eventos, frame) {
    let lo = 0, hi = eventos.length - 1, r = -1;
    while (lo <= hi) {
        const m = (lo + hi) >> 1;
        if (eventos[m].frame <= frame) { r = m; lo = m + 1; } else hi = m - 1;
    }
    return r;
}

/** @param {Evento[]} eventos */
function ordenarEventos(eventos) {
    return eventos.sort((a, b) => a.frame - b.frame || compararTexto(a.id, b.id));
}

/**
 * Compila a partitura em um plano de vozes. Nunca lança por dados do usuário: devolve `ok: false` com erros
 * ordenados deterministicamente.
 * @param {Partitura} partitura
 * @param {DescritorInstrumento} descritor
 * @param {OpcoesSintese} [opcoes]
 * @returns {ResultadoPlano}
 */
export function compilarPlanoSintese(partitura, descritor, opcoes = {}) {
    /** @type {ProblemaSintese[]} */
    const erros = [];
    /** @type {ProblemaSintese[]} */
    const avisos = [];
    const falhar = () => ({ ok: /** @type {const} */ (false), erros, avisos });

    // Opções.
    const politicaExcesso = opcoes.politicaExcesso ?? 'recusar';
    if (politicaExcesso !== 'recusar') {
        erros.push({ codigo: CODIGOS_SINTESE.POLITICA_EXCESSO_NAO_SUPORTADA, caminho: 'opcoes.politicaExcesso', mensagem: `politicaExcesso "${String(politicaExcesso)}" não existe: só "recusar" é suportado (não há roubo de voz nem simplificação automática).` });
    }
    const politicaControle = opcoes.politicaControleNaoSuportado ?? 'recusar';
    if (!POLITICAS_CONTROLE_NAO_SUPORTADO.includes(politicaControle)) {
        erros.push({ codigo: CODIGOS_SINTESE.OPCAO_INVALIDA, caminho: 'opcoes.politicaControleNaoSuportado', mensagem: `politicaControleNaoSuportado deve ser ${POLITICAS_CONTROLE_NAO_SUPORTADO.join(' ou ')}.` });
    }
    const limiteInvalido = (/** @type {unknown} */ v) => v !== undefined && !(typeof v === 'number' && Number.isSafeInteger(v) && v > 0);
    if (limiteInvalido(opcoes.maxVozes) || limiteInvalido(opcoes.maxDuracaoFrames)) {
        erros.push({ codigo: CODIGOS_SINTESE.OPCAO_INVALIDA, caminho: 'opcoes', mensagem: 'maxVozes e maxDuracaoFrames devem ser inteiros seguros positivos.' });
    }
    if (erros.length) return falhar();

    // Entradas.
    const problemasDescritor = validarDescritorInstrumento(descritor);
    if (problemasDescritor.length) {
        return { ok: false, avisos, erros: problemasDescritor.map((p) => ({ codigo: CODIGOS_SINTESE.DESCRITOR_INVALIDO, caminho: p.caminho, mensagem: p.mensagem, detalhes: { codigoOriginal: p.codigo } })) };
    }
    // A partitura é validada isolada: as referências a tomada/partitura de origem pertencem ao documento
    // (revisões manuais e partituras inferidas as têm) e não mudam o plano; a estrutura delas continua conferida.
    const referenciasDoDocumento = new Set(/** @type {string[]} */ ([CODIGOS_INSTRUMENTOS.REFERENCIA_TOMADA_INEXISTENTE, CODIGOS_INSTRUMENTOS.REFERENCIA_PARTITURA_INEXISTENTE]));
    const problemasPartitura = validarDadosInstrumentos({ groups: [], takes: [], scores: [partitura], recipes: [] }, {}, 'dados')
        .filter((p) => !referenciasDoDocumento.has(p.codigo));
    if (problemasPartitura.length) {
        return { ok: false, avisos, erros: problemasPartitura.map((p) => ({ codigo: CODIGOS_SINTESE.PARTITURA_INVALIDA, caminho: p.caminho, mensagem: p.mensagem, detalhes: { codigoOriginal: p.codigo } })) };
    }

    const taxa = partitura.sampleRate;
    const cap = descritor.capabilities;
    const env = descritor.envelope;
    const maxVozes = opcoes.maxVozes ?? LIMITE_VOZES_PADRAO;
    const maxDuracao = opcoes.maxDuracaoFrames ?? LIMITE_DURACAO_SEGUNDOS_PADRAO * taxa;
    const quadros = (/** @type {number} */ s) => Math.round(s * taxa);
    const latencyFrames = quadros(cap.latencySeconds);
    const envelope = {
        attackFrames: quadros(env.attackSeconds),
        decayFrames: quadros(env.decaySeconds),
        sustainLevel: env.sustainLevel,
        releaseFrames: quadros(env.releaseSeconds),
    };

    if (partitura.notes.length > maxVozes) {
        erros.push({ codigo: CODIGOS_SINTESE.LIMITE_VOZES_EXCEDIDO, caminho: 'notes', mensagem: `A partitura tem ${partitura.notes.length} notas; o limite de vozes é ${maxVozes}. Simplifique a partitura explicitamente.`, detalhes: { contagem: partitura.notes.length, limite: maxVozes } });
        return falhar();
    }

    // Controles por canal.
    const faixaBend = cap.pitchBendRangeSemitones;
    /** @type {Map<number, Evento[]>} */ const bendPorCanal = new Map();
    /** @type {Map<number, Evento[]>} */ const pedalPorCanal = new Map();
    /** @type {Map<string, number>} */ const ignorados = new Map();
    /** @type {ControleTemporal[]} */ const bendNaoSuportado = [];
    /** @type {ControleTemporal[]} */ const pedalNaoSuportado = [];
    const empilhar = (/** @type {Map<number, Evento[]>} */ mapa, /** @type {ControleTemporal} */ k) => {
        const lista = mapa.get(k.channel) ?? [];
        lista.push({ frame: k.frame, id: k.id, valor: k.value });
        mapa.set(k.channel, lista);
    };
    for (const k of partitura.controls) {
        if (k.type === 'pitch-bend') {
            if (faixaBend === undefined) { if (k.value !== 0) bendNaoSuportado.push(k); } else empilhar(bendPorCanal, k);
        } else if (k.type === 'controle' && k.controller === CONTROLADOR_PEDAL) {
            if (!cap.pedal) { if (k.value >= LIMIAR_PEDAL) pedalNaoSuportado.push(k); } else empilhar(pedalPorCanal, k);
        } else {
            const rotulo = k.type === 'controle' ? `controle ${k.controller}` : k.type;
            ignorados.set(rotulo, (ignorados.get(rotulo) ?? 0) + 1);
        }
    }
    for (const lista of bendPorCanal.values()) ordenarEventos(lista);
    for (const lista of pedalPorCanal.values()) ordenarEventos(lista);
    const naoSuportado = (/** @type {ControleTemporal[]} */ lista, /** @type {string} */ codigo, /** @type {string} */ aviso, /** @type {string} */ o_que) => {
        if (!lista.length) return;
        const primeiro = [...lista].sort((a, b) => a.frame - b.frame || compararTexto(a.id, b.id))[0];
        const base = { caminho: 'controls', detalhes: { contagem: lista.length, primeiroControleId: primeiro.id, primeiroFrame: primeiro.frame } };
        if (politicaControle === 'recusar') erros.push({ codigo, ...base, mensagem: `${o_que} (${lista.length} controles, o primeiro em ${primeiro.id}, quadro ${primeiro.frame}). Use politicaControleNaoSuportado: "ignorar" para descartá-los com aviso.` });
        else avisos.push({ codigo: aviso, ...base, mensagem: `${o_que}: ${lista.length} controles ignorados por escolha explícita.` });
    };
    naoSuportado(bendNaoSuportado, CODIGOS_SINTESE.BEND_NAO_SUPORTADO, CODIGOS_SINTESE.BEND_IGNORADO, 'O instrumento não declara faixa de pitch bend');
    naoSuportado(pedalNaoSuportado, CODIGOS_SINTESE.PEDAL_NAO_SUPORTADO, CODIGOS_SINTESE.PEDAL_IGNORADO, 'O instrumento não suporta pedal (CC64)');
    for (const rotulo of [...ignorados.keys()].sort()) {
        avisos.push({ codigo: CODIGOS_SINTESE.CONTROLE_IGNORADO, caminho: 'controls', mensagem: `Controles do tipo "${rotulo}" não afetam este instrumento (${ignorados.get(rotulo)} ignorados).`, detalhes: { tipo: rotulo, contagem: ignorados.get(rotulo) } });
    }

    // Notas em ordem estável; erros por nota.
    const indices = partitura.notes.map((n, i) => ({ n, i }));
    indices.sort((a, b) => a.n.startFrame - b.n.startFrame || a.n.pitch - b.n.pitch || compararTexto(a.n.id, b.n.id));
    let fimPartitura = 0;
    for (const n of partitura.notes) fimPartitura = Math.max(fimPartitura, n.startFrame + n.durationFrames);
    /** @type {Array<{ n: Nota, zona: ZonaAmostra }>} */
    const aceitas = [];
    for (const { n, i } of indices) {
        if (n.pitch < cap.minPitch || n.pitch > cap.maxPitch) {
            erros.push({ codigo: CODIGOS_SINTESE.NOTA_FORA_DA_EXTENSAO, caminho: `notes[${i}]`, mensagem: `A nota "${n.id}" (altura ${n.pitch}) está fora da extensão ${cap.minPitch}-${cap.maxPitch} do instrumento.`, detalhes: { noteId: n.id, pitch: n.pitch, minPitch: cap.minPitch, maxPitch: cap.maxPitch } });
            continue;
        }
        const zona = escolherZona(descritor, n.pitch, n.velocity);
        if (!zona) {
            erros.push({ codigo: CODIGOS_SINTESE.ZONA_INEXISTENTE, caminho: `notes[${i}]`, mensagem: `Nenhuma zona cobre a nota "${n.id}" (altura ${n.pitch}, velocidade ${n.velocity}).`, detalhes: { noteId: n.id, pitch: n.pitch, velocity: n.velocity } });
            continue;
        }
        aceitas.push({ n, zona });
    }
    if (erros.length) return falhar();

    // Vozes.
    /** @type {Map<number, number[]>} */ const pedalSoltoPorCanal = new Map();
    for (const [canal, lista] of pedalPorCanal) pedalSoltoPorCanal.set(canal, lista.filter((e) => e.valor < LIMIAR_PEDAL).map((e) => e.frame));
    /** @type {Set<number>} */ const canaisPedalSemSoltar = new Set();

    /** @type {Voz[]} */
    const voices = [];
    for (const { n, zona } of aceitas) {
        const fimNota = n.startFrame + n.durationFrames;
        let noteOffFrame = fimNota;
        let heldByPedal = false;
        const pedal = pedalPorCanal.get(n.channel);
        if (pedal) {
            const k = ultimoAte(pedal, fimNota);
            if (k >= 0 && pedal[k].valor >= LIMIAR_PEDAL) {
                const soltos = pedalSoltoPorCanal.get(n.channel) ?? [];
                const prox = soltos.find((f) => f > fimNota); // lista curta por canal; ordenada
                if (prox === undefined) { noteOffFrame = Math.max(fimNota, fimPartitura); canaisPedalSemSoltar.add(n.channel); } else noteOffFrame = prox;
                heldByPedal = noteOffFrame > fimNota;
            }
        }
        const soundStartFrame = n.startFrame + latencyFrames;
        const releaseBruto = noteOffFrame + latencyFrames;
        const fimMaximo = releaseBruto + envelope.releaseFrames;

        // Mudanças de razão: bend vigente no note-on e degraus seguintes até o fim máximo da voz.
        const bend = bendPorCanal.get(n.channel) ?? [];
        const semitonsEm = (/** @type {number} */ v) => (faixaBend === undefined ? 0 : bendEmSemitons(v, faixaBend));
        const k0 = ultimoAte(bend, n.startFrame);
        /** @type {SegmentoRazao[]} */
        const mudancas = [{ frame: soundStartFrame, playbackRate: razaoDeReproducao(n.pitch, zona.rootPitch, k0 >= 0 ? semitonsEm(bend[k0].valor) : 0) }];
        for (let j = k0 + 1; j < bend.length; j++) {
            const f = bend[j].frame + latencyFrames;
            if (f >= fimMaximo) break;
            const r = razaoDeReproducao(n.pitch, zona.rootPitch, semitonsEm(bend[j].valor));
            const ultimo = mudancas[mudancas.length - 1];
            if (f === ultimo.frame) ultimo.playbackRate = r; // mesmo quadro: vale o último (id)
            else if (r !== ultimo.playbackRate) mudancas.push({ frame: f, playbackRate: r });
        }

        // Fim audível: sem loop, a amostra pode acabar antes do release terminar.
        let endFrame = fimMaximo;
        let endedBySample = false;
        if (!zona.loop) {
            const passo = zona.sampleRate / taxa;
            let pos = 0;
            for (let s = 0; s < mudancas.length; s++) {
                const ini = mudancas[s].frame;
                const fim = Math.min(s + 1 < mudancas.length ? mudancas[s + 1].frame : Infinity, fimMaximo);
                const v = mudancas[s].playbackRate * passo; // quadros da amostra por quadro de saída
                const consumo = (fim - ini) * v;
                if (pos + consumo >= zona.sampleFrames) {
                    const fimAmostra = ini + Math.ceil((zona.sampleFrames - pos) / v);
                    if (fimAmostra < fimMaximo) { endFrame = fimAmostra; endedBySample = true; }
                    break;
                }
                pos += consumo;
            }
        }
        const releaseFrame = Math.min(releaseBruto, endFrame);
        voices.push({
            noteId: n.id,
            channel: n.channel,
            pitch: n.pitch,
            velocity: n.velocity,
            zoneId: zona.id,
            sampleHash: zona.sampleHash,
            startFrame: n.startFrame,
            soundStartFrame,
            noteOffFrame,
            heldByPedal,
            releaseFrame,
            endFrame,
            tailFrames: endFrame - releaseFrame,
            endedBySample,
            gain: estabilizar(zona.gain * (n.velocity / 127)),
            rateSegments: mudancas.filter((m) => m.frame < endFrame),
        });
    }
    for (const canal of [...canaisPedalSemSoltar].sort((a, b) => a - b)) {
        avisos.push({ codigo: CODIGOS_SINTESE.PEDAL_SEM_SOLTAR, caminho: 'controls', mensagem: `O pedal do canal ${canal} termina pressionado; as notas seguram até o fim da última nota da partitura (quadro ${fimPartitura}).`, detalhes: { canal, fimPartitura } });
    }

    // Comprimento e cauda.
    let lengthFrames = 0;
    let lastReleaseFrame = 0;
    for (const v of voices) {
        if (v.endFrame > lengthFrames) lengthFrames = v.endFrame;
        if (v.releaseFrame > lastReleaseFrame) lastReleaseFrame = v.releaseFrame;
    }
    const tailFrames = lengthFrames - lastReleaseFrame;
    if (lengthFrames > maxDuracao) {
        erros.push({ codigo: CODIGOS_SINTESE.LIMITE_DURACAO_EXCEDIDO, caminho: 'lengthFrames', mensagem: `O render teria ${lengthFrames} quadros; o limite é ${maxDuracao}.`, detalhes: { lengthFrames, limite: maxDuracao } });
    }
    const maxCauda = quadros(cap.maxTailSeconds);
    if (tailFrames > maxCauda) {
        erros.push({ codigo: CODIGOS_SINTESE.CAUDA_EXCEDIDA, caminho: 'tailFrames', mensagem: `A cauda (${tailFrames} quadros) excede o máximo do instrumento (${maxCauda}).`, detalhes: { tailFrames, limite: maxCauda } });
    }

    // Polifonia por varredura: no mesmo quadro os fins vêm antes dos inícios (voz é [soundStart, end)).
    /** @type {Array<{ frame: number, delta: number }>} */
    const marcas = [];
    for (const v of voices) {
        if (v.endFrame <= v.soundStartFrame) continue;
        marcas.push({ frame: v.soundStartFrame, delta: 1 }, { frame: v.endFrame, delta: -1 });
    }
    marcas.sort((a, b) => a.frame - b.frame || a.delta - b.delta);
    let ativas = 0;
    let peakPolyphony = 0;
    for (const m of marcas) {
        ativas += m.delta;
        if (ativas > peakPolyphony) peakPolyphony = ativas;
        if (ativas > cap.maxPolyphony && !erros.some((e) => e.codigo === CODIGOS_SINTESE.POLIFONIA_EXCEDIDA)) {
            // Contagem final do quadro (todos os inícios do mesmo quadro) para o relato ser independente da ordem interna.
            const contagem = voices.filter((v) => v.soundStartFrame <= m.frame && m.frame < v.endFrame).length;
            const ids = voices.filter((v) => v.soundStartFrame <= m.frame && m.frame < v.endFrame).map((v) => v.noteId);
            erros.push({ codigo: CODIGOS_SINTESE.POLIFONIA_EXCEDIDA, caminho: 'voices', mensagem: `Polifonia ${contagem} no quadro ${m.frame} excede o máximo de ${cap.maxPolyphony} vozes. Nenhuma voz é descartada: simplifique a partitura explicitamente.`, detalhes: { frame: m.frame, contagem, limite: cap.maxPolyphony, noteIds: ids } });
        }
    }
    if (erros.length) return falhar();

    /** @type {Omit<PlanoSintese, 'planHash'>} */
    const corpo = {
        version: VERSAO_PLANO_SINTESE,
        format: descritor.format,
        scoreId: partitura.id,
        scoreRevision: partitura.revision,
        sampleRate: taxa,
        descriptorHash: hashDescritorInstrumento(descritor),
        latencyFrames,
        envelope,
        voices,
        lastReleaseFrame,
        tailFrames,
        lengthFrames,
        peakPolyphony,
    };
    return { ok: true, avisos, plano: { ...corpo, planHash: sha256Hex(serializarCanonico(corpo)) } };
}

/**
 * Campos da `Receita` (documento) que o plano determina; `parameters` e `id` ficam com o chamador.
 * @param {PlanoSintese} plano
 * @returns {{ instrument: { bankHash: string }, sampleRate: number, latencyFrames: number, tailFrames: number }}
 */
export function camposDeReceita(plano) {
    return { instrument: { bankHash: plano.descriptorHash }, sampleRate: plano.sampleRate, latencyFrames: plano.latencyFrames, tailFrames: plano.tailFrames };
}
