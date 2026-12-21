import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { projetoExemplo } from './instrumentos-exemplos.mjs';
import { lerMidi } from '../studio/instrumentos/midi.mjs';
import { importarNotasMidi } from '../studio/instrumentos/notas.mjs';
import { quadroParaTick, criarMapaTempo, tickParaQuadro } from '../studio/instrumentos/tempo-midi.mjs';
import { CODIGOS_EXPORTACAO_MIDI, exportarMidi, exportarMidiDoDocumento } from '../studio/instrumentos/midi-exportar.mjs';
import {
    CODIGOS_REVISAO,
    aplicarComandoExtensaoInstrumentos,
    criarPartituraVazia,
    importarMidi,
} from '../studio/instrumentos/revisoes.mjs';
import { lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';

// ---------- Helper de bytes ----------
const vlq = (v) => { const o = [v & 0x7f]; let r = v >>> 7; while (r > 0) { o.unshift((r & 0x7f) | 0x80); r >>>= 7; } return o; };
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const txt = (s) => [...s].map((c) => c.charCodeAt(0));
const tempo = (us) => [0xff, 0x51, 0x03, (us >> 16) & 255, (us >> 8) & 255, us & 255];
const on = (c, p, v) => [0x90 | c, p, v];
const off = (c, p) => [0x80 | c, p, 64];
const cc = (c, n, v) => [0xb0 | c, n, v];
const bend = (c, v) => [0xe0 | c, v & 127, (v >> 7) & 127];
const pista = (eventos) => { const b = []; for (const [d, e] of eventos) b.push(...vlq(d), ...e); b.push(0, 0xff, 0x2f, 0); return [...txt('MTrk'), ...u32(b.length), ...b]; };
const smf = (formato, ppq, pistas) => Uint8Array.from([...txt('MThd'), ...u32(6), 0, formato, 0, pistas.length, ppq >> 8, ppq & 255, ...pistas.flat()]);

const doc = () => projetoExemplo();
const partituraDe = (documento, id) => lerExtensaoInstrumentos(documento).dados.scores.find((p) => p.id === id);
const congelar = (o) => { if (o && typeof o === 'object') { Object.freeze(o); Object.values(o).forEach(congelar); } return o; };
const reler = (bytes) => { const r = lerMidi(bytes); assert.equal(r.ok, true, JSON.stringify(r.erro)); return r; };

/** MIDI de exemplo: andamento variável, compasso 3/4, nome, sysex, notas, CC64, bend, programa. */
function midiExemplo() {
    return smf(1, 480, [
        pista([[0, tempo(500000)], [0, [0xff, 0x58, 4, 3, 2, 24, 8]], [0, [0xff, 0x03, 4, ...txt('Cond')]], [960, tempo(400000)]]),
        pista([
            [0, [0xff, 0x03, 5, ...txt('Piano')]], [0, [0xf0, 3, 0x7e, 0x09, 0xf7]], [0, [0xc0, 5]],
            [480, cc(0, 64, 127)], [0, on(0, 60, 90)], [0, on(0, 64, 80)], [0, bend(0, 8192)], [240, bend(0, 12000)],
            [240, off(0, 60)], [480, off(0, 64)], [0, cc(0, 64, 0)], [480, on(1, 72, 100)], [500, off(1, 72)],
        ]),
    ]);
}

// ---------- Importar ----------

test('importar cria partitura manual com midiOrigin e gera comandos reversíveis', () => {
    const d0 = congelar(doc());
    const r = importarMidi(d0, midiExemplo(), { id: 'par-midi', ancora: 'tick-zero' });
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    assert.equal(r.scoreId, 'par-midi');
    const p = partituraDe(r.documento, 'par-midi');
    assert.equal(p.origin, 'manual');
    assert.equal(p.revision, 1);
    assert.equal(p.notes.length, 3);
    assert.equal(p.midiOrigin.anchorFrames, 0);
    assert.equal(p.midiOrigin.division.ppq, 480);
    assert.equal(p.midiOrigin.tempoMap.tempos.length, 2);
    assert.equal(r.resumo.preservados.sysex, 1);
    // Desfazer / refazer pelo comando de extensão.
    const desfeito = aplicarComandoExtensaoInstrumentos(r.documento, r.inversa);
    assert.equal(desfeito.ok, true);
    assert.equal(lerExtensaoInstrumentos(desfeito.documento).estado, 'ausente');
    const refeito = aplicarComandoExtensaoInstrumentos(desfeito.documento, r.direta);
    assert.deepEqual(partituraDe(refeito.documento, 'par-midi'), p);
});

test('importar ancora a primeira nota num quadro escolhido e omite o que fica antes de 0', () => {
    const d = doc();
    const bytes = smf(0, 480, [pista([[0, cc(0, 64, 127)], [960, on(0, 60, 90)], [480, off(0, 60)]])]);
    const r = importarMidi(d, bytes, { id: 'a', quadroAncora: 10000 });
    assert.equal(r.ok, true);
    assert.equal(r.deslocamentoFrames, 10000 - 48000);
    const p = partituraDe(r.documento, 'a');
    assert.equal(p.notes[0].startFrame, 10000);
    assert.equal(p.notes[0].durationFrames, 24000);
    assert.equal(p.controls.length, 0); // CC no tick 0 caiu em -38000
    assert.equal(r.avisos.some((a) => a.codigo === 'ITEM_ANTES_DA_ORIGEM'), true);
    // Tick zero: nada é omitido e a nota fica em 48000 + âncora.
    const z = importarMidi(d, bytes, { id: 'z', ancora: 'tick-zero', quadroAncora: 100 });
    assert.equal(partituraDe(z.documento, 'z').notes[0].startFrame, 48100);
    assert.equal(partituraDe(z.documento, 'z').controls[0].frame, 100);
});

test('importar recusa MIDI inválido, em leitura protegida, ID repetido e opções ruins', () => {
    const d = doc();
    assert.equal(importarMidi(d, midiExemplo().slice(0, 30)).erro.codigo, CODIGOS_REVISAO.MIDI_INVALIDO);
    const t2 = smf(2, 480, [pista([[0, on(0, 60, 90)], [10, off(0, 60)]])]);
    assert.equal(importarMidi(d, t2).erro.codigo, CODIGOS_REVISAO.SOMENTE_LEITURA);
    const ok = importarMidi(d, midiExemplo(), { id: 'x' });
    assert.equal(importarMidi(ok.documento, midiExemplo(), { id: 'x' }).erro.codigo, CODIGOS_REVISAO.ID_EXISTENTE);
    assert.equal(importarMidi(d, midiExemplo(), { ancora: 'meio' }).erro.codigo, CODIGOS_REVISAO.OPCAO_INVALIDA);
    assert.equal(importarMidi(d, midiExemplo(), { quadroAncora: -1 }).erro.codigo, CODIGOS_REVISAO.OPCAO_INVALIDA);
});

test('criar partitura manual vazia e exportá-la gera um arquivo SMF válido', () => {
    const r = criarPartituraVazia(doc(), { id: 'vazia' });
    assert.equal(r.ok, true);
    const p = partituraDe(r.documento, 'vazia');
    assert.deepEqual([p.origin, p.notes, p.controls, p.midiOrigin], ['manual', [], [], undefined]);
    const e = exportarMidiDoDocumento(r.documento, 'vazia', { bpm: 90 });
    assert.equal(e.ok, true);
    const m = reler(e.bytes);
    assert.equal(m.formato, 1);
    assert.equal(m.pistas.length, 2);
    assert.equal(m.notas.length, 0);
    assert.deepEqual(m.avisos, []);
    assert.equal(exportarMidiDoDocumento(r.documento, 'nada').ok, false);
});

// ---------- Round-trip ----------

/** Compara ataques em ticks (em ordem) e controles. */
function resumoTicks(partitura, mapaJson, sampleRate, origem) {
    const mapa = criarMapaTempo(mapaJson).mapa;
    const tk = (f) => quadroParaTick(mapa, f, sampleRate, { deslocamentoFrames: origem });
    return {
        notas: partitura.notes.map((n) => [tk(n.startFrame), tk(n.startFrame + n.durationFrames), n.pitch, n.velocity, n.channel]).sort((a, b) => a[0] - b[0] || a[2] - b[2]),
        controles: partitura.controls.map((c) => [tk(c.frame), c.type, c.channel, c.controller ?? null, c.value]).sort((a, b) => a[0] - b[0] || String(a[1]).localeCompare(String(b[1])) || (a[3] ?? 0) - (b[3] ?? 0)),
    };
}

test('round-trip com mapa original: ataques idênticos, controles e eventos preservados', () => {
    const original = midiExemplo();
    const r = importarMidi(doc(), original, { id: 'p', ancora: 'tick-zero', quadroAncora: 5000 });
    const p = partituraDe(r.documento, 'p');
    const e = exportarMidi(p, { mapa: 'original' });
    assert.equal(e.ok, true, JSON.stringify(e.erro));
    assert.deepEqual(e.simplificacoes, []);
    const m = reler(e.bytes);
    // Preservados: nome, sysex (nome do condutor é regenerado só como mapa; ver desvio) no arquivo exportado.
    const eventos = m.pistas.flatMap((x) => x.eventos);
    assert.equal(eventos.some((x) => x.tipo === 'sysex' && [...x.dados].join() === '126,9,247'), true);
    assert.equal(eventos.some((x) => x.tipo === 'meta' && x.tipoMeta === 3 && new TextDecoder().decode(x.dados) === 'Piano'), true);
    // Reimporta com a mesma âncora do tick 0 e compara quadro a quadro.
    const r2 = importarMidi(doc(), e.bytes, { id: 'q', ancora: 'tick-zero', quadroAncora: p.midiOrigin.anchorFrames });
    const q = partituraDe(r2.documento, 'q');
    const chave = (a) => JSON.stringify([a.startFrame, a.durationFrames, a.pitch, a.velocity, a.channel]);
    assert.deepEqual(q.notes.map(chave).sort(), p.notes.map(chave).sort());
    const ck = (c) => JSON.stringify([c.frame, c.type, c.channel, c.controller ?? null, c.value]);
    assert.deepEqual(q.controls.map(ck).sort(), p.controls.map(ck).sort());
    assert.deepEqual(q.controls.filter((c) => c.type === 'programa').map((c) => c.value), [5]);
    assert.equal(q.controls.some((c) => c.type === 'controle' && c.controller === 64 && c.value === 127), true);
    assert.equal(q.controls.some((c) => c.type === 'pitch-bend' && c.value === 12000 - 8192), true);
    assert.equal(e.tempoMap.tempos[1].usPorSemiminima, 400000);
});

test('round-trip em outro PPQ e mapa diferente conserva ataques até um tick e não toca o documento', () => {
    const r = importarMidi(doc(), midiExemplo(), { id: 'p', ancora: 'tick-zero' });
    const antes = JSON.stringify(r.documento);
    const p = congelar(structuredClone(partituraDe(r.documento, 'p')));
    for (const opcoes of [{ mapa: 'original', ppq: 960 }, { mapa: 'constante', bpm: 100, ppq: 480, simplificar: true }, { mapa: 'constante', bpm: 137, ppq: 96, simplificar: true, formato: 0 }]) {
        const e = exportarMidi(p, opcoes);
        assert.equal(e.ok, true, JSON.stringify(e.erro));
        const m = reler(e.bytes);
        assert.equal(m.formato, opcoes.formato ?? 1);
        assert.equal(m.divisao.ppq, opcoes.ppq);
        // Reimportando com o mapa do arquivo gerado, cada ataque cai a no máximo 1 tick do original.
        const imp = importarNotasMidi(m, { sampleRate: 48000 });
        const mapa = criarMapaTempo(e.tempoMap).mapa;
        const tick = (f) => quadroParaTick(mapa, f, 48000);
        const esperado = p.notes.map((n) => [tick(n.startFrame), n.pitch]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        const obtido = m.notas.map((n) => [n.tickInicio, n.altura]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        assert.equal(obtido.length, esperado.length);
        obtido.forEach((o, i) => { assert.ok(Math.abs(o[0] - esperado[i][0]) <= 1); assert.equal(o[1], esperado[i][1]); });
        assert.equal(imp.controles.length, p.controls.length);
        // Pedal/programa/bend do arquivo = os da partitura (valores).
        assert.deepEqual(imp.controles.map((c) => c.value).sort((a, b) => a - b), p.controls.map((c) => c.value).sort((a, b) => a - b));
    }
    // Mudar o mapa de exportação não desloca nada no documento.
    assert.equal(JSON.stringify(r.documento), antes);
});

test('mapa de exportação diferente muda os ticks escritos, não os quadros do áudio', () => {
    const p = congelar({ id: 'p', revision: 1, sampleRate: 48000, origin: 'manual', notes: [{ id: 'n', startFrame: 48000, durationFrames: 24000, pitch: 60, velocity: 90, channel: 0, origin: 'manual' }], controls: [] });
    const a = reler(exportarMidi(p, { mapa: 'constante', bpm: 120 }).bytes);
    const b = reler(exportarMidi(p, { mapa: 'constante', bpm: 60 }).bytes);
    assert.deepEqual([a.notas[0].tickInicio, a.notas[0].tickFim], [960, 1440]);
    assert.deepEqual([b.notas[0].tickInicio, b.notas[0].tickFim], [480, 720]);
    // Ambos, lidos com seus próprios mapas, colocam a nota nos mesmos quadros.
    for (const m of [a, b]) {
        const r = importarNotasMidi(m, { sampleRate: 48000 });
        assert.deepEqual([r.notas[0].startFrame, r.notas[0].durationFrames], [48000, 24000]);
    }
    assert.equal(p.notes[0].startFrame, 48000);
});

test('piano.mid do fixture faz round-trip (mapa original e constante) com os mesmos quadros', () => {
    const bytes = new Uint8Array(readFileSync(new URL('./fixtures/instrumentos/piano.mid', import.meta.url)));
    const r = importarMidi(doc(), bytes, { id: 'piano', ancora: 'tick-zero' });
    assert.equal(r.ok, true);
    const p = partituraDe(r.documento, 'piano');
    assert.equal(p.notes.length, 48);
    for (const opcoes of [{ mapa: 'original' }, { mapa: 'constante', bpm: 120, simplificar: true }]) {
        const e = exportarMidi(p, opcoes);
        assert.equal(e.ok, true, JSON.stringify(e.erro));
        const q = partituraDe(importarMidi(doc(), e.bytes, { id: 'q', ancora: 'tick-zero' }).documento, 'q');
        const chave = (n) => JSON.stringify([n.startFrame, n.durationFrames, n.pitch, n.velocity, n.channel]);
        assert.deepEqual(q.notes.map(chave).sort(), p.notes.map(chave).sort());
        assert.deepEqual(q.controls.map((c) => [c.frame, c.controller, c.value]).sort((x, y) => x[0] - y[0] || x[1] - y[1]), p.controls.map((c) => [c.frame, c.controller, c.value]).sort((x, y) => x[0] - y[0] || x[1] - y[1]));
    }
    // O mapa original reescalado para outro PPQ também preserva os quadros.
    const e = exportarMidi(p, { mapa: 'original', ppq: 960 });
    const q = importarNotasMidi(reler(e.bytes), { sampleRate: 48000 });
    assert.deepEqual(q.notas.map((n) => n.startFrame).sort((x, y) => x - y), p.notes.map((n) => n.startFrame).sort((x, y) => x - y));
});

// ---------- Bloqueio vs simplificar ----------

test('mapa constante bloqueia eventos preservados; simplificar os omite e lista', () => {
    const r = importarMidi(doc(), midiExemplo(), { id: 'p' });
    const p = partituraDe(r.documento, 'p');
    const copia = JSON.stringify(p);
    const bloqueado = exportarMidi(p, { mapa: 'constante' });
    assert.equal(bloqueado.ok, false);
    assert.equal(bloqueado.erro.codigo, CODIGOS_EXPORTACAO_MIDI.EXPORTACAO_BLOQUEADA);
    assert.equal(bloqueado.bytes, undefined);
    const tipos = bloqueado.bloqueios.map((b) => b.codigo);
    assert.deepEqual([...new Set(tipos)], [CODIGOS_EXPORTACAO_MIDI.EVENTO_PRESERVADO_FORA_DO_MAPA]);
    assert.ok(bloqueado.bloqueios.length >= 2); // sysex e nome de pista
    const aceito = exportarMidi(p, { mapa: 'constante', simplificar: true });
    assert.equal(aceito.ok, true);
    assert.equal(aceito.simplificacoes.length, bloqueado.bloqueios.length);
    assert.equal(aceito.simplificacoes.every((s) => s.acao === 'omitido'), true);
    assert.equal(reler(aceito.bytes).pistas.flatMap((x) => x.eventos).some((e) => e.tipo === 'sysex'), false);
    assert.equal(JSON.stringify(p), copia); // a partitura nunca é mutada
});

test('nota curta demais, aninhada na mesma altura e antes da origem bloqueiam; simplificar ajusta', () => {
    const nota = (id, s, d, extra = {}) => ({ id, startFrame: s, durationFrames: d, pitch: 60, velocity: 90, channel: 0, origin: 'manual', ...extra });
    const p = congelar({
        id: 'p', revision: 1, sampleRate: 48000, origin: 'manual',
        notes: [nota('longa', 0, 48000), nota('dentro', 12000, 12000), nota('curta', 60000, 5, { pitch: 61 }), nota('antes', 100, 100, { pitch: 62 })],
        controls: [],
    });
    const b = exportarMidi(p, { mapa: 'constante', origemFrames: 1000 });
    assert.equal(b.ok, false);
    assert.deepEqual(b.bloqueios.map((x) => x.codigo).sort(), [
        CODIGOS_EXPORTACAO_MIDI.ITEM_ANTES_DA_ORIGEM, CODIGOS_EXPORTACAO_MIDI.ITEM_ANTES_DA_ORIGEM,
        CODIGOS_EXPORTACAO_MIDI.NOTA_CURTA_DEMAIS,
    ].sort());
    // Sem origem forçada: só a curta e a aninhada.
    const b2 = exportarMidi(p, { mapa: 'constante' });
    assert.deepEqual(b2.bloqueios.map((x) => x.codigo).sort(), [CODIGOS_EXPORTACAO_MIDI.NOTA_CURTA_DEMAIS, CODIGOS_EXPORTACAO_MIDI.NOTA_SOBREPOSTA_AMBIGUA]);
    const ok = exportarMidi(p, { mapa: 'constante', simplificar: true });
    assert.equal(ok.ok, true);
    assert.equal(ok.simplificacoes.length, 2);
    const m = reler(ok.bytes);
    const longa = m.notas.find((n) => n.altura === 60 && n.tickInicio === 0);
    assert.equal(longa.tickFim, 240); // encurtada até o início da aninhada (12000 quadros = 240 ticks)
    assert.equal(m.notas.find((n) => n.altura === 61).tickFim - m.notas.find((n) => n.altura === 61).tickInicio, 1);
    assert.equal(m.notas.length, 4);
});

test('falhas sem simplificação possível recusam sempre', () => {
    const p = { id: 'p', revision: 1, sampleRate: 48000, notes: [], controls: [] };
    assert.equal(exportarMidi(p, { mapa: 'original', simplificar: true }).erro.codigo, CODIGOS_EXPORTACAO_MIDI.MAPA_ORIGINAL_AUSENTE);
    assert.equal(exportarMidi(p, { ppq: 0 }).erro.codigo, CODIGOS_EXPORTACAO_MIDI.OPCAO_INVALIDA);
    assert.equal(exportarMidi(p, { bpm: -1 }).erro.codigo, CODIGOS_EXPORTACAO_MIDI.OPCAO_INVALIDA);
    assert.equal(exportarMidi(p, { compasso: { numerador: 4, denominador: 3 } }).erro.codigo, CODIGOS_EXPORTACAO_MIDI.OPCAO_INVALIDA);
    assert.equal(exportarMidi(p, { formato: 2 }).erro.codigo, CODIGOS_EXPORTACAO_MIDI.OPCAO_INVALIDA);
    const longe = { ...p, notes: [{ id: 'n', startFrame: 2 ** 50, durationFrames: 10, pitch: 60, velocity: 90, channel: 0, origin: 'manual' }] };
    assert.equal(exportarMidi(longe, { mapa: 'constante' }).erro.codigo, CODIGOS_EXPORTACAO_MIDI.TICK_EXCEDE);
});

// ---------- Avisos de bend ----------

test('curva de bend sem faixa avisa; com RPN 0 definido não avisa; canal compartilhado avisa', () => {
    const base = { id: 'p', revision: 1, sampleRate: 48000, origin: 'manual' };
    const nota = (id, s, d, pitch) => ({ id, startFrame: s, durationFrames: d, pitch, velocity: 90, channel: 2, origin: 'manual' });
    const curva = [{ id: 'b1', type: 'pitch-bend', frame: 0, channel: 2, value: 0 }, { id: 'b2', type: 'pitch-bend', frame: 24000, channel: 2, value: 4000 }];
    const sem = exportarMidi({ ...base, notes: [nota('a', 0, 48000, 60), nota('b', 10000, 20000, 64)], controls: curva });
    assert.equal(sem.ok, true);
    assert.deepEqual(sem.avisos.map((a) => a.codigo), [CODIGOS_EXPORTACAO_MIDI.BEND_SEM_FAIXA, CODIGOS_EXPORTACAO_MIDI.BEND_AFETA_CANAL]);
    assert.match(sem.avisos[0].mensagem, /não é presumida/);
    const rpn = [
        { id: 'r1', type: 'controle', controller: 101, frame: 0, channel: 2, value: 0 },
        { id: 'r2', type: 'controle', controller: 100, frame: 0, channel: 2, value: 0 },
        { id: 'r3', type: 'controle', controller: 6, frame: 0, channel: 2, value: 12 },
    ];
    const com = exportarMidi({ ...base, notes: [nota('a', 0, 48000, 60)], controls: [...rpn, ...curva] });
    assert.deepEqual(com.avisos, []);
    const bytes = reler(com.bytes);
    assert.equal(bytes.pistas[1].eventos.some((e) => e.tipo === 'pitch-bend' && e.valor === 8192 + 4000), true);
    // Ordem no mesmo tick: controles antes do note-on, note-off antes do note-on seguinte.
    const seq = reler(exportarMidi({ ...base, notes: [nota('a', 0, 24000, 60), nota('b', 24000, 24000, 60)], controls: [] }).bytes).pistas[1].eventos.map((e) => e.tipo);
    assert.deepEqual(seq.slice(0, 5), ['note-on', 'note-off', 'note-on', 'note-off', 'meta']);
});

test('tick <-> quadro: o exportador usa o mesmo mapa e arredondamento da importação', () => {
    const mapa = criarMapaTempo({ ppq: 480 }).mapa;
    for (const t of [0, 1, 7, 333, 100000]) assert.equal(quadroParaTick(mapa, tickParaQuadro(mapa, t, 48000), 48000), t);
});
