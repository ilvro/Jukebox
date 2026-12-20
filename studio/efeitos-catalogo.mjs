// @ts-check
// Catálogo de efeitos de pista do Studio (ST10a), auditado contra `mixing/effects/*` do player. Domínio puro.
// Cada efeito do player está aqui com parâmetros e faixas, dependências (elemento de áudio/eventos), latência,
// cauda, suporte offline e status. Só entra na prévia/render o que é `habilitado`; o resto fica `bloqueado`
// com motivo registrado, sem simular suporte. O documento guarda a cadeia em `pista.effects` (ver `validarEfeito`).

export const STATUS_EFEITO = Object.freeze({ HABILITADO: 'habilitado', BLOQUEADO: 'bloqueado' });

/** Teto da cauda registrada, em segundos (ST10b trunca e indica). */
export const TETO_CAUDA_SEGUNDOS = 30;

/**
 * @typedef {{ min: number, max: number, padrao: number, unidade: string }} FaixaParametro
 *
 * @typedef {Object} EntradaCatalogo
 * @property {string} tipo Mesma chave do registro do player (`effects-registry.js`).
 * @property {string} nome
 * @property {string} categoria
 * @property {'habilitado' | 'bloqueado'} status
 * @property {string | null} motivoBloqueio Preenchido quando `bloqueado`.
 * @property {Record<string, FaixaParametro>} parametros Todo parâmetro é persistido; nenhum é só de UI.
 * @property {boolean} dependeElemento Usa `HTMLAudioElement` (playbackRate, currentTime...).
 * @property {boolean} dependeEventos Reage a `timeupdate`/regiões selecionadas.
 * @property {boolean} suporteOffline Roda em `OfflineAudioContext` com o mesmo resultado da prévia.
 * @property {(p: Record<string, number>) => number} latenciaFrames Atraso do sinal na taxa do projeto (compensado por pista).
 * @property {(p: Record<string, number>, sampleRate: number) => number} caudaSegundos Duração audível (-60 dB) após o fim da entrada, sem teto; `resumoDaCadeia` aplica o teto.
 *
 * @typedef {{ id: string, tipo: string, bypass: boolean, parametros: Record<string, number> }} EfeitoDocumento
 * @typedef {{ id: string, tipo: string, parametros: Record<string, number> }} EfeitoDoPlano
 */

const FREQUENCIA = (/** @type {number} */ padrao) => ({ min: 20, max: 20000, padrao, unidade: 'Hz' });
// No Web Audio o `Q` de lowpass/highpass é em dB; o player usa 0,7 dB.
const Q_DB = { min: 0.1, max: 12, padrao: 0.7, unidade: 'dB' };
const SEM_LATENCIA = () => 0;
const SEM_CAUDA = () => 0;

/** Ressonância do filtro: constante de tempo Q/(π f), até -60 dB (~6,9 constantes), limitada a 1 s. */
const caudaDoFiltro = (/** @type {Record<string, number>} */ p) => Math.min(1, (6.9 * 10 ** (p.Q / 20)) / (Math.PI * p.frequency));
/** O n-ésimo retorno tem amplitude wet * feedback^(n-1); a cauda vai até o último acima de -60 dB (0,001). */
const caudaDoEco = (/** @type {Record<string, number>} */ p) => {
    if (p.wet <= 0.001) return 0;
    const f = Math.max(0.01, Math.min(0.95, p.feedback));
    return p.delayTime * (1 + Math.floor(Math.log(0.001 / p.wet) / Math.log(f)));
};

const MOTIVO_PLAYBACK = 'Altera a duração ou a posição da fonte (playbackRate/pitch/reversão); bloqueado até haver política de duração e pré-render específica (ST10b), sem reinterpretar offsets.';

/** @type {(tipo: string, nome: string, categoria: string, motivo: string, extra?: Partial<EntradaCatalogo>) => EntradaCatalogo} */
const bloqueado = (tipo, nome, categoria, motivo, extra = {}) => ({
    tipo, nome, categoria, status: STATUS_EFEITO.BLOQUEADO, motivoBloqueio: motivo, parametros: {},
    dependeElemento: false, dependeEventos: false, suporteOffline: false, latenciaFrames: SEM_LATENCIA, caudaSegundos: SEM_CAUDA, ...extra,
});

/** @type {Readonly<Record<string, EntradaCatalogo>>} */
export const CATALOGO_EFEITOS = Object.freeze({
    lowpass: {
        tipo: 'lowpass', nome: 'Low-pass', categoria: 'Filtros', status: STATUS_EFEITO.HABILITADO, motivoBloqueio: null,
        parametros: { frequency: FREQUENCIA(2400), Q: Q_DB },
        dependeElemento: false, dependeEventos: false, suporteOffline: true, latenciaFrames: SEM_LATENCIA, caudaSegundos: caudaDoFiltro,
    },
    highpass: {
        tipo: 'highpass', nome: 'High-pass', categoria: 'Filtros', status: STATUS_EFEITO.HABILITADO, motivoBloqueio: null,
        parametros: { frequency: FREQUENCIA(350), Q: Q_DB },
        dependeElemento: false, dependeEventos: false, suporteOffline: true, latenciaFrames: SEM_LATENCIA, caudaSegundos: caudaDoFiltro,
    },
    reverb: bloqueado('reverb', 'Reverb', 'Efeitos',
        'Equivalência com o player não provada: o impulso do player usa Math.random (outro som a cada render) e o ConvolverNode normaliza o ganho de um jeito que só o navegador define. O Studio já tem impulso determinístico (`gerarImpulsoReverb`), mas falta provar a convolução num navegador real.',
        {
            parametros: {
                preDelay: { min: 0, max: 0.25, padrao: 0.024, unidade: 's' }, duration: { min: 0.1, max: 10, padrao: 2.8, unidade: 's' },
                decay: { min: 0.5, max: 8, padrao: 2.4, unidade: '' }, wet: { min: 0, max: 1, padrao: 0.42, unidade: '' },
                lowpass: FREQUENCIA(7200), highpass: FREQUENCIA(110),
            },
            dependeEventos: true,
            caudaSegundos: (p) => p.preDelay + p.duration,
        }),
    // Feedback acima de 0,95 é instável/inaudivelmente longo: fica fora da faixa e o documento é inválido.
    echo: {
        tipo: 'echo', nome: 'Eco', categoria: 'Efeitos', status: STATUS_EFEITO.HABILITADO, motivoBloqueio: null,
        parametros: {
            delayTime: { min: 0.01, max: 2, padrao: 0.34, unidade: 's' }, feedback: { min: 0, max: 0.95, padrao: 0.42, unidade: '' },
            wet: { min: 0, max: 1, padrao: 0.36, unidade: '' }, dry: { min: 0, max: 1, padrao: 0.92, unidade: '' },
            lowpass: FREQUENCIA(5200), stereoWidth: { min: 0, max: 1, padrao: 0.55, unidade: '' },
        },
        dependeElemento: false, dependeEventos: false, suporteOffline: true, latenciaFrames: SEM_LATENCIA, caudaSegundos: caudaDoEco,
    },
    tremolo: bloqueado('tremolo', 'Tremolo', 'Efeitos',
        'O LFO é um OscillatorNode que nasce no instante da criação: a fase muda com busca e render. Falta política de fase determinística.',
        { dependeEventos: true }),
    loop: bloqueado('loop', 'Loop', 'Reprodução', 'Controla o elemento de áudio e regiões do player; no Studio o loop é do transporte.', { dependeElemento: true, dependeEventos: true }),
    smoothLoop: bloqueado('smoothLoop', 'Loop suave', 'Reprodução', 'Controla o elemento de áudio e regiões do player; no Studio o loop é do transporte.', { dependeElemento: true, dependeEventos: true }),
    reverse: bloqueado('reverse', 'Reverso', 'Reprodução', MOTIVO_PLAYBACK, { dependeElemento: true, dependeEventos: true }),
    speed: bloqueado('speed', 'Velocidade', 'Velocidade e pitch', MOTIVO_PLAYBACK, { dependeElemento: true, dependeEventos: true }),
    pitchShift: bloqueado('pitchShift', 'Pitch', 'Velocidade e pitch', MOTIVO_PLAYBACK, { dependeElemento: true, dependeEventos: true }),
    nightcore: bloqueado('nightcore', 'Nightcore', 'Presets', MOTIVO_PLAYBACK, { dependeElemento: true, dependeEventos: true }),
    hell: bloqueado('hell', 'Hell', 'Presets', MOTIVO_PLAYBACK, { dependeElemento: true, dependeEventos: true }),
});

/** @param {string} tipo @returns {boolean} */
export const efeitoHabilitado = (tipo) => Object.hasOwn(CATALOGO_EFEITOS, tipo) && CATALOGO_EFEITOS[tipo].status === STATUS_EFEITO.HABILITADO;

/**
 * Parâmetros completos: padrão onde faltar e valor limitado à faixa (como `setFrequency`/`setQ` do player).
 * @param {string} tipo
 * @param {Record<string, number>} [parametros]
 * @returns {Record<string, number>}
 */
export function resolverParametros(tipo, parametros = {}) {
    /** @type {Record<string, number>} */
    const saida = {};
    for (const [nome, f] of Object.entries(CATALOGO_EFEITOS[tipo]?.parametros ?? {})) {
        const v = parametros[nome];
        saida[nome] = typeof v === 'number' && Number.isFinite(v) ? Math.min(f.max, Math.max(f.min, v)) : f.padrao;
    }
    return saida;
}

/**
 * Problemas estruturais de um efeito do documento: `{ campo, mensagem }`.
 * @param {unknown} efeito
 * @returns {{ campo: string, mensagem: string }[]}
 */
export function problemasDoEfeito(efeito) {
    if (typeof efeito !== 'object' || efeito === null || Array.isArray(efeito)) return [{ campo: '', mensagem: 'Efeito deve ser um objeto.' }];
    const e = /** @type {Record<string, any>} */ (efeito);
    /** @type {{ campo: string, mensagem: string }[]} */
    const problemas = [];
    if (typeof e.id !== 'string' || e.id === '') problemas.push({ campo: 'id', mensagem: 'id do efeito deve ser uma string não vazia.' });
    if (typeof e.bypass !== 'boolean') problemas.push({ campo: 'bypass', mensagem: 'bypass do efeito deve ser booleano.' });
    if (typeof e.tipo !== 'string' || !Object.hasOwn(CATALOGO_EFEITOS, e.tipo)) {
        problemas.push({ campo: 'tipo', mensagem: `tipo de efeito desconhecido: ${String(e.tipo)}.` });
        return problemas;
    }
    if (typeof e.parametros !== 'object' || e.parametros === null || Array.isArray(e.parametros)) {
        problemas.push({ campo: 'parametros', mensagem: 'parametros do efeito deve ser um objeto.' });
        return problemas;
    }
    const faixas = CATALOGO_EFEITOS[e.tipo].parametros;
    for (const [nome, v] of Object.entries(e.parametros)) {
        const f = faixas[nome];
        if (!f) problemas.push({ campo: `parametros.${nome}`, mensagem: `parâmetro desconhecido para ${e.tipo}: ${nome}.` });
        else if (typeof v !== 'number' || !Number.isFinite(v) || v < f.min || v > f.max) problemas.push({ campo: `parametros.${nome}`, mensagem: `${nome} deve estar em [${f.min}, ${f.max}] ${f.unidade}.`.trim() });
    }
    return problemas;
}

/**
 * Latência e cauda acumuladas da cadeia (só efeitos ativos e habilitados). A cauda soma as dos efeitos
 * (conservador) e é limitada a `TETO_CAUDA_SEGUNDOS`; `caudaTruncada` indica o corte.
 * @param {EfeitoDoPlano[]} efeitos
 * @param {number} sampleRate
 * @returns {{ latenciaFrames: number, caudaSegundos: number, caudaBrutaSegundos: number, caudaTruncada: boolean }}
 */
export function resumoDaCadeia(efeitos, sampleRate) {
    let latenciaFrames = 0;
    let cauda = 0;
    for (const e of efeitos) {
        const c = CATALOGO_EFEITOS[e.tipo];
        latenciaFrames += c.latenciaFrames(e.parametros);
        cauda += c.caudaSegundos(e.parametros, sampleRate);
    }
    return { latenciaFrames, caudaSegundos: Math.min(TETO_CAUDA_SEGUNDOS, cauda), caudaBrutaSegundos: cauda, caudaTruncada: cauda > TETO_CAUDA_SEGUNDOS };
}
