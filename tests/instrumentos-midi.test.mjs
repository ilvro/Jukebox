import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    CODIGOS_MIDI,
    LIMITES_MIDI,
    base64ParaBytes,
    bytesParaBase64,
    lerMidi,
    resumirPistasCanais,
    selecionarEventos,
} from '../studio/instrumentos/midi.mjs';
import {
    CODIGOS_TEMPO_MIDI,
    compassoEm,
    criarMapaTempo,
    mapaDoMidi,
    mapaParaJson,
    quadroParaTick,
    tempoEm,
    tickParaQuadro,
} from '../studio/instrumentos/tempo-midi.mjs';
import { CODIGOS_NOTAS_MIDI, criarPartituraDeMidi, importarNotasMidi, pedalPressionado } from '../studio/instrumentos/notas.mjs';
import { validarDadosInstrumentos } from '../studio/instrumentos/documento.mjs';

// ---------- Helper de bytes ----------

const vlq = (v) => {
    const out = [v & 0x7f];
    let r = v >>> 7;
    while (r > 0) { out.unshift((r & 0x7f) | 0x80); r >>>= 7; }
    return out;
};
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const txt = (s) => [...s].map((c) => c.charCodeAt(0));
const tempo = (us) => [0xff, 0x51, 0x03, (us >> 16) & 255, (us >> 8) & 255, us & 255];
const compasso = (n, dExp) => [0xff, 0x58, 0x04, n, dExp, 24, 8];
const fim = [0xff, 0x2f, 0x00];
const on = (c, p, v) => [0x90 | c, p, v];
const off = (c, p, v = 64) => [0x80 | c, p, v];
const cc = (c, n, v) => [0xb0 | c, n, v];
const bend = (c, v14) => [0xe0 | c, v14 & 0x7f, (v14 >> 7) & 0x7f];
const nome = (s) => [0xff, 0x03, s.length, ...txt(s)];

/** Pista a partir de [[deltaTicks, ...bytes]] ou [delta, bytes]. */
const pista = (eventos, { semFim = false } = {}) => {
    const corpo = [];
    for (const [delta, bytes] of eventos) corpo.push(...vlq(delta), ...bytes);
    if (!semFim) corpo.push(0x00, ...fim);
    return [...txt('MTrk'), ...u32(corpo.length), ...corpo];
};
const cabecalho = (formato, ntrks, divisao) => [...txt('MThd'), ...u32(6), 0, formato, 0, ntrks, (divisao >> 8) & 255, divisao & 255];
const smf = (formato, divisao, pistas, extra = []) => Uint8Array.from([...cabecalho(formato, pistas.length, divisao), ...pistas.flat(), ...extra]);

const ler = (bytes, opcoes) => {
    const r = lerMidi(bytes, opcoes);
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    return r;
};
const codigos = (lista) => lista.map((p) => p.codigo);

// ---------- Parser ----------

test('pausa inicial: primeira nota depois de ticks vazios vira quadro exato', () => {
    const r = ler(smf(0, 480, [pista([[0, tempo(500000)], [960, on(0, 60, 100)], [480, off(0, 60)]])]));
    assert.equal(r.classificacao, 'editavel');
    assert.equal(r.notas.length, 1);
    assert.equal(r.notas[0].tickInicio, 960);
    const imp = importarNotasMidi(r, { sampleRate: 48000 });
    assert.equal(imp.ok, true);
    assert.deepEqual(imp.notas[0], { id: 'midi-n-p0-e1', startFrame: 48000, durationFrames: 24000, pitch: 60, velocity: 100, channel: 0, origin: 'manual' });
});

test('andamento padrão de 500.000 µs vale antes do primeiro evento 0x51', () => {
    const r = ler(smf(0, 480, [pista([[480, tempo(250000)], [0, on(0, 60, 80)], [480, off(0, 60)]])]));
    const mapa = mapaDoMidi(r).mapa;
    assert.equal(tempoEm(mapa, 0).usPorSemiminima, 500000);
    assert.equal(tickParaQuadro(mapa, 480, 48000), 24000); // 1 semínima a 120 BPM
    assert.equal(tickParaQuadro(mapa, 960, 48000), 36000); // + 1 semínima a 240 BPM
});

test('andamento variável, inclusive no meio de uma nota', () => {
    // 0..480: 500000 µs; a partir de 480: 250000 µs. Nota de 240 a 720.
    const r = ler(smf(1, 480, [
        pista([[0, tempo(500000)], [480, tempo(250000)]]),
        pista([[240, on(0, 62, 90)], [480, off(0, 62)]]),
    ]));
    const imp = importarNotasMidi(r, { sampleRate: 48000 });
    // 240 ticks = 250000 µs = 12000 q; 720 = 500000 + 125000 µs = 625000 µs = 30000 q.
    assert.equal(imp.notas[0].startFrame, 12000);
    assert.equal(imp.notas[0].durationFrames, 18000);
    assert.deepEqual(imp.tempoMap.tempos, [{ tick: 0, usPorSemiminima: 500000 }, { tick: 480, usPorSemiminima: 250000 }]);
});

test('acorde: notas simultâneas mantêm a ordem do arquivo e IDs distintos', () => {
    const r = ler(smf(0, 480, [pista([[0, on(0, 64, 70)], [0, on(0, 60, 71)], [0, on(0, 67, 72)], [480, off(0, 60)], [0, off(0, 64)], [0, off(0, 67)]])]));
    const imp = importarNotasMidi(r, { sampleRate: 48000 });
    assert.deepEqual(imp.notas.map((n) => n.pitch), [64, 60, 67]);
    assert.deepEqual(imp.notas.map((n) => n.startFrame), [0, 0, 0]);
    assert.deepEqual(imp.notas.map((n) => n.durationFrames), [24000, 24000, 24000]);
    assert.equal(new Set(imp.notas.map((n) => n.id)).size, 3);
});

test('pedal CC64 vira controle e eventos de controle viram o tipo certo', () => {
    const r = ler(smf(0, 480, [pista([
        [0, cc(0, 64, 127)], [0, bend(0, 8192)], [480, bend(0, 16383)], [0, bend(0, 0)],
        [0, cc(0, 64, 0)], [0, cc(0, 7, 100)], [0, [0xc0, 5]], [0, [0xd0, 33]],
    ])]));
    const imp = importarNotasMidi(r, { sampleRate: 48000 });
    assert.equal(imp.resumo.pedal, 2);
    assert.deepEqual(imp.controles.map((c) => [c.type, c.value, c.controller ?? null]), [
        ['controle', 127, 64], ['pitch-bend', 0, null], ['pitch-bend', 8191, null], ['pitch-bend', -8192, null],
        ['controle', 0, 64], ['controle', 100, 7], ['programa', 5, null], ['pressao-canal', 33, null],
    ]);
    assert.equal(imp.controles[2].frame, 24000);
    assert.equal(pedalPressionado(64), true);
    assert.equal(pedalPressionado(63), false);
});

test('eventos simultâneos em pistas diferentes têm ordem estável (tick, pista, ordem)', () => {
    const r = ler(smf(1, 480, [
        pista([[0, on(0, 60, 80)], [480, off(0, 60)]]),
        pista([[0, on(1, 61, 80)], [0, on(1, 62, 80)], [480, off(1, 61)], [0, off(1, 62)]]),
    ]));
    assert.deepEqual(r.notas.map((n) => [n.pista, n.altura]), [[0, 60], [1, 61], [1, 62]]);
    const a = importarNotasMidi(r, { sampleRate: 44100 });
    const b = importarNotasMidi(ler(smf(1, 480, [
        pista([[0, on(0, 60, 80)], [480, off(0, 60)]]),
        pista([[0, on(1, 61, 80)], [0, on(1, 62, 80)], [480, off(1, 61)], [0, off(1, 62)]]),
    ])), { sampleRate: 44100 });
    assert.deepEqual(a, b);
});

test('running status é expandido nos bytes crus e note-on de velocidade 0 é note-off', () => {
    // 90 3C 40 | 3E 40 (running) | 3C 00 (running, velocidade 0) | 3E 00
    const r = ler(smf(0, 480, [pista([[0, [0x90, 60, 64]], [0, [62, 64]], [480, [60, 0]], [0, [62, 0]]])]));
    const evs = r.pistas[0].eventos;
    assert.deepEqual([...evs[1].bytes], [0x90, 62, 64]);
    assert.deepEqual(evs.slice(0, 4).map((e) => e.tipo), ['note-on', 'note-on', 'note-off', 'note-off']);
    assert.equal(evs[2].velocidadeZero, true);
    assert.deepEqual([...evs[2].bytes], [0x90, 60, 0]); // byte cru conservado
    assert.equal(r.notas.length, 2);
    assert.equal(r.notas.every((n) => !n.semFechamento), true);
    assert.equal(r.notas[0].velocidadeOff, undefined);
});

test('meta/sysex cancelam o running status', () => {
    const r = lerMidi(smf(0, 480, [pista([[0, [0x90, 60, 64]], [0, [0xf0, 2, 0x7d, 0xf7]], [0, [62, 64]]])]));
    assert.equal(r.ok, false);
    assert.equal(r.erro.codigo, CODIGOS_MIDI.RUNNING_STATUS_AUSENTE);
    assert.equal(r.erro.caminho, 'pistas[0].eventos[2]');
});

test('pareamento FIFO por (pista, canal, altura) e note-off órfão com aviso', () => {
    const r = ler(smf(0, 480, [pista([
        [0, on(0, 60, 50)], [100, on(0, 60, 90)], [100, off(0, 60)], [100, off(0, 60)], [10, off(0, 60)],
        [0, on(1, 60, 70)], [10, off(1, 60)],
    ])]));
    assert.deepEqual(r.notas.map((n) => [n.canal, n.velocidade, n.tickInicio, n.tickFim]), [[0, 50, 0, 200], [0, 90, 100, 300], [1, 70, 310, 320]]);
    const orfao = r.avisos.find((a) => a.codigo === CODIGOS_MIDI.NOTA_OFF_SEM_ON);
    assert.equal(orfao.caminho, 'pistas[0].eventos[4]');
    assert.equal(r.pistas[0].eventos[4].destino, 'preservado');
});

test('nota sem fechamento é fechada no fim da pista com aviso por item', () => {
    const r = ler(smf(0, 480, [pista([[0, on(0, 60, 80)], [0, on(0, 64, 80)], [200, off(0, 64)], [100, cc(0, 1, 1)]])]));
    const aberta = r.notas.find((n) => n.altura === 60);
    assert.equal(aberta.semFechamento, true);
    assert.equal(aberta.tickFim, 300); // End of Track no tick 300
    const aviso = r.avisos.find((a) => a.codigo === CODIGOS_MIDI.NOTA_SEM_FECHAMENTO);
    assert.equal(aviso.caminho, 'pistas[0].eventos[0]');
    const imp = importarNotasMidi(r, { sampleRate: 48000 });
    assert.equal(imp.resumo.notasSemFechamento, 1);
    assert.equal(codigos(imp.avisos).includes(CODIGOS_MIDI.NOTA_SEM_FECHAMENTO), true);
});

test('nota de zero tick vira 1 quadro com aviso', () => {
    const r = ler(smf(0, 480, [pista([[0, on(0, 60, 80)], [0, off(0, 60)]])]));
    const imp = importarNotasMidi(r, { sampleRate: 48000 });
    assert.equal(imp.notas[0].durationFrames, 1);
    assert.equal(imp.avisos.some((a) => a.codigo === CODIGOS_NOTAS_MIDI.NOTA_DURACAO_AJUSTADA), true);
});

test('pista sem End of Track gera aviso e fecha no último evento', () => {
    const r = ler(smf(0, 480, [pista([[0, on(0, 60, 80)], [240, off(0, 60)]], { semFim: true })]));
    assert.equal(r.pistas[0].temFimDePista, false);
    assert.equal(r.pistas[0].fimTick, 240);
    assert.equal(codigos(r.avisos).includes(CODIGOS_MIDI.FIM_DE_PISTA_AUSENTE), true);
});

test('seleção por pista e canal', () => {
    const r = ler(smf(1, 480, [
        pista([[0, nome('Melodia')], [0, on(0, 60, 80)], [0, on(1, 72, 80)], [0, cc(1, 64, 127)], [100, off(0, 60)], [0, off(1, 72)]]),
        pista([[0, nome('Baixo')], [0, on(2, 36, 80)], [100, off(2, 36)]]),
    ]));
    assert.deepEqual(r.pistas.map((p) => p.nome), ['Melodia', 'Baixo']);
    assert.deepEqual(selecionarEventos(r, { pistas: [1] }).notas.map((n) => n.altura), [36]);
    const canal1 = selecionarEventos(r, { canais: [1] });
    assert.deepEqual(canal1.notas.map((n) => n.altura), [72]);
    assert.deepEqual(canal1.controles.map((c) => c.controlador), [64]);
    assert.deepEqual(resumirPistasCanais(r).map((x) => [x.pista, x.canal, x.notas, x.controles]), [[0, 0, 1, 0], [0, 1, 1, 1], [1, 2, 1, 0]]);
    const imp = importarNotasMidi(r, { sampleRate: 48000, pistas: [0], canais: [1] });
    assert.deepEqual(imp.notas.map((n) => n.id), ['midi-n-p0-e2']); // ID independe da seleção
    assert.equal(imp.controles.length, 1);
});

test('chunks desconhecidos, sysex e meta ficam preservados', () => {
    const desconhecido = [...txt('XFIL'), ...u32(3), 1, 2, 3];
    const bytes = smf(1, 480, [pista([[0, [0xf0, 3, 0x7d, 0x01, 0xf7]], [0, [0xff, 0x01, 2, 0x68, 0x69]], [0, on(0, 60, 80)], [0, [0xa0, 60, 30]], [10, off(0, 60)]])], desconhecido);
    const r = ler(bytes);
    assert.equal(r.chunksDesconhecidos.length, 1);
    assert.equal(r.chunksDesconhecidos[0].id, 'XFIL');
    assert.deepEqual([...r.chunksDesconhecidos[0].bytes], [1, 2, 3]);
    const evs = r.pistas[0].eventos;
    assert.deepEqual([...evs[0].bytes], [0xf0, 3, 0x7d, 0x01, 0xf7]);
    assert.deepEqual([...evs[1].bytes], [0xff, 0x01, 2, 0x68, 0x69]);
    assert.equal(evs[3].tipo, 'aftertouch-poli');
    assert.deepEqual(importarNotasMidi(r, { sampleRate: 48000 }).resumo.preservados, { sysex: 1, meta: 1 + 1, aftertouchPoli: 1, outros: 0 }); // meta: texto + End of Track
    assert.deepEqual([...r.bytes], [...bytes]);
    assert.notEqual(r.bytes, bytes); // cópia independente
});

test('compassos (0x58) entram no mapa; antes do primeiro vale 4/4', () => {
    const r = ler(smf(0, 480, [pista([[0, tempo(500000)], [1920, compasso(3, 2)], [0, on(0, 60, 80)], [10, off(0, 60)]])]));
    const mapa = mapaDoMidi(r).mapa;
    assert.deepEqual(compassoEm(mapa, 0), { tick: 0, numerador: 4, denominador: 4 });
    assert.deepEqual(compassoEm(mapa, 1920), { tick: 1920, numerador: 3, denominador: 4 });
    assert.deepEqual(compassoEm(mapa, 5000), { tick: 1920, numerador: 3, denominador: 4 });
});

test('meta de tempo inválida gera aviso e não entra no mapa', () => {
    const r = ler(smf(0, 480, [pista([[0, [0xff, 0x51, 2, 1, 2]], [0, tempo(0)]])]));
    assert.equal(r.avisos.filter((a) => a.codigo === CODIGOS_MIDI.META_INVALIDA).length, 2);
    assert.equal(mapaDoMidi(r).mapa.tempos.length, 1);
});

// ---------- Erros estruturais ----------

test('truncamento é erro explícito, sem resultado parcial', () => {
    const inteiro = smf(0, 480, [pista([[0, on(0, 60, 80)], [480, off(0, 60)]])]);
    const corte = (n) => lerMidi(inteiro.slice(0, n));
    assert.equal(corte(10).erro.codigo, CODIGOS_MIDI.CHUNK_TRUNCADO); // menor que MThd
    assert.equal(corte(14 + 4).erro.codigo, CODIGOS_MIDI.CHUNK_TRUNCADO); // meio cabeçalho de chunk
    const r = corte(inteiro.length - 2); // chunk declara mais do que resta
    assert.equal(r.ok, false);
    assert.equal(r.erro.codigo, CODIGOS_MIDI.CHUNK_TRUNCADO);
    assert.match(r.erro.mensagem, /declara \d+ bytes e restam \d+/);
    assert.equal(r.notas, undefined);
});

test('evento truncado dentro do chunk, MThd inválido, formato e divisão inválidos', () => {
    const corpo = [0x00, 0x90, 60]; // note-on sem velocidade
    const trk = Uint8Array.from([...cabecalho(0, 1, 480), ...txt('MTrk'), ...u32(corpo.length), ...corpo]);
    assert.equal(lerMidi(trk).erro.codigo, CODIGOS_MIDI.EVENTO_TRUNCADO);
    const meta = Uint8Array.from([...cabecalho(0, 1, 480), ...txt('MTrk'), ...u32(5), 0x00, 0xff, 0x01, 9, 0x41]);
    assert.equal(lerMidi(meta).erro.codigo, CODIGOS_MIDI.EVENTO_TRUNCADO);
    assert.equal(lerMidi(Uint8Array.from([...txt('RIFF'), ...u32(6), 0, 0, 0, 1, 1, 224])).erro.codigo, CODIGOS_MIDI.CABECALHO_INVALIDO);
    assert.equal(lerMidi(smf(3, 480, [pista([])])).erro.codigo, CODIGOS_MIDI.FORMATO_INVALIDO);
    assert.equal(lerMidi(smf(0, 0, [pista([])])).erro.codigo, CODIGOS_MIDI.DIVISAO_INVALIDA);
    const dado = Uint8Array.from([...cabecalho(0, 1, 480), ...txt('MTrk'), ...u32(5), 0x00, 0x90, 0x80, 0x40, 0x00]);
    assert.equal(lerMidi(dado).erro.codigo, CODIGOS_MIDI.DADO_INVALIDO);
    const status = Uint8Array.from([...cabecalho(0, 1, 480), ...txt('MTrk'), ...u32(2), 0x00, 0xf8]);
    assert.equal(lerMidi(status).erro.codigo, CODIGOS_MIDI.STATUS_INVALIDO);
    assert.equal(lerMidi('texto').erro.codigo, CODIGOS_MIDI.ARQUIVO_INVALIDO);
});

test('tipo 2 e divisão SMPTE ficam em leitura protegida, sem notas convertidas', () => {
    const t2 = ler(smf(2, 480, [pista([[0, on(0, 60, 80)], [10, off(0, 60)]]), pista([[0, on(0, 62, 80)], [10, off(0, 62)]])]));
    assert.equal(t2.classificacao, 'somente-leitura');
    assert.match(t2.explicacao, /formato 2/);
    assert.equal(t2.notas.length, 0);
    assert.equal(t2.pistas[1].eventos.length, 3); // eventos lidos e preservados
    assert.equal(codigos(t2.avisos).includes(CODIGOS_MIDI.SOMENTE_LEITURA), true);
    const r2 = importarNotasMidi(t2, { sampleRate: 48000 });
    assert.equal(r2.ok, false);
    assert.equal(r2.erro.codigo, CODIGOS_NOTAS_MIDI.SOMENTE_LEITURA);

    // 25 fps (-25 = 0xE7), 40 ticks por quadro.
    const smpte = ler(smf(0, 0xe728, [pista([[0, on(0, 60, 80)], [10, off(0, 60)]])]));
    assert.equal(smpte.classificacao, 'somente-leitura');
    assert.deepEqual(smpte.divisao, { tipo: 'smpte', fps: 25, ticksPorQuadro: 40 });
    assert.match(smpte.explicacao, /SMPTE/);
    assert.equal(mapaDoMidi(smpte).ok, false);
    assert.equal(mapaDoMidi(smpte).erro.codigo, CODIGOS_TEMPO_MIDI.DIVISAO_NAO_PPQ);
    assert.equal(importarNotasMidi(smpte, { sampleRate: 48000 }).ok, false);
    assert.equal(lerMidi(smf(0, 0xe700, [pista([])])).erro.codigo, CODIGOS_MIDI.DIVISAO_INVALIDA);
});

// ---------- Limites ----------

test('constantes de limite exportadas e congeladas', () => {
    assert.equal(Object.isFrozen(LIMITES_MIDI), true);
    assert.deepEqual(LIMITES_MIDI, { bytesArquivo: 16 * 1024 * 1024, eventosTotais: 1_000_000, pistas: 256, chunks: 1024, bytesVarint: 4 });
});

test('limites excedidos são recusados antes de alocar', () => {
    const base = smf(0, 480, [pista([[0, on(0, 60, 80)], [10, off(0, 60)]])]);
    assert.equal(lerMidi(base, { limites: { bytesArquivo: base.length - 1 } }).erro.codigo, CODIGOS_MIDI.LIMITE_BYTES);
    assert.equal(lerMidi(base, { limites: { eventosTotais: 2 } }).erro.codigo, CODIGOS_MIDI.LIMITE_EVENTOS);
    assert.equal(lerMidi(smf(1, 480, [pista([]), pista([]), pista([])]), { limites: { pistas: 2 } }).erro.codigo, CODIGOS_MIDI.LIMITE_PISTAS);
    assert.equal(lerMidi(smf(1, 480, [pista([])], txt('XXXX').concat(u32(0)).concat(txt('YYYY'), u32(0))), { limites: { chunks: 2 } }).erro.codigo, CODIGOS_MIDI.LIMITE_CHUNKS);
    // Arquivo gigante: recusado só pelo tamanho, sem tocar no conteúdo.
    const enorme = { length: LIMITES_MIDI.bytesArquivo + 1 };
    Object.setPrototypeOf(enorme, Uint8Array.prototype);
    assert.equal(lerMidi(enorme).erro.codigo, CODIGOS_MIDI.LIMITE_BYTES);
    // Limites só podem ser reduzidos.
    assert.equal(lerMidi(base, { limites: { bytesArquivo: 1e12, eventosTotais: 1e12 } }).ok, true);
});

test('cabeçalho que declara mais pistas que o limite é recusado sem ler chunks', () => {
    const bytes = Uint8Array.from([...txt('MThd'), ...u32(6), 0, 1, 0xff, 0xff, 1, 0xe0]);
    assert.equal(lerMidi(bytes).erro.codigo, CODIGOS_MIDI.LIMITE_PISTAS);
});

test('varint: 4 bytes passam e 5 bytes são recusados', () => {
    const maximo = [0xff, 0xff, 0xff, 0x7f]; // 2^28 - 1
    const ok = Uint8Array.from([...cabecalho(0, 1, 480), ...txt('MTrk'), ...u32(4 + 3 + 4), ...maximo, 0xb0, 1, 2, 0x00, ...fim]);
    assert.equal(ler(ok).pistas[0].eventos[0].tick, 268435455);
    const longo = Uint8Array.from([...cabecalho(0, 1, 480), ...txt('MTrk'), ...u32(9), 0x80, 0x80, 0x80, 0x80, 0x00, 0xb0, 1, 2, 0x00]);
    const r = lerMidi(longo);
    assert.equal(r.erro.codigo, CODIGOS_MIDI.VARINT_LONGO);
    assert.equal(r.erro.caminho, 'pistas[0].eventos[0]');
    // Comprimento de meta/sysex acima do que resta é recusado antes de alocar.
    const sys = Uint8Array.from([...cabecalho(0, 1, 480), ...txt('MTrk'), ...u32(7), 0x00, 0xf0, 0xff, 0xff, 0xff, 0x7f, 0x00]);
    assert.equal(lerMidi(sys).erro.codigo, CODIGOS_MIDI.EVENTO_TRUNCADO);
});

// ---------- Tempo ----------

test('conversão não soma deltas em ponto flutuante: arredonda só o instante absoluto', () => {
    const mapa = criarMapaTempo({ ppq: 480, tempos: [] }).mapa;
    // 1 tick a 44,1 kHz = 45,9375 quadros: 1000 ticks = 45937,5 -> 45938 (1000 × round(1 tick) seria 46000).
    assert.equal(tickParaQuadro(mapa, 1, 44100), 46);
    assert.equal(tickParaQuadro(mapa, 1000, 44100), 45938);
    // Com andamento ímpar e muitas trocas, o resultado coincide com a conta racional exata em BigInt.
    const tempos = [];
    for (let i = 0; i < 200; i += 1) tempos.push({ tick: i * 7, usPorSemiminima: 333333 + i * 1111 });
    const m = criarMapaTempo({ ppq: 480, tempos }).mapa;
    let acum = 0n; // µs × ppq
    for (let i = 0; i < 200; i += 1) acum += BigInt(tempos[i].usPorSemiminima) * 7n;
    const esperado = (2n * acum * 48000n + 480n * 1_000_000n) / (2n * 480n * 1_000_000n);
    assert.equal(tickParaQuadro(m, 200 * 7, 48000), Number(esperado));
});

test('inverso quadro -> tick é exato e ida/volta preserva o tick quando há >= 1 quadro por tick', () => {
    const mapa = criarMapaTempo({ ppq: 480, tempos: [{ tick: 0, usPorSemiminima: 500000 }, { tick: 480, usPorSemiminima: 333333 }, { tick: 1000, usPorSemiminima: 750000 }] }).mapa;
    for (const tick of [0, 1, 239, 479, 480, 481, 999, 1000, 1001, 123456]) {
        const q = tickParaQuadro(mapa, tick, 48000);
        assert.equal(quadroParaTick(mapa, q, 48000), tick, `tick ${tick}`);
    }
    // 1 tick = 50 quadros (120 BPM, 480 PPQ, 48 kHz): quadro 26 -> tick 0,52.
    const simples = criarMapaTempo({ ppq: 480 }).mapa;
    assert.equal(quadroParaTick(simples, 26, 48000), 1);
    assert.equal(quadroParaTick(simples, 26, 48000, { arredondamento: 'floor' }), 0);
    assert.equal(quadroParaTick(simples, 26, 48000, { arredondamento: 'ceil' }), 1);
    assert.equal(quadroParaTick(simples, 24, 48000, { arredondamento: 'round' }), 0);
    assert.equal(quadroParaTick(simples, 150, 48000, { deslocamentoFrames: 50 }), quadroParaTick(simples, 100, 48000));
    assert.equal(tickParaQuadro(simples, 960, 48000, { deslocamentoFrames: 100 }), 48100);
    assert.throws(() => tickParaQuadro(simples, 1, 48000, { deslocamentoFrames: -1000 }), RangeError);
    assert.throws(() => quadroParaTick(simples, 10, 48000, { deslocamentoFrames: 20 }), RangeError);
});

test('mapa: validação, empate no mesmo tick, JSON de ida e volta', () => {
    assert.equal(criarMapaTempo({ ppq: 0 }).erro.codigo, CODIGOS_TEMPO_MIDI.MAPA_INVALIDO);
    assert.equal(criarMapaTempo({ ppq: 480, tempos: [{ tick: 0, usPorSemiminima: 0 }] }).ok, false);
    assert.equal(criarMapaTempo({ ppq: 480, tempos: [{ tick: -1, usPorSemiminima: 5 }] }).ok, false);
    const r = criarMapaTempo({ ppq: 96, tempos: [{ tick: 0, usPorSemiminima: 400000 }, { tick: 0, usPorSemiminima: 600000 }], compassos: [{ tick: 96, numerador: 6, denominador: 8 }] });
    assert.equal(r.mapa.tempos[0].usPorSemiminima, 600000);
    assert.equal(codigos(r.avisos)[0], CODIGOS_TEMPO_MIDI.TEMPO_CONFLITANTE);
    const json = JSON.parse(JSON.stringify(mapaParaJson(r.mapa)));
    const volta = criarMapaTempo(json).mapa;
    assert.equal(tickParaQuadro(volta, 5000, 48000), tickParaQuadro(r.mapa, 5000, 48000));
    assert.throws(() => tickParaQuadro(r.mapa, 1.5, 48000), RangeError);
    assert.throws(() => tickParaQuadro(r.mapa, 1, 0), RangeError);
});

// ---------- Base64 ----------

test('base64 próprio bate com Buffer e rejeita texto inválido', () => {
    for (const tamanho of [0, 1, 2, 3, 4, 5, 100, 20000]) {
        const bytes = Uint8Array.from({ length: tamanho }, (_, i) => (i * 37 + 11) & 255);
        const texto = bytesParaBase64(bytes);
        assert.equal(texto, Buffer.from(bytes).toString('base64'));
        assert.deepEqual([...base64ParaBytes(texto)], [...bytes]);
    }
    assert.throws(() => base64ParaBytes('abc'), RangeError);
    assert.throws(() => base64ParaBytes('ab$d'), RangeError);
    assert.throws(() => base64ParaBytes('a=bc'), RangeError);
});

// ---------- Fixture piano.mid ----------

test('piano.mid do fixture bate com as notas e o pedal de cena.json a 48 kHz', () => {
    const bytes = new Uint8Array(readFileSync(new URL('./fixtures/instrumentos/piano.mid', import.meta.url)));
    const cena = JSON.parse(readFileSync(new URL('./fixtures/instrumentos/cena.json', import.meta.url), 'utf8'));
    const esperado = cena.variantes['seca-48000'].stems.piano;
    const r = ler(bytes);
    assert.equal(r.formato, 0);
    assert.deepEqual(r.divisao, { tipo: 'ppq', ppq: cena.midi['piano.mid'].ppq });
    assert.deepEqual(r.avisos, []);
    const imp = importarNotasMidi(r, { sampleRate: 48000 });
    assert.equal(imp.ok, true);
    const chave = (n) => `${n.startFrame}:${n.pitch}`;
    const obtido = imp.notas.map(({ startFrame, durationFrames, pitch, velocity, channel }) => ({ startFrame, durationFrames, pitch, velocity, channel }))
        .sort((a, b) => a.startFrame - b.startFrame || a.pitch - b.pitch);
    const ref = esperado.notas.map(({ startFrame, durationFrames, pitch, velocity, channel }) => ({ startFrame, durationFrames, pitch, velocity, channel }))
        .sort((a, b) => a.startFrame - b.startFrame || a.pitch - b.pitch);
    assert.equal(obtido.length, ref.length);
    assert.deepEqual(obtido.map(chave), ref.map(chave));
    assert.deepEqual(obtido, ref);
    assert.deepEqual(imp.controles.map((c) => [c.controller, c.frame, c.value]), esperado.controles.map((c) => [c.controller, c.frame, c.value]));
    assert.equal(imp.resumo.pedal, 16);
    assert.deepEqual(tempoEm(mapaDoMidi(r).mapa, 0), { tick: 0, usPorSemiminima: 500000, bpm: 120 });
    assert.deepEqual(compassoEm(mapaDoMidi(r).mapa, 0), { tick: 0, numerador: 4, denominador: 4 });
});

// ---------- Partitura ----------

test('criarPartituraDeMidi gera partitura válida com midiOrigin recuperável', () => {
    const bytes = smf(0, 480, [pista([[0, tempo(400000)], [0, cc(0, 64, 127)], [480, on(0, 60, 90)], [480, off(0, 60)]])]);
    const r = ler(bytes);
    const p = criarPartituraDeMidi(r, { id: 'par-midi', sampleRate: 48000, sourceTakeId: undefined });
    assert.equal(p.ok, true);
    assert.equal(p.partitura.origin, 'manual');
    assert.equal('sourceTakeId' in p.partitura, false);
    assert.deepEqual([...base64ParaBytes(p.partitura.midiOrigin.bytesBase64)], [...bytes]);
    assert.deepEqual(p.partitura.midiOrigin.division, { tipo: 'ppq', ppq: 480 });
    assert.equal(p.partitura.midiOrigin.tempoMap.tempos[0].usPorSemiminima, 400000);
    const problemas = validarDadosInstrumentos({ groups: [], takes: [], scores: [p.partitura], recipes: [] });
    assert.deepEqual(problemas, []);
    assert.equal(importarNotasMidi(r, { sampleRate: -1 }).erro.codigo, CODIGOS_NOTAS_MIDI.TAXA_INVALIDA);
    assert.equal(importarNotasMidi(r, { sampleRate: 48000, deslocamentoFrames: -10 }).erro.codigo, CODIGOS_NOTAS_MIDI.CONVERSAO_INVALIDA);
});
