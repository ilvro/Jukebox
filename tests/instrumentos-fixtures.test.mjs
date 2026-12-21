import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    BPM, CAUDA_SEGUNDOS, SEED, VARIANTES, criarPartitura, escreverMidiDoStem, gerarArquivosDaVariante, mulberry32, sha256,
} from '../scripts/gerar-fixtures-instrumentos.mjs';

const dirFixtures = new URL('./fixtures/instrumentos/', import.meta.url);
const cena = JSON.parse(readFileSync(new URL('cena.json', dirFixtures), 'utf8'));
const readme = readFileSync(new URL('README.md', dirFixtures), 'utf8');

const CANAIS_ESPERADOS = { baixo: 1, piano: 2, 'linha-vibrato': 1, bateria: 1, ambiente: 2, sobreposicao: 1, soma: 2 };

/** Notas de uma variante do JSON versionado, resolvendo `notasDe` com o deslocamento da própria variante. */
function notasVersionadas(id) {
    const v = cena.variantes[id];
    if (v.stems) return v.stems;
    const base = cena.variantes[v.notasDe].stems;
    return Object.fromEntries(Object.entries(base).map(([s, d]) => [s, {
        notas: d.notas.map((n) => ({ ...n, startFrame: n.startFrame + v.offsetFrames })),
        controles: d.controles.map((c) => ({ ...c, frame: c.frame + v.offsetFrames })),
    }]));
}

const memo = new Map();
function gerar(id) {
    if (!memo.has(id)) memo.set(id, gerarArquivosDaVariante(VARIANTES.find((v) => v.id === id)));
    return memo.get(id);
}

/** Cabeçalho WAV, quadros por canal e pico PCM sem varrer em JS mais que o necessário. */
function inspecionarWav(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const canais = v.getUint16(22, true);
    const taxa = v.getUint32(24, true);
    const dados = v.getUint32(40, true);
    let pico = 0;
    for (let o = 44; o < bytes.byteLength; o += 2) pico = Math.max(pico, Math.abs(v.getInt16(o, true)));
    return { canais, taxa, quadros: dados / (canais * 2), pico };
}

function verificarVariante(id) {
    const meta = cena.variantes[id];
    const { arquivos } = gerar(id);
    assert.deepEqual(arquivos.map((a) => a.nome.replace('.wav', '')), Object.keys(CANAIS_ESPERADOS), id);
    for (const a of arquivos) {
        const esperado = meta.arquivos[a.nome];
        assert.ok(esperado, `${id}/${a.nome} no inventário`);
        assert.equal(sha256(a.bytes), esperado.sha256, `${id}/${a.nome}: hash`);
        assert.ok(readme.includes(esperado.sha256), `${id}/${a.nome}: hash no README`);
        const w = inspecionarWav(a.bytes);
        assert.equal(w.canais, CANAIS_ESPERADOS[a.nome.replace('.wav', '')], `${id}/${a.nome}: canais`);
        assert.equal(w.canais, esperado.canais);
        assert.equal(w.taxa, meta.sampleRate);
        assert.equal(w.quadros, meta.quadros, `${id}/${a.nome}: quadros`);
        assert.ok(w.pico < 32767, `${id}/${a.nome}: sem clipping (pico ${w.pico})`);
    }
}

test('PRNG mulberry32 é determinístico e a seed está registrada', () => {
    const a = mulberry32(SEED);
    const b = mulberry32(SEED);
    const xs = Array.from({ length: 5 }, () => a());
    assert.deepEqual(xs, Array.from({ length: 5 }, () => b()));
    assert.ok(xs.every((x) => x >= 0 && x < 1));
    assert.notDeepEqual(xs, Array.from({ length: 5 }, ((c) => () => c())(mulberry32(SEED + 1))));
    assert.equal(cena.seed, SEED);
    assert.equal(cena.bpm, BPM);
});

test('comprimentos das variantes: 768.000, 705.600, 792.000 e 960.000 quadros', () => {
    const quadros = Object.fromEntries(VARIANTES.map((v) => [v.id, v.quadros]));
    assert.deepEqual(quadros, { 'seca-48000': 768000, 'seca-44100': 705600, 'silencio-48000': 792000, 'cauda-48000': 960000 });
    assert.equal(768000 + CAUDA_SEGUNDOS * 48000, 960000);
    for (const v of VARIANTES) assert.equal(cena.variantes[v.id].quadros, v.quadros);
});

test('notas geradas batem com o JSON versionado em todas as variantes', () => {
    for (const v of VARIANTES) {
        const p = criarPartitura(v.sampleRate, v.offsetFrames);
        assert.equal(p.quadros, v.id === 'cauda-48000' ? 768000 : v.quadros);
        const esperado = notasVersionadas(v.id);
        assert.deepEqual(p.stems.map((s) => s.id), Object.keys(esperado), v.id);
        for (const s of p.stems) {
            assert.deepEqual(s.notas, esperado[s.id].notas, `${v.id}/${s.id}: notas`);
            assert.deepEqual(s.controles, esperado[s.id].controles, `${v.id}/${s.id}: controles`);
        }
    }
});

test('contrato das notas: inteiros em quadros, altura 0-127, velocidade 1-127, canal 0-15, dentro da cena', () => {
    for (const v of VARIANTES) {
        const p = criarPartitura(v.sampleRate, v.offsetFrames);
        for (const s of p.stems) {
            assert.ok(s.notas.length > 0);
            for (const n of s.notas) {
                for (const k of ['startFrame', 'durationFrames', 'pitch', 'velocity', 'channel']) assert.ok(Number.isInteger(n[k]), `${n.id}.${k}`);
                assert.ok(n.pitch >= 0 && n.pitch <= 127 && n.velocity >= 1 && n.velocity <= 127 && n.channel >= 0 && n.channel <= 15 && n.durationFrames > 0, n.id);
                assert.ok(n.startFrame >= v.offsetFrames && n.startFrame + n.durationFrames <= p.quadros, `${v.id}/${n.id} dentro da cena`);
            }
        }
    }
    const a = criarPartitura(48000);
    const piano = a.stems.find((s) => s.id === 'piano');
    assert.equal(piano.controles.length, 16); // pedal desce/sobe em 8 compassos
    assert.deepEqual(piano.controles[0], { type: 'cc', controller: 64, frame: 0, value: 127 });
    const b = criarPartitura(44100);
    assert.equal(b.stems[0].notas[0].durationFrames, 33075); // 1,5 batida a 44,1 kHz
    assert.equal(a.stems[0].notas[0].durationFrames, 36000);
});

test('sobreposição difícil tem duas vozes em canais distintos, inclusive em uníssono', () => {
    const s = criarPartitura(48000).stems.find((x) => x.id === 'sobreposicao');
    const [a, b] = [4, 5].map((c) => s.notas.filter((n) => n.channel === c));
    assert.equal(a.length, 4);
    assert.equal(b.length, 4);
    assert.ok(a.some((n) => b.some((m) => m.pitch === n.pitch && m.startFrame < n.startFrame + n.durationFrames && n.startFrame < m.startFrame + m.durationFrames)));
});

test('seca 48 kHz: 768.000 quadros, canais por stem e hashes do inventário', () => {
    verificarVariante('seca-48000');
});

test('seca 44,1 kHz: 705.600 quadros e hashes do inventário', () => {
    verificarVariante('seca-44100');
});

// Silêncio inicial e cauda custam ~1-1,5 s cada; rodar com INSTRUMENTOS_FIXTURES_COMPLETO=1.
const completo = { skip: process.env.INSTRUMENTOS_FIXTURES_COMPLETO ? false : 'defina INSTRUMENTOS_FIXTURES_COMPLETO=1' };
test('silêncio inicial: 792.000 quadros e hashes do inventário', completo, () => {
    verificarVariante('silencio-48000');
    const soma = gerar('silencio-48000').arquivos.find((a) => a.nome === 'soma.wav').bytes;
    const v = new DataView(soma.buffer, soma.byteOffset);
    for (let o = 44; o < 44 + 24000 * 4; o += 2) assert.equal(v.getInt16(o, true), 0);
});
test('cauda longa: 960.000 quadros e hashes do inventário', completo, () => {
    verificarVariante('cauda-48000');
});

test('piano.mid versionado coincide com o escritor SMF e a partitura', () => {
    const bytes = new Uint8Array(readFileSync(new URL('piano.mid', dirFixtures)));
    const gerado = escreverMidiDoStem(criarPartitura(48000), 'piano');
    assert.deepEqual(bytes, gerado);
    assert.equal(sha256(bytes), cena.midi['piano.mid'].sha256);
    assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'MThd');
    assert.equal(new DataView(bytes.buffer).getUint16(12, false), 480);
});

test('README do inventário cita a seed, o comando e os arquivos', () => {
    assert.ok(readme.includes(String(SEED)));
    assert.ok(readme.includes('node scripts/gerar-fixtures-instrumentos.mjs'));
    for (const v of VARIANTES) assert.ok(readme.includes(v.id), v.id);
});
