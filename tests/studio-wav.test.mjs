import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarGrupo, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { compilarPlano } from '../studio/plano-audio.mjs';
import { avaliarMix, ganhosDePan } from '../studio/mix-referencia.mjs';
import { analisarPicos, calcularTamanhoWav, codificarWavPcm16, quantizarAmostra, CODIGOS_WAV } from '../studio/wav.mjs';
import { alvosDeStemsPorPista, criarRenderizador, CODIGOS_RENDER } from '../studio/renderizador.js';

const TAXA = 48000;
const opc = { gerarId: criarGeradorIdSequencial('w'), agora: () => '2026-12-13T00:00:00.000Z' };

// ---------- WAV ----------

test('quantização: arredondamento ao mais próximo, saturação e extremos', () => {
    assert.equal(quantizarAmostra(1), 32767);
    assert.equal(quantizarAmostra(-1), -32768);
    assert.equal(quantizarAmostra(0.5), 16384);
    assert.equal(quantizarAmostra(-0.5), -16384);
    assert.equal(quantizarAmostra(2), 32767);
    assert.equal(quantizarAmostra(-2), -32768);
    assert.equal(quantizarAmostra(Number.NaN), 0);
    assert.equal(quantizarAmostra(1 / 65536), 1); // 0,5 LSB: empate vai a +infinito
    assert.equal(quantizarAmostra(-1 / 65536), 0);
    assert.equal(quantizarAmostra(0.4 / 32768), 0);
    assert.equal(quantizarAmostra(0.6 / 32768), 1);
    assert.equal(quantizarAmostra(32767 / 32768), 32767);
});

test('cabeçalho WAV, canais, entrelaçamento e dados little-endian', () => {
    const L = [1, 0.5, 0];
    const R = [-1, -0.5, 2];
    const r = codificarWavPcm16({ canais: [L, R], sampleRate: TAXA });
    assert.equal(r.ok, true);
    const b = r.bytes;
    const v = new DataView(b.buffer);
    const txt = (o, n) => String.fromCharCode(...b.slice(o, o + n));
    assert.equal(b.length, 44 + 3 * 2 * 2);
    assert.equal(txt(0, 4), 'RIFF');
    assert.equal(v.getUint32(4, true), b.length - 8);
    assert.equal(txt(8, 8), 'WAVEfmt ');
    assert.equal(v.getUint32(16, true), 16);
    assert.equal(v.getUint16(20, true), 1);
    assert.equal(v.getUint16(22, true), 2);
    assert.equal(v.getUint32(24, true), TAXA);
    assert.equal(v.getUint32(28, true), TAXA * 4);
    assert.equal(v.getUint16(32, true), 4);
    assert.equal(v.getUint16(34, true), 16);
    assert.equal(txt(36, 4), 'data');
    assert.equal(v.getUint32(40, true), 12);
    const amostras = [0, 1, 2, 3, 4, 5].map((i) => v.getInt16(44 + i * 2, true));
    assert.deepEqual(amostras, [32767, -32768, 16384, -16384, 0, 32767]);
    assert.equal(b[44], 0xff); // 32767 = 0x7FFF little-endian
    assert.equal(b[45], 0x7f);
    assert.equal(codificarWavPcm16({ canais: [[0], [0, 0]], sampleRate: TAXA }).ok, false);
});

test('limite RIFF de 32 bits é validado sem alocar', () => {
    assert.equal(calcularTamanhoWav(1073741814, 2).ok, true);
    const r = calcularTamanhoWav(1073741815, 2);
    assert.equal(r.ok, false);
    assert.equal(r.codigo, CODIGOS_WAV.RIFF_EXCEDIDO);
    assert.equal(calcularTamanhoWav(2 ** 40, 2).ok, false);
    assert.equal(calcularTamanhoWav(0, 2).ok, false);
});

test('pré-análise: pico de amostra e contagem de clipping', () => {
    const a = analisarPicos([[0, 0.5, -0.25], [0, 0.1, 0]]);
    assert.equal(a.picoAmostra, 0.5);
    assert.equal(a.amostrasClipping, 0);
    assert.equal(a.requerConfirmacao, false);
    const b = analisarPicos([[0, 1.5, -1], [0, 0, 1]]);
    assert.equal(b.amostrasClipping, 2); // 1,5 e +1,0 saturam; -1,0 cabe em -32768
    assert.equal(b.primeiroQuadroClipping, 1);
    assert.equal(b.picoAmostra, 1.5);
    assert.deepEqual(b.picoPorCanal, [1.5, 1]);
    assert.equal(b.requerConfirmacao, true);
    assert.equal(analisarPicos([[Number.NaN]]).requerConfirmacao, true);
});

// ---------- Offline falso que executa o grafo ----------

class OfflineFalso {
    constructor(canais, frames, taxa, { semPanner = false } = {}) {
        this.canais = canais; this.frames = frames; this.sampleRate = taxa;
        this.destination = this.no('destino', { channelCount: 2, channelCountMode: 'explicit' });
        if (!semPanner) this.createStereoPanner = () => this.no('panner', { pan: { value: 0 }, channelCount: 2, channelCountMode: 'clamped-max' });
        OfflineFalso.criados += 1;
    }
    no(tipo, extra = {}) {
        const ctx = this;
        return { tipo, entradas: [], connect(d) { d.entradas.push(this); }, disconnect() {}, ...extra, ctx };
    }
    createGain() {
        const eventos = [];
        const gain = { value: 1, eventos, setValueAtTime(v, t) { eventos.push({ r: false, v, t }); }, linearRampToValueAtTime(v, t) { eventos.push({ r: true, v, t }); } };
        return this.no('ganho', { gain, channelCount: 2, channelCountMode: 'max' });
    }
    createBufferSource() { return this.no('fonte', { buffer: null, start(when, off, dur) { this.args = { when, off, dur }; }, stop() {} }); }
    createBuffer(n, frames) {
        const dados = Array.from({ length: n }, () => new Float32Array(frames));
        return { numberOfChannels: n, length: frames, copyToChannel(arr, i) { dados[i].set(arr); }, getChannelData: (i) => dados[i] };
    }
    valorGanho(g, t) {
        const ev = g.eventos;
        let i = -1;
        for (let k = 0; k < ev.length; k += 1) if (ev[k].t <= t) i = k;
        if (i < 0) return g.value;
        const prox = ev[i + 1];
        if (!prox || !prox.r) return ev[i].v;
        return ev[i].v + ((prox.v - ev[i].v) * (t - ev[i].t)) / (prox.t - ev[i].t);
    }
    mixar(no, canaisOut, modo) {
        const saidas = no.entradas.map((e) => this.avaliar(e));
        const n = modo === 'explicit' ? no.channelCount : Math.min(no.channelCount ?? 2, Math.max(1, ...saidas.map((s) => s.length)));
        const out = Array.from({ length: n }, () => new Float64Array(this.frames));
        for (const s of saidas) {
            for (let i = 0; i < this.frames; i += 1) {
                if (s.length === n) for (let c = 0; c < n; c += 1) out[c][i] += s[c][i];
                else if (s.length === 1 && n === 2) { out[0][i] += s[0][i]; out[1][i] += s[0][i]; }
                else if (s.length === 2 && n === 1) out[0][i] += 0.5 * (s[0][i] + s[1][i]);
            }
        }
        return out;
    }
    avaliar(no) {
        if (no.cache) return no.cache;
        let out;
        if (no.tipo === 'fonte') {
            const buf = no.buffer;
            out = Array.from({ length: buf.numberOfChannels }, () => new Float64Array(this.frames));
            const s = Math.round(no.args.when * this.sampleRate);
            const off = Math.round(no.args.off * this.sampleRate);
            const d = Math.round(no.args.dur * this.sampleRate);
            for (let c = 0; c < out.length; c += 1) for (let i = 0; i < d && s + i < this.frames; i += 1) out[c][s + i] = buf.getChannelData(c)[off + i];
        } else if (no.tipo === 'ganho') {
            const modo = no.channelCountMode;
            out = this.mixar(no, null, modo);
            for (let i = 0; i < this.frames; i += 1) {
                const g = this.valorGanho(no.gain, i / this.sampleRate);
                for (const c of out) c[i] *= g;
            }
        } else if (no.tipo === 'panner') {
            const ent = this.mixar(no, null, 'clamped-max');
            const k = ganhosDePan(no.pan.value, ent.length);
            const L = new Float64Array(this.frames);
            const R = new Float64Array(this.frames);
            for (let i = 0; i < this.frames; i += 1) {
                const l = ent[0][i]; const r = ent[1] ? ent[1][i] : 0;
                L[i] = k.ll * l + k.lr * r;
                R[i] = k.rl * l + k.rr * r;
            }
            out = [L, R];
        } else {
            out = this.mixar(no, null, 'explicit');
        }
        no.cache = out;
        return out;
    }
    async startRendering() {
        const [L, R] = this.avaliar(this.destination);
        const f32 = [Float32Array.from(L), Float32Array.from(R)];
        return { length: this.frames, getChannelData: (i) => f32[i] };
    }
}
OfflineFalso.criados = 0;

const senoide = (amp, passo) => Float32Array.from({ length: 10000 }, (_, i) => amp * Math.sin(i * passo));
const PCM = { m: [senoide(0.6, 0.05)], e: [senoide(0.5, 0.03), senoide(0.4, 0.07)], f: [senoide(2, 0.02)] };

function fixture(curva = 'linear') {
    const fonte = (id, canais) => criarFonte({ id, hash: `sha256:${id}`, name: `${id}.wav`, mimeType: 'audio/wav', originalSampleRate: TAXA, channels: canais, originalFrames: 10000 }, opc);
    const c = (id, trackId, sourceId, startFrame, durationFrames, extra = {}) => criarClipe({ id, trackId, sourceId, startFrame, durationFrames, ...extra });
    let doc = criarProjeto({
        id: 'prj',
        sources: [fonte('m', 1), fonte('e', 2)],
        groups: [criarGrupo({ id: 'g1', gain: 0.5 }, opc)],
        tracks: [
            criarPista({ id: 'p1', gain: 0.8, pan: 0.3, parentGroupId: 'g1' }, opc),
            criarPista({ id: 'p2', pan: -0.5, parentGroupId: 'g1' }, opc),
            criarPista({ id: 'p3' }, opc),
            criarPista({ id: 'p4', muted: true }, opc),
        ],
        clips: [
            c('a', 'p1', 'e', 1000, 3000, { gain: 0.9, fadeIn: 200, fadeOut: 300, sourceOffsetFrame: 100 }),
            c('b', 'p1', 'e', 3500, 2000, { sourceOffsetFrame: 4000 }),
            c('m1', 'p2', 'm', 2000, 2500, { fadeIn: 100 }),
            c('s', 'p3', 'e', 500, 1000),
            c('q', 'p4', 'm', 0, 5000),
        ],
    }, opc);
    doc = aplicarComando(doc, { tipo: 'crossfade', clipeIds: ['a', 'b'], curva }).documento;
    return doc;
}

function montar(extra = {}) {
    const pins = new Map();
    const fontesPcm = {
        obterPcm: (f) => (extra.semPcm ? null : { canais: PCM[f.id], sampleRate: TAXA, convertedFrames: 10000 }),
        pinar: (f, dono) => { pins.set(f.id, dono); return true; },
        despinar: (f) => { pins.delete(f.id); },
        limiteBytes: extra.limiteBytes,
    };
    const chamadas = [];
    let ativos = 0;
    let maxAtivos = 0;
    const fabrica = extra.fabrica === null ? null : (c, f, sr) => {
        chamadas.push([c, f, sr]);
        const ctx = new OfflineFalso(c, f, sr, extra);
        const inicio = ctx.startRendering.bind(ctx);
        ctx.startRendering = async () => { ativos += 1; maxAtivos = Math.max(maxAtivos, ativos); await Promise.resolve(); const r = await inicio(); ativos -= 1; return r; };
        return ctx;
    };
    const rend = criarRenderizador({ criarContextoOffline: fabrica, fontesPcm, limiteBytesTrabalho: extra.limiteBytesTrabalho });
    return { rend, pins, chamadas, maxAtivos: () => maxAtivos };
}

const obterCanais = (id) => PCM[id];
const dentro = (a, b, tol) => { let m = 0; for (let i = 0; i < a.length; i += 1) m = Math.max(m, Math.abs(a[i] - b[i])); assert.ok(m <= tol, `diferença máxima ${m}`); return m; };

test('render da mix: float até 1e-6 da referência, PCM até 1 LSB, silêncio inicial e duração', async () => {
    const doc = fixture();
    const { rend, chamadas, pins } = montar();
    const inicio = 200;
    const fim = 6200;
    const r = await rend.renderizar({ projeto: doc, inicioFrame: inicio, fimFrame: fim });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(chamadas, [[2, 6000, TAXA]]);
    assert.equal(r.frames, 6000);
    assert.equal(r.canais.length, 2);
    assert.equal(pins.size, 0);

    const plano = compilarPlano(doc, { inicioFrame: inicio, fimFrame: fim, modo: 'publicacao' });
    const ref = avaliarMix(plano, obterCanais);
    dentro(r.canais[0], ref.canais[0], 1e-6);
    dentro(r.canais[1], ref.canais[1], 1e-6);
    assert.ok(ref.picoAmostra > 0.2);
    // Silêncio inicial: primeiro clipe audível (s) começa em 500 -> 300 quadros de silêncio a partir de 200.
    for (let i = 0; i < 300; i += 1) assert.equal(r.canais[0][i], 0);
    assert.ok(Math.abs(r.canais[0][350]) + Math.abs(r.canais[1][350]) > 0);
    // Pista muda (p4) não soa.
    assert.equal(r.analise.requerConfirmacao, false);

    const wav = r.gerarWav();
    assert.equal(wav.ok, true);
    assert.equal(wav.bytes.length, r.bytesWav);
    const v = new DataView(wav.bytes.buffer);
    assert.equal(v.getUint32(40, true), 6000 * 4);
    for (const i of [0, 299, 350, 1500, 3000, 5999]) {
        assert.ok(Math.abs(v.getInt16(44 + i * 4, true) - quantizarAmostra(ref.canais[0][i])) <= 1);
        assert.ok(Math.abs(v.getInt16(46 + i * 4, true) - quantizarAmostra(ref.canais[1][i])) <= 1);
    }
});

test('crossfade de potência constante: automação linear por trechos fica a menos de 5e-4 da curva exata', async () => {
    const doc = fixture('potencia-constante');
    const { rend } = montar();
    const r = await rend.renderizar({ projeto: doc, inicioFrame: 0, fimFrame: 6000 });
    const ref = avaliarMix(compilarPlano(doc, { inicioFrame: 0, fimFrame: 6000, modo: 'publicacao' }), obterCanais);
    const m = Math.max(dentro(r.canais[0], ref.canais[0], 5e-4), dentro(r.canais[1], ref.canais[1], 5e-4));
    assert.ok(m > 1e-6); // a aproximação existe e está documentada
});

test('stems: pistas somam a mix, grupo isola descendentes, mesma origem e quadros, um por vez', async () => {
    const doc = fixture();
    const { rend, maxAtivos } = montar();
    const base = { projeto: doc, inicioFrame: 0, fimFrame: 6000 };
    const mix = await rend.renderizar(base);
    const alvos = alvosDeStemsPorPista(doc, 0, 6000);
    assert.deepEqual(alvos.map((a) => a.id), ['p1', 'p2', 'p3']);
    const soma = [new Float64Array(6000), new Float64Array(6000)];
    const quadros = [];
    const resumo = await rend.renderizarStems({ ...base, alvos }, (s) => {
        quadros.push(s.frames);
        for (let c = 0; c < 2; c += 1) s.canais[c].forEach((x, i) => { soma[c][i] += x; });
    });
    assert.equal(resumo.ok, true);
    assert.deepEqual(quadros, [6000, 6000, 6000]);
    dentro(soma[0], mix.canais[0], 1e-6);
    dentro(soma[1], mix.canais[1], 1e-6);
    assert.equal(maxAtivos(), 1);

    const g1 = await rend.renderizar({ ...base, alvo: { tipo: 'grupo', id: 'g1' } });
    const p1 = await rend.renderizar({ ...base, alvo: { tipo: 'pista', id: 'p1' } });
    const p2 = await rend.renderizar({ ...base, alvo: { tipo: 'pista', id: 'p2' } });
    for (let c = 0; c < 2; c += 1) dentro(g1.canais[c], Float64Array.from(p1.canais[c], (x, i) => x + p2.canais[c][i]), 1e-6);
    // Pista sem eventos no trecho: stem é silêncio com os mesmos quadros.
    const vazio = await rend.renderizar({ projeto: doc, inicioFrame: 5800, fimFrame: 6000, alvo: { tipo: 'pista', id: 'p3' } });
    assert.equal(vazio.ok, true);
    assert.equal(vazio.frames, 200);
    assert.ok(vazio.canais.every((c) => c.every((x) => x === 0)));
    assert.equal((await rend.renderizar({ ...base, alvo: { tipo: 'pista', id: 'nao-existe' } })).ok, false);
});

test('clipping exige confirmação antes de gerar o WAV; saturação documentada', async () => {
    const doc = criarProjeto({
        id: 'prj',
        sources: [criarFonte({ id: 'f', hash: 'sha256:f', name: 'f.wav', mimeType: 'audio/wav', originalSampleRate: TAXA, channels: 1, originalFrames: 10000 }, opc)],
        tracks: [criarPista({ id: 'p1' }, opc)],
        clips: [criarClipe({ id: 'c', trackId: 'p1', sourceId: 'f', startFrame: 0, durationFrames: 1000 })],
    }, opc);
    const { rend } = montar();
    const r = await rend.renderizar({ projeto: doc, inicioFrame: 0, fimFrame: 1000 });
    assert.equal(r.ok, true);
    assert.ok(r.analise.amostrasClipping > 0);
    assert.ok(r.analise.picoAmostra > 1);
    assert.equal(r.analise.requerConfirmacao, true);
    const negado = r.gerarWav();
    assert.equal(negado.ok, false);
    assert.equal(negado.codigo, CODIGOS_RENDER.CLIPPING_NAO_CONFIRMADO);
    const ok = r.gerarWav({ confirmarClipping: true });
    assert.equal(ok.ok, true);
    const v = new DataView(ok.bytes.buffer);
    const todas = Array.from({ length: 1000 }, (_, i) => v.getInt16(44 + i * 4, true));
    assert.equal(Math.max(...todas), 32767);
    assert.equal(Math.min(...todas), -32768);
});

test('recusas antes de criar o contexto offline', async () => {
    const doc = fixture();
    const base = { projeto: doc, inicioFrame: 0, fimFrame: 6000 };
    const casos = [
        [{ semPcm: true }, base, CODIGOS_RENDER.PCM_INDISPONIVEL],
        [{ limiteBytes: 1000 }, base, CODIGOS_RENDER.ORCAMENTO_EXCEDIDO],
        [{ fabrica: null }, base, CODIGOS_RENDER.OFFLINE_INDISPONIVEL],
        [{}, { ...base, disponibilidade: { m: 'blob-ausente' } }, CODIGOS_RENDER.PLANO_BLOQUEADO],
        [{}, { projeto: doc, inicioFrame: 10, fimFrame: 10 }, CODIGOS_RENDER.SELECAO_INVALIDA],
        [{ limiteBytes: Number.MAX_SAFE_INTEGER }, { projeto: doc, inicioFrame: 0, fimFrame: 2 ** 30 }, CODIGOS_RENDER.RIFF_EXCEDIDO],
        [{ semPanner: true }, base, CODIGOS_RENDER.CAPACIDADE_AUSENTE],
    ];
    for (const [extra, params, codigo] of casos) {
        const { rend, chamadas, pins } = montar(extra);
        const r = await rend.renderizar(params);
        assert.equal(r.ok, false, codigo);
        assert.equal(r.codigo, codigo);
        assert.ok(r.mensagem);
        assert.equal(pins.size, 0, `pins liberados em ${codigo}`);
        if (codigo !== CODIGOS_RENDER.CAPACIDADE_AUSENTE) assert.equal(chamadas.length, 0, `sem contexto em ${codigo}`);
    }
});
