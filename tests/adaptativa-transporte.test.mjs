import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarLinha } from '../adaptativa/curvas.mjs';
import { criarRelogio } from '../adaptativa/tempo.mjs';
import { criarTransporteAdaptativo, RAMPA_ANTICLIQUE_SEGUNDOS } from '../adaptativa/transporte.js';
import { criarContextoFalso } from './fixtures/contexto-audio-falso.mjs';

const TAXA = 48000;
const perto = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const pcm = (frames, sampleRate = TAXA) => ({ canais: [new Float32Array(frames)], sampleRate, frames });

function montar({ loop = { startFrame: 4800, endFrame: 48000 }, canais, ctx = criarContextoFalso(), ...resto } = {}) {
    const destino = ctx.createGain();
    const interrupcoes = [];
    const transporte = criarTransporteAdaptativo({
        contexto: ctx, destino, relogio: criarRelogio({ grid: null, loop }, TAXA),
        canais: canais ?? ['a', 'b', 'c'].map((layerId) => ({ layerId, pcm: pcm(48000) })),
        aoInterromper: (m, q) => interrupcoes.push([m, q]), ...resto,
    });
    return { ctx, destino, transporte, interrupcoes, fontes: ctx.log.fontes };
}
const GANHOS = criarLinha({ a: 1, b: 0.5 });

test('todas as camadas partem do mesmo instante, inclusive a silenciosa, com laço nativo', () => {
    const { ctx, transporte, fontes, destino } = montar();
    assert.deepEqual(transporte.iniciar({ linha: GANHOS }), { ok: true });
    assert.equal(fontes.length, 3);
    assert.equal(new Set(fontes.map((f) => f.inicio)).size, 1);
    assert.ok(fontes.every((f) => f.inicio >= 10.1 && f.loop && f.loopStart === 0.1 && f.loopEnd === 1 && f.offset === 0));
    // início exatamente num quadro do dispositivo
    perto((fontes[0].inicio * TAXA) % 1, 0, 1e-6);
    const ganhoDe = (i) => fontes[i].conexoes[0].conexoes[0].gain.valorEm(fontes[0].inicio);
    assert.deepEqual([ganhoDe(0), ganhoDe(1), ganhoDe(2)], [1, 0.5, 0]);
    assert.ok(destino.conexoes.length === 0 && ctx.log.fechado === 0);
});

test('posição sai do relógio do contexto, sem depender de timers', () => {
    const { ctx, transporte, fontes } = montar();
    transporte.iniciar({ linha: GANHOS });
    assert.equal(transporte.quadroAtual(), 0, 'antes do primeiro quadro soar');
    ctx.currentTime = fontes[0].inicio + 100 * 0.9 + 0.1; // 100 ciclos de 0,9 s depois da introdução
    assert.equal(transporte.quadroAtual(), 4800 + 100 * 43200);
    perto(transporte.instanteDoQuadro(4800 + 100 * 43200), ctx.currentTime);
});

test('pausar congela o quadro; retomar recria as fontes no material certo e invalida a geração antiga', () => {
    const { ctx, transporte, fontes } = montar();
    transporte.iniciar({ linha: GANHOS });
    ctx.currentTime = fontes[0].inicio + 1.5; // 72000 quadros: ciclo 2, material 4800 + 24000
    const g = transporte.geracao();
    assert.equal(transporte.pausar(), 72000);
    assert.equal(transporte.estado(), 'pausado');
    assert.ok(transporte.geracao() > g);
    assert.ok(fontes.every((f) => f.fim !== null));
    perto(fontes[0].fim, ctx.currentTime + RAMPA_ANTICLIQUE_SEGUNDOS);
    ctx.avancar(5);
    assert.ok(fontes.every((f) => f.conexoes.length === 0), 'nós soltos ao fim da rampa');
    assert.equal(transporte.quadroAtual(), 72000);
    assert.equal(transporte.retomar().ok, true);
    const novas = fontes.slice(3);
    assert.equal(novas.length, 3);
    assert.equal(new Set(novas.map((f) => f.inicio)).size, 1);
    perto(novas[0].offset, (4800 + 24000) / TAXA);
    ctx.currentTime = novas[0].inicio + 0.5;
    assert.equal(transporte.quadroAtual(), 96000);
    assert.equal(ctx.log.buffers, 3, 'as cópias em AudioBuffer são reaproveitadas');
});

test('buscar recria tocando e só move a posição quando pausado', () => {
    const { transporte, fontes } = montar();
    assert.equal(transporte.buscar(10).ok, false);
    transporte.iniciar({ linha: GANHOS });
    assert.equal(transporte.buscar(2400).ok, true);
    assert.equal(fontes.length, 6);
    assert.ok(fontes.slice(0, 3).every((f) => f.conexoes.length === 0));
    perto(fontes[3].offset, 0.05);
    transporte.pausar();
    assert.equal(transporte.buscar(48000).ok, true);
    assert.equal(fontes.length, 6);
    assert.equal(transporte.quadroAtual(), 48000);
    assert.equal(transporte.buscar(-1).ok, false);
});

test('suspensão do contexto pausa na posição, desliga na hora e não retoma sozinha', () => {
    const { ctx, transporte, fontes, interrupcoes } = montar();
    transporte.iniciar({ linha: GANHOS });
    ctx.currentTime = fontes[0].inicio + 0.25;
    ctx.mudarEstado('suspended');
    assert.deepEqual(interrupcoes, [['CONTEXTO_SUSPENSO', 12000]]);
    assert.ok(fontes.every((f) => f.conexoes.length === 0));
    ctx.mudarEstado('running');
    assert.equal(transporte.estado(), 'pausado');
    assert.equal(fontes.length, 3);
    assert.equal(ctx.ouvintes.size, 0);
});

test('camada que não cobre o loop é recusada; falta de um quadro por conversão é completada', () => {
    const curta = montar({ canais: [{ layerId: 'a', pcm: pcm(48000) }, { layerId: 'b', pcm: pcm(47000) }] });
    const r = curta.transporte.iniciar({ linha: GANHOS });
    assert.equal(r.codigo, 'CANAL_NAO_COBRE_LOOP');
    assert.equal(curta.fontes.length, 0, 'nenhuma mistura parcial');
    const conv = montar({ canais: [{ layerId: 'a', pcm: pcm(44099, 44100) }] });
    assert.equal(conv.transporte.iniciar({ linha: GANHOS }).ok, true);
    assert.equal(conv.fontes[0].buffer.length, 44100);
    const tarde = montar({ canais: [{ layerId: 'a', pcm: pcm(48000), offsetFrames: 4801 }] });
    assert.equal(tarde.transporte.iniciar({ linha: GANHOS }).codigo, 'CANAL_NAO_COBRE_LOOP');
});

test('deslocamento da camada: entra atrasada na introdução e fica em fase no loop', () => {
    const canais = [{ layerId: 'a', pcm: pcm(48000) }, { layerId: 'b', pcm: pcm(48000), offsetFrames: 2400 }];
    const { ctx, transporte, fontes } = montar({ canais });
    transporte.iniciar({ linha: GANHOS });
    perto(fontes[1].inicio - fontes[0].inicio, 0.05);
    assert.equal(fontes[1].offset, 0);
    perto(fontes[1].loopStart, 0.05);
    perto(fontes[1].loopEnd, 0.95);
    ctx.currentTime = fontes[0].inicio + 1; // ciclo 2, material 4800
    transporte.buscar(48000);
    assert.equal(fontes[3].inicio, fontes[2].inicio);
    perto(fontes[2].offset - fontes[3].offset, 0.05);
});

test('atraso além da antecedência pausa com erro em vez de tocar fora de fase', () => {
    const ctx = criarContextoFalso();
    const criar = ctx.createBufferSource;
    ctx.createBufferSource = () => { ctx.currentTime += 0.2; return criar(); };
    const { transporte, fontes } = montar({ ctx });
    assert.equal(transporte.iniciar({ linha: GANHOS }).codigo, 'JANELA_PERDIDA');
    assert.equal(transporte.estado(), 'pausado');
    assert.ok(fontes.every((f) => f.fim !== null && f.conexoes.length === 0));
});

test('parar e descartar são repetíveis, não fecham o contexto e impedem novo início', () => {
    const { ctx, transporte, fontes } = montar();
    transporte.iniciar({ linha: GANHOS });
    transporte.parar();
    transporte.parar();
    assert.equal(transporte.quadroAtual(), 0);
    transporte.iniciar({ linha: GANHOS });
    ctx.currentTime += 1;
    transporte.descartar();
    transporte.descartar();
    assert.ok(fontes.every((f) => f.fim !== null && f.conexoes.length === 0));
    assert.equal(transporte.iniciar({ linha: GANHOS }).codigo, 'DESCARTADO');
    assert.equal(ctx.log.fechado, 0);
    assert.equal(ctx.ouvintes.size, 0);
});

test('monitor (solo) age num ganho próprio, sem tocar a matriz', () => {
    const { transporte, fontes } = montar();
    transporte.definirMonitor(['b']);
    transporte.iniciar({ linha: GANHOS });
    assert.deepEqual(fontes.map((f) => f.conexoes[0].gain.value), [0, 1, 0]);
    transporte.definirMonitor(null);
    assert.deepEqual(fontes.map((f) => f.conexoes[0].gain.value), [1, 1, 1]);
    assert.equal(fontes[0].conexoes[0].conexoes[0].gain.valorEm(fontes[0].inicio), 1);
});
