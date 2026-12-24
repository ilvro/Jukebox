import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarLinha } from '../adaptativa/curvas.mjs';
import { criarRelogio } from '../adaptativa/tempo.mjs';
import { criarTransporteAdaptativo, RAMPA_ANTICLIQUE_SEGUNDOS } from '../adaptativa/transporte.js';
import { criarContextoFalso, ganhoDaCamadaFalsa, monitorFalso } from './fixtures/contexto-audio-falso.mjs';

const TAXA = 48000;
const perto = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const pcm = (frames, sampleRate = TAXA, nCanais = 1) => ({ canais: Array.from({ length: nCanais }, () => new Float32Array(frames)), sampleRate, frames });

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

test('todas as camadas, inclusive a silenciosa, saem da mesma fonte em laço nativo', () => {
    const { ctx, transporte, fontes, destino } = montar();
    assert.deepEqual(transporte.iniciar({ linha: GANHOS }), { ok: true });
    assert.equal(fontes.length, 1);
    const [f] = fontes;
    assert.equal(f.buffer.numberOfChannels, 3);
    assert.ok(f.inicio >= 10.1 && f.loop && f.loopStart === 0.1 && f.loopEnd === 1 && f.offset === 0);
    // início exatamente num quadro do dispositivo
    perto(f.inicio * TAXA, Math.round(f.inicio * TAXA), 1e-6);
    assert.deepEqual([0, 1, 2].map((i) => ganhoDaCamadaFalsa(f, i).valorEm(f.inicio)), [1, 0.5, 0]);
    assert.ok(destino.conexoes.length === 0 && ctx.log.fechado === 0);
});

test('estéreo e mono: cada camada recebe os próprios canais do buffer', () => {
    const a = pcm(48000, TAXA, 2); a.canais[0][7] = 0.1; a.canais[1][7] = 0.2;
    const b = pcm(48000); b.canais[0][7] = 0.3;
    const { transporte, fontes } = montar({ canais: [{ layerId: 'a', pcm: a }, { layerId: 'b', pcm: b }] });
    transporte.iniciar({ linha: GANHOS });
    const [f] = fontes;
    assert.deepEqual([0, 1, 2].map((i) => Number(f.buffer.getChannelData(i)[7].toFixed(3))), [0.1, 0.2, 0.3]);
    const ligacoes = f.conexoes[0].ligacoes.map((l) => [l.destino.tipo, l.saida, l.entrada]);
    assert.deepEqual(ligacoes, [['juncao', 0, 0], ['juncao', 1, 1], ['ganho', 2, 0]]);
    assert.deepEqual([0, 1].map((i) => ganhoDaCamadaFalsa(f, i).valorEm(f.inicio)), [1, 0.5]);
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
    const novas = fontes.slice(1);
    assert.equal(novas.length, 1);
    perto(novas[0].offset, (4800 + 24000) / TAXA);
    ctx.currentTime = novas[0].inicio + 0.5;
    assert.equal(transporte.quadroAtual(), 96000);
    assert.equal(ctx.log.buffers, 1, 'a cópia em AudioBuffer é reaproveitada');
});

test('buscar recria tocando e só move a posição quando pausado', () => {
    const { transporte, fontes } = montar();
    assert.equal(transporte.buscar(10).ok, false);
    transporte.iniciar({ linha: GANHOS });
    assert.equal(transporte.buscar(2400).ok, true);
    assert.equal(fontes.length, 2);
    assert.equal(fontes[0].conexoes.length, 0);
    perto(fontes[1].offset, 0.05);
    transporte.pausar();
    assert.equal(transporte.buscar(48000).ok, true);
    assert.equal(fontes.length, 2);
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
    assert.equal(fontes.length, 1);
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
    const misto = montar({ canais: [{ layerId: 'a', pcm: pcm(44100, 44100) }, { layerId: 'b', pcm: pcm(48000) }] });
    assert.equal(misto.transporte.iniciar({ linha: GANHOS }).codigo, 'TAXA_DIVERGENTE');
    const demais = montar({ canais: Array.from({ length: 17 }, (_, i) => ({ layerId: `c${i}`, pcm: pcm(48000, TAXA, 2) })) });
    assert.equal(demais.transporte.iniciar({ linha: GANHOS }).codigo, 'CANAIS_DEMAIS');
    const tarde = montar({ canais: [{ layerId: 'a', pcm: pcm(48000), offsetFrames: 4801 }] });
    assert.equal(tarde.transporte.iniciar({ linha: GANHOS }).codigo, 'CANAL_NAO_COBRE_LOOP');
});

test('deslocamento da camada vira posição no buffer, alinhada pelo material', () => {
    const b = pcm(48000); b.canais[0][0] = 1;
    const { transporte, fontes } = montar({ canais: [{ layerId: 'a', pcm: pcm(48000) }, { layerId: 'b', pcm: b, offsetFrames: 2400 }] });
    transporte.iniciar({ linha: GANHOS });
    assert.equal(fontes[0].buffer.length, 48000, 'o que passa do fim do loop não é copiado');
    assert.equal(fontes[0].buffer.getChannelData(1).indexOf(1), 2400);

    // Todas as camadas começam depois do quadro 0: o buffer não guarda o trecho vazio e a fonte entra atrasada.
    const c = montar({ canais: [{ layerId: 'a', pcm: pcm(48000), offsetFrames: 4800 }] });
    c.transporte.iniciar({ linha: GANHOS });
    assert.equal(c.fontes[0].buffer.length, 43200);
    assert.deepEqual([c.fontes[0].loopStart, c.fontes[0].loopEnd, c.fontes[0].offset], [0, 0.9, 0]);
    perto(c.fontes[0].inicio, c.transporte.instanteDoQuadro(4800));
});

test('atraso além da antecedência pausa com erro em vez de tocar fora do relógio', () => {
    const ctx = criarContextoFalso();
    const criar = ctx.createBufferSource;
    ctx.createBufferSource = () => {
        const f = criar();
        const iniciar = f.start;
        f.start = (...a) => { iniciar(...a); ctx.currentTime += 0.2; };
        return f;
    };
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
    ctx.avancar(1);
    assert.ok(fontes.every((f) => f.fim !== null && f.conexoes.length === 0));
    assert.equal(transporte.iniciar({ linha: GANHOS }).codigo, 'DESCARTADO');
    assert.equal(ctx.log.fechado, 0);
    assert.equal(ctx.ouvintes.size, 0);
});

test('monitor (solo) age num ganho próprio, sem tocar a matriz', () => {
    const { transporte, fontes } = montar();
    transporte.definirMonitor(['b']);
    transporte.iniciar({ linha: GANHOS });
    const solos = () => [0, 1, 2].map((i) => monitorFalso(fontes[0], i).gain.value);
    assert.deepEqual(solos(), [0, 1, 0]);
    transporte.definirMonitor(null);
    assert.deepEqual(solos(), [1, 1, 1]);
    assert.equal(ganhoDaCamadaFalsa(fontes[0], 0).valorEm(fontes[0].inicio), 1);
});
