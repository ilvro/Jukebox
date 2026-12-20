// Dublê de contexto Web Audio que CALCULA o grafo quadro a quadro (estéreo, Float64), com os nós usados pelos
// efeitos e pelo grafo do Studio: fonte, ganho (com automação), biquad, delay (aceita retorno cruzado), panner e destino.
// Serve a prévia e ao render nos testes; o resultado real do navegador continua precisando de conferência manual.
import { coeficientesBiquad, ganhosDePan } from '../studio/efeitos-referencia.mjs';

export class ContextoCalculador {
    /** @param {number} sampleRate @param {number} quadros @param {{ semPanner?: boolean }} [opcoes] */
    constructor(sampleRate, quadros, { semPanner = false } = {}) {
        this.sampleRate = sampleRate;
        this.quadros = quadros;
        this.nos = [];
        this.destination = this.no('destino');
        if (!semPanner) this.createStereoPanner = () => this.no('panner', { pan: this.param(0) });
    }
    no(tipo, extra = {}) {
        const todos = this.nos;
        const n = {
            tipo, entradas: [], connect(d) { d.entradas.push(this); },
            disconnect(d) { for (const x of d ? [d] : todos) x.entradas = x.entradas.filter((e) => e !== this); },
            ...extra,
        };
        this.nos.push(n);
        return n;
    }
    param(valor) {
        return {
            value: valor, eventos: [],
            setValueAtTime(v, t) { this.eventos.push({ rampa: false, v, t }); },
            linearRampToValueAtTime(v, t) { this.eventos.push({ rampa: true, v, t }); },
            em(t) {
                let atual = this.value;
                let tAtual = -Infinity;
                for (const e of this.eventos) {
                    if (e.t > t) return e.rampa ? atual + ((e.v - atual) * (t - tAtual)) / (e.t - tAtual) : atual;
                    atual = e.v; tAtual = e.t;
                }
                return atual;
            },
        };
    }
    createGain() { return this.no('ganho', { gain: this.param(1) }); }
    createBiquadFilter() { return this.no('biquad', { type: 'lowpass', frequency: { value: 350 }, Q: { value: 1 } }); }
    createDelay() { return this.no('delay', { delayTime: { value: 0 } }); }
    createBuffer(n, frames) {
        const dados = Array.from({ length: n }, () => new Float32Array(frames));
        return { numberOfChannels: n, length: frames, copyToChannel(arr, i) { dados[i].set(arr); }, getChannelData: (i) => dados[i] };
    }
    createBufferSource() { return this.no('fonte', { buffer: null, start(when, off, dur) { this.args = { when, off, dur }; }, stop() {} }); }

    /** @returns {Float64Array[]} canais L e R do destino */
    renderizar() {
        const N = this.quadros;
        const sr = this.sampleRate;
        const nos = this.nos;
        const zeros = () => [new Float64Array(N), new Float64Array(N)];
        // Ordem topológica ignorando as arestas que entram em delays (elas só leem o passado).
        const ordem = [];
        const visto = new Set();
        const visitar = (n) => {
            if (visto.has(n)) return;
            visto.add(n);
            if (n.tipo !== 'delay') n.entradas.forEach(visitar);
            ordem.push(n);
        };
        nos.forEach(visitar);
        for (const n of nos) {
            n.saida = zeros();
            if (n.tipo === 'delay') { n.dentro = zeros(); n.d = Math.round(n.delayTime.value * sr); }
            if (n.tipo === 'biquad') { n.coef = coeficientesBiquad(n.type, n.frequency.value, n.Q.value, sr); n.est = [[0, 0, 0, 0], [0, 0, 0, 0]]; }
            if (n.tipo === 'panner') n.k = ganhosDePan(n.pan.value, 2);
            if (n.tipo === 'fonte' && n.args) {
                const ini = Math.round(n.args.when * sr);
                const off = Math.round(n.args.off * sr);
                const dur = Math.round(n.args.dur * sr);
                for (let c = 0; c < 2; c += 1) {
                    const dados = n.buffer.getChannelData(Math.min(c, (n.buffer.numberOfChannels ?? 2) - 1));
                    for (let i = 0; i < dur && ini + i < N && ini + i >= 0; i += 1) n.saida[c][ini + i] = dados[off + i];
                }
            }
        }
        const soma = (n, i) => {
            const s = [0, 0];
            for (const e of n.entradas) { s[0] += e.saida[0][i]; s[1] += e.saida[1][i]; }
            return s;
        };
        for (let i = 0; i < N; i += 1) {
            for (const n of ordem) {
                if (n.tipo === 'fonte') continue;
                if (n.tipo === 'delay') {
                    for (let c = 0; c < 2; c += 1) n.saida[c][i] = i >= n.d ? n.dentro[c][i - n.d] : 0;
                    continue;
                }
                const s = soma(n, i);
                if (n.tipo === 'ganho') {
                    const g = n.gain.em(i / sr);
                    n.saida[0][i] = s[0] * g; n.saida[1][i] = s[1] * g;
                } else if (n.tipo === 'biquad') {
                    const b = n.coef;
                    for (let c = 0; c < 2; c += 1) {
                        const e = n.est[c];
                        const y = b.b0 * s[c] + b.b1 * e[0] + b.b2 * e[1] - b.a1 * e[2] - b.a2 * e[3];
                        e[1] = e[0]; e[0] = s[c]; e[3] = e[2]; e[2] = y;
                        n.saida[c][i] = y;
                    }
                } else if (n.tipo === 'panner') {
                    n.saida[0][i] = n.k.ll * s[0] + n.k.lr * s[1];
                    n.saida[1][i] = n.k.rl * s[0] + n.k.rr * s[1];
                } else {
                    n.saida[0][i] = s[0]; n.saida[1][i] = s[1];
                }
            }
            for (const n of nos) if (n.tipo === 'delay') { const s = soma(n, i); n.dentro[0][i] = s[0]; n.dentro[1][i] = s[1]; }
        }
        return this.destination.saida;
    }
    async startRendering() {
        const [L, R] = this.renderizar();
        const f32 = [Float32Array.from(L), Float32Array.from(R)];
        return { length: this.quadros, getChannelData: (i) => f32[i] };
    }
}
