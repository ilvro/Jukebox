// Contexto Web Audio falso para os testes do transporte adaptativo. `AudioParam` guarda os eventos e avalia o valor em
// qualquer instante (setValueAtTime, rampas lineares e cancelamento), como a especificação descreve.

export function criarParam(inicial = 1) {
    /** @type {Array<{ tipo: 'valor' | 'rampa', t: number, v: number }>} */
    let eventos = [];
    const inserir = (e) => {
        if (!Number.isFinite(e.t) || e.t < 0 || !Number.isFinite(e.v)) throw new RangeError(`evento inválido: ${JSON.stringify(e)}`);
        let i = eventos.length;
        while (i > 0 && eventos[i - 1].t > e.t) i -= 1;
        eventos.splice(i, 0, e);
    };
    return {
        value: inicial,
        setValueAtTime(v, t) { inserir({ tipo: 'valor', t, v }); },
        linearRampToValueAtTime(v, t) { inserir({ tipo: 'rampa', t, v }); },
        cancelScheduledValues(t) { eventos = eventos.filter((e) => e.t < t); },
        eventos: () => eventos.map((e) => ({ ...e })),
        valorEm(t) {
            let ant = { t: 0, v: this.value };
            for (const e of eventos) {
                if (e.t > t) return e.tipo === 'rampa' ? ant.v + ((e.v - ant.v) * (t - ant.t)) / (e.t - ant.t) : ant.v;
                ant = e;
            }
            return ant.v;
        },
    };
}

/** Ganho da camada `i` (ordem de `canais`) alimentado pela fonte. */
export function ganhoDaCamadaFalsa(fonte, i) {
    return monitorFalso(fonte, i).conexoes[0].gain;
}

/** Ganho de monitoração (solo) da camada `i`, atravessando a junção estéreo se houver. */
export function monitorFalso(fonte, i) {
    const alvos = [...new Set(fonte.conexoes[0].conexoes)];
    return alvos[i].tipo === 'juncao' ? alvos[i].conexoes[0] : alvos[i];
}

export function criarContextoFalso({ sampleRate = 48000, currentTime = 10 } = {}) {
    const ouvintes = new Set();
    const log = { fontes: [], ganhos: [], buffers: 0, fechado: 0 };
    const criarNo = (tipo, extra = {}) => ({
        tipo, conexoes: [], ligacoes: [],
        connect(a, saida = 0, entrada = 0) { this.conexoes.push(a); this.ligacoes.push({ destino: a, saida, entrada }); return a; },
        disconnect() { this.conexoes = []; this.ligacoes = []; },
        ...extra,
    });
    const contexto = {
        sampleRate, currentTime, state: 'running',
        destination: criarNo('destino'),
        createGain() { const n = criarNo('ganho', { gain: criarParam(1) }); log.ganhos.push(n); return n; },
        createBuffer(canais, frames, taxa) {
            log.buffers += 1;
            const dados = Array.from({ length: canais }, () => new Float32Array(frames));
            return { length: frames, sampleRate: taxa, numberOfChannels: canais, getChannelData: (i) => dados[i], copyToChannel: (c, i, inicio = 0) => dados[i].set(c, inicio) };
        },
        createChannelSplitter: (n) => criarNo('divisor', { numberOfOutputs: n }),
        createChannelMerger: (n) => criarNo('juncao', { numberOfInputs: n }),
        createBufferSource() {
            const n = criarNo('fonte', {
                buffer: null, loop: false, loopStart: 0, loopEnd: 0, onended: null, inicio: null, offset: null, fim: null,
                start(t, o = 0) { n.inicio = t; n.offset = o; },
                stop(t = contexto.currentTime) { if (n.inicio === null) throw new Error('não iniciou'); n.fim = t; },
            });
            log.fontes.push(n);
            return n;
        },
        close() { log.fechado += 1; },
        addEventListener: (tipo, fn) => { if (tipo === 'statechange') ouvintes.add(fn); },
        removeEventListener: (_tipo, fn) => { ouvintes.delete(fn); },
        /** Avança o relógio e dispara `onended` das fontes que terminaram. */
        avancar(segundos) {
            contexto.currentTime += segundos;
            for (const f of log.fontes) if (f.fim !== null && f.fim <= contexto.currentTime && f.onended) { const fn = f.onended; f.onended = null; fn(); }
        },
        mudarEstado(s) { contexto.state = s; for (const fn of [...ouvintes]) fn(); },
        ouvintes, log,
    };
    return contexto;
}
