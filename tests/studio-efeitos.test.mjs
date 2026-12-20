import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { validarProjeto, CODIGOS_VALIDACAO } from '../studio/validacao.mjs';
import { compilarPlano, mensagemPlanoBloqueado, CODIGOS_PLANO } from '../studio/plano-audio.mjs';
import { CATALOGO_EFEITOS, STATUS_EFEITO, resolverParametros, resumoDaCadeia } from '../studio/efeitos-catalogo.mjs';
import { criarCadeiaEfeitos, criarNosEfeito, gerarImpulsoReverb } from '../studio/efeitos.js';
import { aplicarEfeitosReferencia, coeficientesBiquad, filtrarBiquad } from '../studio/efeitos-referencia.mjs';
import { avaliarMix } from '../studio/mix-referencia.mjs';
import { criarExecucaoAudio } from '../studio/grafo-audio.js';

const opc = { gerarId: criarGeradorIdSequencial('e'), agora: () => '2026-12-13T00:00:00.000Z' };
const efeito = (id, tipo, parametros = {}, bypass = false) => ({ id, tipo, bypass, parametros });
const perto = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
const maxDif = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);

// ---------- Dublê de contexto que CALCULA o grafo (biquad pela especificação) ----------

class ContextoCalculador {
    constructor(sampleRate, quadros) {
        this.sampleRate = sampleRate;
        this.quadros = quadros;
        this.nos = [];
        this.destination = this.no('destino');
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
    createBufferSource() { return this.no('fonte', { buffer: null, start(when, off, dur) { this.args = { when, off, dur }; }, stop() {} }); }
    avaliar(n) {
        if (n.cache) return n.cache;
        const zeros = () => new Float64Array(this.quadros);
        let saida;
        if (n.tipo === 'fonte') {
            saida = [zeros(), zeros()];
            const ini = Math.round(n.args.when * this.sampleRate);
            const off = Math.round(n.args.off * this.sampleRate);
            const dur = Math.round(n.args.dur * this.sampleRate);
            for (let c = 0; c < 2; c += 1) for (let i = 0; i < dur && ini + i < this.quadros; i += 1) saida[c][ini + i] = n.buffer.getChannelData(c)[off + i];
        } else {
            const soma = [zeros(), zeros()];
            for (const e of n.entradas) this.avaliar(e).forEach((c, i) => c.forEach((v, k) => { soma[i][k] += v; }));
            if (n.tipo === 'ganho') {
                saida = soma.map((c) => c.map((v, k) => v * n.gain.em(k / this.sampleRate)));
            } else if (n.tipo === 'biquad') {
                const coef = coeficientesBiquad(n.type, n.frequency.value, n.Q.value, this.sampleRate);
                saida = soma.map((c) => filtrarBiquad(c, coef));
            } else saida = soma;
        }
        n.cache = saida;
        return saida;
    }
    renderizar() { return this.avaliar(this.destination); }
}

const impulso = (n, pos = 0) => { const x = new Float64Array(n); x[pos] = 1; return x; };
const seno = (n, f, sr, amp = 1) => Float64Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / sr));
const amplitude = (x, de) => Math.max(...x.slice(de).map(Math.abs));

test('catálogo cobre os 12 efeitos do player; só filtros habilitados, o resto bloqueado com motivo', () => {
    const registro = readFileSync(new URL('../mixing/effects-registry.js', import.meta.url), 'utf8');
    const chaves = [...registro.slice(registro.indexOf('initializeEffects() {')).matchAll(/^\s{12}(\w+): new /gm)].map((m) => m[1]);
    assert.equal(chaves.length, 12);
    assert.deepEqual(Object.keys(CATALOGO_EFEITOS).sort(), [...chaves].sort());
    for (const c of Object.values(CATALOGO_EFEITOS)) {
        if (c.status === STATUS_EFEITO.HABILITADO) {
            assert.deepEqual([c.dependeElemento, c.dependeEventos, c.suporteOffline, c.motivoBloqueio], [false, false, true, null], c.tipo);
        } else {
            assert.ok(c.motivoBloqueio && c.motivoBloqueio.length > 20, `motivo de ${c.tipo}`);
        }
    }
    assert.deepEqual(Object.values(CATALOGO_EFEITOS).filter((c) => c.status === 'habilitado').map((c) => c.tipo), ['lowpass', 'highpass']);
    // Padrões iguais aos do `FilterEffect` do player.
    const filtro = readFileSync(new URL('../mixing/effects/filter-effects.js', import.meta.url), 'utf8');
    assert.match(filtro, /filterType === 'highpass' \? 350 : 2400/);
    assert.match(filtro, /Q: 0\.7/);
    assert.deepEqual(resolverParametros('lowpass'), { frequency: 2400, Q: 0.7 });
    assert.deepEqual(resolverParametros('highpass'), { frequency: 350, Q: 0.7 });
    assert.deepEqual(resolverParametros('lowpass', { frequency: 99999, Q: -3 }), { frequency: 20000, Q: 0.1 }, 'limitado à faixa, como setFrequency/setQ');
});

test('fábrica: filtros são dois biquads em cascata com os parâmetros; bloqueado não cria nó; desconectar limpa', () => {
    const ctx = new ContextoCalculador(48000, 10);
    const entrada = ctx.createGain();
    const saida = ctx.createGain();
    const antes = ctx.nos.length;
    const r = criarNosEfeito({ contexto: ctx, tipo: 'highpass', entrada, saida, parametros: { frequency: 500, Q: 2 } });
    assert.equal(r.ok, true);
    assert.deepEqual(r.nos.map((n) => [n.type, n.frequency.value, n.Q.value]), [['highpass', 500, 2], ['highpass', 500, 2]]);
    assert.deepEqual(saida.entradas, [r.nos[1]]);
    assert.deepEqual(r.nos[0].entradas, [entrada]);
    r.desconectar();
    assert.equal(r.nos[0].entradas.length, 0);

    const n = ctx.nos.length;
    for (const tipo of ['reverb', 'echo', 'speed', 'nao-existe']) {
        const x = criarNosEfeito({ contexto: ctx, tipo, entrada, saida });
        assert.equal(x.ok, false, tipo);
        assert.equal(x.codigo, 'EFEITO_BLOQUEADO');
    }
    assert.equal(ctx.nos.length, n, 'nenhum nó para efeito bloqueado');
    assert.ok(n > antes);
});

test('impulso e seno atravessam a cadeia nos dois contextos (44,1 e 48 kHz) como a referência e a teoria', () => {
    for (const sr of [44100, 48000]) {
        const quadros = 4000;
        const cadeia = [efeito('a', 'lowpass', { frequency: 1000, Q: 1 }), efeito('b', 'highpass', { frequency: 200, Q: 1 })];
        const montar = (sinal) => {
            const ctx = new ContextoCalculador(sr, quadros);
            const fonte = ctx.createBufferSource();
            fonte.buffer = { getChannelData: () => sinal };
            fonte.start(0, 0, quadros / sr);
            const r = criarCadeiaEfeitos({ contexto: ctx, entrada: fonte, saida: ctx.destination, efeitos: cadeia });
            assert.equal(r.ok, true);
            return ctx.renderizar();
        };
        for (const sinal of [impulso(quadros, 3), seno(quadros, 300, sr, 0.5)]) {
            const [L, R] = montar(sinal);
            const ref = aplicarEfeitosReferencia([sinal, sinal], cadeia, sr);
            assert.ok(maxDif(L, ref[0]) < 1e-12 && maxDif(R, ref[1]) < 1e-12, `sr ${sr}`);
        }
        // Teoria: o passa-baixa de 4 polos deixa passar o grave e derruba o agudo; o passa-alta faz o inverso.
        const baixa = [efeito('a', 'lowpass', { frequency: 1000, Q: 0.7 })];
        const alta = [efeito('a', 'highpass', { frequency: 1000, Q: 0.7 })];
        const amp = (efeitos, f) => amplitude(aplicarEfeitosReferencia([seno(20000, f, sr)], efeitos, sr)[0], 10000);
        assert.ok(amp(baixa, 50) > 0.99 && amp(baixa, 10000) < 0.01);
        assert.ok(amp(alta, 10000) > 0.99 && amp(alta, 50) < 0.01);
        perto(amp(baixa, 1000), amp(alta, 1000), 0.01); // no corte os dois têm o mesmo ganho
        // Resposta ao impulso: DC do passa-baixa (soma da resposta) vale 1 por polo duplo.
        const h = aplicarEfeitosReferencia([impulso(20000)], baixa, sr)[0];
        perto(h.reduce((s, v) => s + v, 0), 1, 1e-6);
    }
});

test('grafo completo: prévia (com busca e antecedência) e render dão a cadeia da referência, depois de ganho e antes do grupo', () => {
    const sr = 48000;
    const fonte = criarFonte({ id: 'a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: sr, channels: 2, originalFrames: 10000 }, opc);
    const doc = criarProjeto({
        id: 'prj', sources: [fonte],
        tracks: [criarPista({ id: 'p1', gain: 0.5, effects: [efeito('f1', 'lowpass', { frequency: 800, Q: 1 }), efeito('f2', 'highpass', { frequency: 150 }), efeito('f3', 'lowpass', {}, true)] }, opc)],
        clips: [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 100, durationFrames: 3000 })],
    }, opc);
    const sinal = Float64Array.from(seno(10000, 300, sr, 0.8));
    sinal[500] += 1; // impulso sobreposto ao seno
    const buffer = { getChannelData: () => sinal };
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 4000, modo: 'publicacao' });
    assert.deepEqual(plano.pistas[0].efeitos.map((e) => e.id), ['f1', 'f2'], 'bypass fica fora do plano');
    const referencia = avaliarMix(plano, () => [sinal, sinal]).canais;

    const rodar = ({ antecedencia, deFrame }) => {
        const ctx = new ContextoCalculador(sr, 4000 + antecedencia);
        const exec = criarExecucaoAudio(ctx, ctx.destination);
        exec.agendarEventos({ plano, bufferDaFonte: () => buffer, instanteDoQuadro: (f) => (f + antecedencia) / sr, deFrame });
        return ctx.renderizar().map((c) => c.slice(antecedencia));
    };
    const render = rodar({ antecedencia: 0, deFrame: 0 });
    assert.ok(maxDif(render[0], referencia[0]) < 1e-9);
    const previa = rodar({ antecedencia: 4800, deFrame: 0 });
    assert.ok(maxDif(previa[0], render[0]) < 1e-12 && maxDif(previa[1], render[1]) < 1e-12, 'prévia = render a menos da antecedência');
    // Buscar recria os nós: o filtro começa com estado zero no ponto da busca (como num `iniciarExecucao`).
    const busca = rodar({ antecedencia: 0, deFrame: 2000 });
    const trecho = sinal.slice(1900, 3000).map((v) => v * 0.5); // clipe começa em 100; fonte lida de 1900 em diante
    const esperado = aplicarEfeitosReferencia([trecho], plano.pistas[0].efeitos, sr)[0];
    assert.ok(maxDif(busca[0].slice(2000, 3100), esperado) < 1e-9);
    assert.ok(amplitude(render[0], 100) > 0.01);
});

test('efeitos entram depois do pan e antes do grupo no grafo', () => {
    const fonte = criarFonte({ id: 'a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 1, originalFrames: 1000 }, opc);
    const doc = criarProjeto({
        id: 'prj', sources: [fonte], groups: [{ id: 'g1', name: 'G', gain: 0.5, muted: false, parentGroupId: null }],
        tracks: [criarPista({ id: 'p1', parentGroupId: 'g1', effects: [efeito('f1', 'lowpass')] }, opc)],
        clips: [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, durationFrames: 500 })],
    }, opc);
    const ctx = Object.assign(new ContextoCalculador(48000, 500), { createStereoPanner() { return this.no('panner', { pan: { value: 0 } }); } });
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 500, modo: 'escuta' });
    criarExecucaoAudio(ctx, ctx.destination).agendarEventos({ plano, bufferDaFonte: () => ({}), instanteDoQuadro: (f) => f / 48000 });
    const fonteNo = ctx.nos.find((n) => n.tipo === 'fonte');
    const caminho = [];
    const seguir = (no) => { caminho.push(no.tipo); const prox = ctx.nos.find((n) => n.entradas.includes(no)); if (prox) seguir(prox); };
    seguir(fonteNo);
    // fonte -> ganho do clipe -> barramento da pista -> panner (mono) -> biquad x2 -> junção -> grupo -> destino
    assert.deepEqual(caminho, ['fonte', 'ganho', 'ganho', 'panner', 'biquad', 'biquad', 'ganho', 'ganho', 'destino']);
});

test('latência da cadeia adianta a pista sem deslocar o clipe, limitada ao início da chamada', () => {
    const fonte = criarFonte({ id: 'a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 10000 }, opc);
    const doc = criarProjeto({
        id: 'prj', sources: [fonte], tracks: [criarPista({ id: 'p1' }, opc)],
        clips: [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 1000, sourceOffsetFrame: 50, durationFrames: 500 })],
    }, opc);
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 2000, modo: 'escuta' });
    const agendar = (latencia, deFrame = 0) => {
        const ctx = new ContextoCalculador(48000, 2000);
        const p = { ...plano, pistas: plano.pistas.map((x) => ({ ...x, latenciaFrames: latencia })) };
        criarExecucaoAudio(ctx, ctx.destination).agendarEventos({ plano: p, bufferDaFonte: () => ({}), instanteDoQuadro: (f) => f / 48000, deFrame });
        return ctx.nos.find((n) => n.tipo === 'fonte').args;
    };
    assert.deepEqual(agendar(0), { when: 1000 / 48000, off: 50 / 48000, dur: 500 / 48000 });
    assert.deepEqual(agendar(120), { when: 880 / 48000, off: 50 / 48000, dur: 500 / 48000 }, 'mesmo trecho da fonte, mais cedo no tempo');
    assert.equal(agendar(5000, 900).when, 900 / 48000, 'não adianta além do início da chamada');
    assert.deepEqual(resumoDaCadeia([{ id: 'a', tipo: 'lowpass', parametros: resolverParametros('lowpass') }], 48000).latenciaFrames, 0);
    const cauda = resumoDaCadeia([{ id: 'a', tipo: 'highpass', parametros: resolverParametros('highpass', { frequency: 20, Q: 12 }) }], 48000).caudaSegundos;
    assert.ok(cauda > 0 && cauda <= 1);
});

test('plano: efeito bloqueado ativo bloqueia prévia e render com o item e o motivo; bypass libera', () => {
    const montarDoc = (efeitos) => {
        const fonte = criarFonte({ id: 'a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 10000 }, opc);
        return criarProjeto({
            id: 'prj', sources: [fonte], tracks: [criarPista({ id: 'p1', effects: efeitos }, opc), criarPista({ id: 'p2', effects: [efeito('r', 'reverb')] }, opc)],
            clips: [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, durationFrames: 500 })],
        }, opc);
    };
    const comp = (doc) => compilarPlano(doc, { inicioFrame: 0, fimFrame: 500, modo: 'publicacao' });
    const bloqueado = comp(montarDoc([efeito('e1', 'echo')]));
    assert.equal(bloqueado.bloqueado, true);
    assert.deepEqual(bloqueado.problemas.map((p) => [p.codigo, p.trackId, p.efeitoId]), [[CODIGOS_PLANO.EFEITO_BLOQUEADO, 'p1', 'e1']]);
    assert.match(bloqueado.problemas[0].mensagem, /Eco.*bloqueado.*equivalência/i);
    assert.match(mensagemPlanoBloqueado(bloqueado), /efeito\(s\) incompatível/);
    assert.equal(comp(montarDoc([efeito('e1', 'echo', {}, true)])).bloqueado, false, 'bypass');
    assert.equal(comp(montarDoc([])).bloqueado, false, 'o reverb da pista sem clipes na seleção não conta');
    const ok = comp(montarDoc([efeito('e1', 'lowpass')]));
    assert.deepEqual(ok.pistas[0].efeitos, [{ id: 'e1', tipo: 'lowpass', parametros: { frequency: 2400, Q: 0.7 } }]);
});

test('documento: validação de pista.effects (tipo, faixa, id, bypass); sem efeitos lê como antes', () => {
    const codigos = (effects) => {
        const doc = criarProjeto({ id: 'prj', tracks: [criarPista({ id: 'p1' }, opc)] }, opc);
        doc.tracks[0].effects = effects;
        return validarProjeto(doc).problemas.map((p) => p.codigo);
    };
    assert.deepEqual(codigos([]), []);
    assert.deepEqual(codigos([efeito('a', 'lowpass', { frequency: 20, Q: 12 }), efeito('b', 'reverb', {}, true)]), [], 'bloqueado pode existir no documento');
    assert.deepEqual(codigos([efeito('a', 'lowpass'), efeito('a', 'highpass')]), [CODIGOS_VALIDACAO.EFEITO_DUPLICADO]);
    for (const ruim of [
        efeito('a', 'chorus'), efeito('a', 'lowpass', { frequency: 5 }), efeito('a', 'lowpass', { frequency: 30000 }), efeito('a', 'lowpass', { Q: NaN }),
        efeito('a', 'lowpass', { cutoff: 100 }), efeito('', 'lowpass'), { id: 'a', tipo: 'lowpass', parametros: {} }, { id: 'a', tipo: 'lowpass', bypass: false }, 'x', null,
    ]) {
        const achados = codigos([ruim]);
        assert.ok(achados.length > 0 && achados.every((c) => c === CODIGOS_VALIDACAO.EFEITO_INVALIDO), JSON.stringify(ruim));
    }
    const doc = criarProjeto({ id: 'prj', tracks: [criarPista({ id: 'p1' }, opc)] }, opc);
    assert.deepEqual(compilarPlano({ ...doc, clips: [] }, { inicioFrame: 0, fimFrame: 10, modo: 'escuta' }).pistas, []);
});

test('impulso do reverb é determinístico e identificado, sem Math.random', () => {
    const original = Math.random;
    Math.random = () => { throw new Error('sorteio proibido'); };
    try {
        const a = gerarImpulsoReverb({ sampleRate: 48000, duracao: 0.5, decay: 2.4 });
        const b = gerarImpulsoReverb({ sampleRate: 48000, duracao: 0.5, decay: 2.4 });
        assert.equal(a.id, b.id);
        assert.deepEqual(a.canais, b.canais);
        assert.equal(a.canais[0].length, 24000);
        assert.notDeepEqual(a.canais[0], a.canais[1]);
        assert.notEqual(gerarImpulsoReverb({ sampleRate: 48000, duracao: 0.5, decay: 3 }).id, a.id);
        assert.ok(a.canais.every((c) => c.every((v) => Math.abs(v) <= 1)));
        const energia = (c, de, ate) => c.slice(de, ate).reduce((s, v) => s + v * v, 0);
        assert.ok(energia(a.canais[0], 0, 4000) > 10 * energia(a.canais[0], 20000, 24000), 'envelope decai');
    } finally {
        Math.random = original;
    }
});
