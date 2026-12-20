import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { criarEscutaPrivada } from '../studio/escuta.js';
import { criarTransporte, ANTECEDENCIA_MINIMA_SEGUNDOS, MENSAGEM_JANELA_PERDIDA, MENSAGEM_SUSPENSAO } from '../studio/transporte.js';
import { criarCurvaDoClipe, pontosDaCurva } from '../studio/curvas.mjs';

const TAXA = 48000;
const opc = { gerarId: criarGeradorIdSequencial('t'), agora: () => '2026-12-13T00:00:00.000Z' };

/** Contexto Web Audio falso: registra nós, parâmetros e callbacks, com tempo controlado pelo teste. */
class ContextoFalso {
    constructor() {
        this.currentTime = 0;
        this.state = 'running';
        this.destination = { tipo: 'destino' };
        this.ouvintes = new Set();
        this.todos = [];
        this.fontes = [];
        this.mestre = null;
    }
    createGain() {
        const no = {
            tipo: 'ganho', mestre: this.mestre === null, desconectado: false,
            gain: { value: 1, eventos: [], setValueAtTime(v, t) { this.eventos.push(['set', v, t]); }, linearRampToValueAtTime(v, t) { this.eventos.push(['rampa', v, t]); } },
            connect() {}, disconnect() { this.desconectado = true; },
        };
        if (no.mestre) this.mestre = no; else this.todos.push(no);
        return no;
    }
    createBuffer(canais, frames, taxa) { return { canais, frames, taxa, copyToChannel() {} }; }
    createBufferSource() {
        const no = {
            tipo: 'fonte', desconectado: false, parada: false, args: null, onended: null, buffer: null,
            connect() {}, disconnect() { this.desconectado = true; },
            start(when, off, dur) { this.args = { when, off, dur }; },
            stop() { this.parada = true; },
        };
        this.todos.push(no);
        this.fontes.push(no);
        return no;
    }
    ativos() { return this.todos.filter((n) => !n.desconectado).length; }
    addEventListener(_t, fn) { this.ouvintes.add(fn); }
    removeEventListener(_t, fn) { this.ouvintes.delete(fn); }
    async resume() { this.mudarEstado('running'); }
    async suspend() { this.mudarEstado('suspended'); }
    async close() { this.state = 'closed'; }
    mudarEstado(s) { this.state = s; for (const fn of [...this.ouvintes]) fn(); }
    /** Avança o relógio do áudio e dispara onended das fontes que terminaram. */
    avancar(ate) {
        this.currentTime = ate;
        for (const f of [...this.fontes]) {
            if (f.args && !f.parada && !f.desconectado && f.onended && f.args.when + f.args.dur <= ate) f.onended();
        }
    }
}

function montar({ sessao = false, recusarPin = false, semPcm = false, disponibilidade, clipes } = {}) {
    const fonte = criarFonte({ id: 'a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: TAXA, channels: 2, originalFrames: 768000 }, opc);
    const doc = criarProjeto({
        id: 'prj',
        sources: [fonte],
        tracks: [criarPista({ id: 'p1', gain: 0.5 }, opc)],
        clips: clipes ?? [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 2000, sourceOffsetFrame: 500, durationFrames: 1000, gain: 1, fadeIn: 100, fadeOut: 200 })],
    }, opc);
    const ctx = new ContextoFalso();
    let criados = 0;
    const escuta = criarEscutaPrivada({ criarContexto: () => { criados += 1; return ctx; }, detectarSessaoAtiva: () => ({ ativa: sessao, faixasTocando: sessao ? 1 : 0 }) });
    const pins = new Map();
    const fontesPcm = {
        obterPcm: () => (semPcm ? null : { canais: [new Float32Array(1), new Float32Array(1)], sampleRate: TAXA, convertedFrames: 768000 }),
        pinar: (f, dono) => { if (recusarPin) return false; pins.set(f.id, dono); return true; },
        despinar: (f) => { pins.delete(f.id); },
    };
    const relogio = { fn: null, agendarRepeticao(fn) { this.fn = fn; return () => { this.fn = null; }; } };
    const quadros = { cbs: [], pedir(fn) { this.cbs.push(fn); return this.cbs.length; }, cancelar() {} };
    const transporte = criarTransporte({ escuta, obterProjeto: () => doc, fontesPcm, relogio, quadroAnimacao: quadros, obterDisponibilidade: () => disponibilidade });
    return { doc, ctx, escuta, transporte, pins, relogio, quadros, contextosCriados: () => criados };
}

test('tocar: pin antes, instantes e offsets exatos, curva do clipe por automação', async () => {
    const { ctx, transporte, pins } = montar();
    ctx.currentTime = 1;
    const r = await transporte.tocar({ inicioFrame: 1000, fimFrame: 5000 });
    assert.equal(r.ok, true);
    assert.equal(pins.get('a') !== undefined, true);
    const t0 = 1 + ANTECEDENCIA_MINIMA_SEGUNDOS;
    assert.equal(ctx.fontes.length, 1);
    const { when, off, dur } = ctx.fontes[0].args;
    assert.equal(when, t0 + 1000 / TAXA);
    assert.equal(off, 500 / TAXA);
    assert.equal(dur, 1000 / TAXA);
    const ganho = ctx.todos.find((n) => n.tipo === 'ganho');
    const ev = ganho.gain.eventos;
    assert.deepEqual(ev[0], ['set', 0, when]);
    assert.ok(Math.abs(ev[1][2] - (when + 100 / TAXA)) < 1e-12);
    assert.equal(ev[1][1], 1); // só o ganho do clipe: o da pista fica no barramento
    assert.equal(ev.at(-1)[1], 0);
    assert.ok(Math.abs(ev.at(-1)[2] - (when + 1000 / TAXA)) < 1e-12);
    assert.equal(transporte.obterEstado().estado, 'tocando');
});

test('recusas antes de começar: sem PCM, pin recusado, mídia indisponível; nada de contexto ou nós', async () => {
    for (const [cfg, motivo] of [
        [{ semPcm: true }, 'pcm-indisponivel'],
        [{ recusarPin: true }, 'pin-recusado'],
        [{ disponibilidade: { a: 'blob-ausente' } }, 'plano-bloqueado'],
    ]) {
        const m = montar(cfg);
        const r = await m.transporte.tocar({ inicioFrame: 0, fimFrame: 5000 });
        assert.equal(r.ok, false);
        assert.equal(r.motivo, motivo);
        assert.equal(m.contextosCriados(), 0);
        assert.equal(m.ctx.todos.length, 0);
        assert.equal(m.pins.size, 0);
        assert.equal(m.transporte.obterEstado().estado, 'parado');
        assert.ok(m.transporte.obterEstado().mensagem);
    }
});

test('busca invalida a execução e recria fontes com offset; callbacks antigos não ressuscitam', async () => {
    const { ctx, transporte } = montar();
    await transporte.tocar({ inicioFrame: 1000, fimFrame: 5000 });
    const antiga = ctx.fontes[0];
    const g1 = transporte.obterEstado().geracaoExecucao;
    ctx.currentTime = 0.5;
    assert.equal(transporte.buscar(2400), true);
    assert.equal(antiga.parada, true);
    assert.equal(antiga.desconectado, true);
    assert.ok(transporte.obterEstado().geracaoExecucao > g1);
    assert.equal(ctx.fontes.length, 2);
    const nova = ctx.fontes[1];
    const t0 = 0.5 + ANTECEDENCIA_MINIMA_SEGUNDOS;
    // Seleção começa em 1000; busca em 2400 = relativo 1400; clipe começa em 2000 (rel 1000): corte de 400.
    assert.equal(nova.args.when, t0);
    assert.equal(nova.args.off, (500 + 400) / TAXA);
    assert.equal(nova.args.dur, 600 / TAXA);
    antiga.onended?.();
    assert.equal(ctx.ativos(), 3); // fonte, ganho do clipe e barramento da pista
    assert.equal(transporte.nosAtivos(), 3);
});

test('pausa guarda o quadro; retomar recria fontes dali; zero nós ao pausar', async () => {
    const { ctx, transporte } = montar();
    await transporte.tocar({ inicioFrame: 1000, fimFrame: 5000 });
    const t0 = ANTECEDENCIA_MINIMA_SEGUNDOS;
    ctx.avancar(t0 + 1500 / TAXA);
    assert.equal(transporte.pausar(), true);
    assert.equal(ctx.ativos(), 0);
    const p = transporte.obterEstado();
    assert.equal(p.estado, 'pausado');
    assert.equal(p.posicaoFrame, 1000 + 1500);
    ctx.avancar(t0 + 3); // tempo passado em pausa não conta
    assert.equal(transporte.obterEstado().posicaoFrame, 2500);
    const r = await transporte.tocar();
    assert.equal(r.ok, true);
    const nova = ctx.fontes.at(-1);
    // Posição relativa 1500; clipe em [1000, 2000) relativo: offset 500 + 500.
    assert.equal(nova.args.off, 1000 / TAXA);
    assert.equal(nova.args.dur, 500 / TAXA);
});

test('suspensão do contexto pausa o transporte e pede retomada sem recuperar tempo de parede', async () => {
    const { ctx, transporte } = montar();
    await transporte.tocar({ inicioFrame: 1000, fimFrame: 5000 });
    ctx.avancar(ANTECEDENCIA_MINIMA_SEGUNDOS + 1200 / TAXA);
    ctx.mudarEstado('suspended');
    const s = transporte.obterEstado();
    assert.equal(s.estado, 'suspenso');
    assert.equal(s.mensagem, MENSAGEM_SUSPENSAO);
    assert.ok(Math.abs(s.posicaoFrame - 2200) <= 1);
    assert.equal(ctx.ativos(), 0);
    const r = await transporte.tocar();
    assert.equal(r.ok, true);
    assert.equal(ctx.state, 'running');
    assert.equal(transporte.obterEstado().estado, 'tocando');
});

test('parar e fechar: zero nós, pins liberados, nenhum callback tardio ressuscita áudio', async () => {
    const m = montar();
    await m.transporte.tocar({ inicioFrame: 1000, fimFrame: 5000, repetir: true });
    const velha = m.ctx.fontes[0];
    const criadas = m.ctx.fontes.length;
    const tickVelho = m.relogio.fn;
    await m.transporte.parar();
    assert.equal(m.ctx.ativos(), 0);
    assert.equal(m.pins.size, 0);
    assert.equal(m.relogio.fn, null);
    velha.onended?.();
    tickVelho?.();
    assert.equal(m.ctx.fontes.length, criadas);
    assert.equal(m.transporte.obterEstado().estado, 'parado');
    assert.equal(m.transporte.obterEstado().posicaoFrame, 1000);

    await m.transporte.tocar({ inicioFrame: 1000, fimFrame: 5000 });
    assert.equal(m.ctx.ativos() > 0, true);
    await m.escuta.fechar();
    assert.equal(m.transporte.obterEstado().estado, 'fechado');
    assert.equal(m.ctx.ativos(), 0);
    assert.equal(m.pins.size, 0);
    assert.equal((await m.transporte.tocar({ inicioFrame: 0, fimFrame: 10 })).ok, false);
    assert.equal(m.ctx.state, 'closed');
});

test('parar durante confirmação pendente cancela a tocada: nenhuma fonte é criada', async () => {
    const m = montar({ sessao: true });
    let confirmar;
    const pendente = m.transporte.tocar({ inicioFrame: 1000, fimFrame: 5000, confirmarSimultaneo: () => new Promise((r) => { confirmar = r; }) });
    await Promise.resolve();
    await m.transporte.parar();
    confirmar(true);
    const r = await pendente;
    assert.equal(r.ok, false);
    assert.equal(m.ctx.fontes.length, 0);
    assert.equal(m.pins.size, 0);
    assert.equal(m.transporte.obterEstado().estado, 'parado');
});

test('repetição: 100 ciclos agendados pelo relógio do contexto, sem deriva e com nós podados', async () => {
    // Simulação com contexto falso: instantes exatos calculados de t0 + (k * duração + f) / taxa.
    const clipes = [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, sourceOffsetFrame: 0, durationFrames: 4800, gain: 1 })];
    const m = montar({ clipes });
    const dur = 4800;
    await m.transporte.tocar({ inicioFrame: 0, fimFrame: dur, repetir: true });
    const t0 = ANTECEDENCIA_MINIMA_SEGUNDOS;
    let maxAtivos = 0;
    for (let passo = 1; m.ctx.fontes.length < 100 && passo < 10000; passo += 1) {
        m.ctx.avancar(passo * 0.05);
        m.relogio.fn();
        maxAtivos = Math.max(maxAtivos, m.transporte.nosAtivos());
        assert.equal(m.transporte.obterEstado().estado, 'tocando');
    }
    assert.ok(m.ctx.fontes.length >= 100);
    m.ctx.fontes.slice(0, 100).forEach((f, k) => {
        assert.equal(f.args.when, t0 + (k * dur) / TAXA, `ciclo ${k}`);
        assert.equal(f.args.off, 0);
        assert.equal(f.args.dur, dur / TAXA);
    });
    const deriva = m.ctx.fontes[99].args.when - (t0 + 99 * 0.1);
    assert.ok(Math.abs(deriva) < 1e-9, `deriva ${deriva}`);
    assert.ok(maxAtivos <= 40, `nós simultâneos ${maxAtivos}`); // janela de 1,5 s / 0,1 s por ciclo
    await m.transporte.parar();
    assert.equal(m.ctx.ativos(), 0);
});

test('repetição a partir do meio: ciclo 0 parcial, depois ciclos inteiros alinhados', async () => {
    const clipes = [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, sourceOffsetFrame: 0, durationFrames: 4800, gain: 1 })];
    const m = montar({ clipes });
    await m.transporte.tocar({ inicioFrame: 0, fimFrame: 4800, repetir: true, posicaoFrame: 1200 });
    m.ctx.avancar(0.5);
    m.relogio.fn();
    const t0 = ANTECEDENCIA_MINIMA_SEGUNDOS;
    const [f0, f1, f2] = m.ctx.fontes;
    assert.equal(f0.args.off, 1200 / TAXA);
    assert.equal(f0.args.dur, 3600 / TAXA);
    assert.equal(f1.args.when, t0 + 3600 / TAXA);
    assert.equal(f2.args.when, t0 + (4800 + 3600) / TAXA);
    // posição da UI dentro do ciclo
    m.ctx.currentTime = t0 + 3600 / TAXA + 0.01;
    assert.equal(m.transporte.obterEstado().posicaoFrame, Math.floor(0.01 * TAXA));
});

test('janela perdida: tick atrasado para a prévia com explicação', async () => {
    const clipes = [criarClipe({ id: 'c1', trackId: 'p1', sourceId: 'a', startFrame: 0, sourceOffsetFrame: 0, durationFrames: 4800, gain: 1 })];
    const m = montar({ clipes });
    await m.transporte.tocar({ inicioFrame: 0, fimFrame: 4800, repetir: true });
    m.ctx.currentTime = 30;
    m.relogio.fn();
    const e = m.transporte.obterEstado();
    assert.equal(e.estado, 'parado');
    assert.equal(e.mensagem, MENSAGEM_JANELA_PERDIDA);
    assert.equal(m.ctx.ativos(), 0);
});

test('sem repetição, o fim da seleção encerra a execução e deixa zero nós', async () => {
    const m = montar();
    await m.transporte.tocar({ inicioFrame: 1000, fimFrame: 5000 });
    m.ctx.avancar(ANTECEDENCIA_MINIMA_SEGUNDOS + 4000 / TAXA + 0.001);
    m.relogio.fn();
    const e = m.transporte.obterEstado();
    assert.equal(e.estado, 'parado');
    assert.equal(e.posicaoFrame, 5000);
    assert.equal(m.ctx.ativos(), 0);
    // tocar de novo recomeça do início
    await m.transporte.tocar();
    assert.equal(m.transporte.obterEstado().posicaoFrame, 1000);
});

test('UI de posição usa quadros de animação sem agendar áudio', async () => {
    const m = montar();
    const posicoes = [];
    m.transporte.aoMudarPosicao((p) => posicoes.push(p));
    await m.transporte.tocar({ inicioFrame: 1000, fimFrame: 5000 });
    const fontesAntes = m.ctx.fontes.length;
    m.ctx.currentTime = ANTECEDENCIA_MINIMA_SEGUNDOS + 0.25;
    m.quadros.cbs.shift()();
    assert.equal(posicoes.at(-1), 5000); // 1000 + 12000 passa do fim da seleção: fica no fim
    assert.equal(m.ctx.fontes.length, fontesAntes);
    m.transporte.pausar();
    const pendentes = m.quadros.cbs.length;
    m.quadros.cbs.splice(0).forEach((f) => f());
    assert.ok(pendentes >= 0);
    assert.equal(m.quadros.cbs.length, 0);
});

test('pontosDaCurva: fronteiras lineares e amostragem de potência constante', () => {
    const lin = pontosDaCurva(criarCurvaDoClipe({ durationFrames: 1000, gain: 0.5, fadeIn: 100, fadeOut: 200 }), 1000, 2);
    assert.deepEqual(lin.map((p) => [p.frame, p.valor]), [[0, 0], [100, 1], [800, 1], [1000, 0]]);
    const pc = pontosDaCurva(criarCurvaDoClipe({ durationFrames: 1000, gain: 1, fadeIn: 100, fadeOut: 0 }, { tipoFadeIn: 'potencia-constante' }), 1000);
    assert.ok(pc.length > 10);
    assert.ok(Math.abs(pc.find((p) => p.frame === 50).valor - Math.SQRT1_2) < 1e-12);
});
