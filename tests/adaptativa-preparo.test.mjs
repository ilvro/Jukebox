import test from 'node:test';
import assert from 'node:assert/strict';

import { criarPreparador } from '../adaptativa/preparo.js';
import { chaveCache } from '../adaptativa/recursos.mjs';

const MiB = 1024 * 1024;
const FRAMES = 1000;
const canal = (/** @type {string} */ id, /** @type {any} */ extra = {}) => ({ layerId: id, hash: `h-${id}`, sampleRate: 48000, channelCount: 2, frames: FRAMES, bytesComprimidos: 1000, ...extra });
const reserva = (/** @type {any} */ extra = {}) => ({ hash: 'h-reserva', sampleRate: 48000, channelCount: 2, frames: FRAMES, bytesComprimidos: 1000, ...extra });
const pedido = (/** @type {any} */ extra = {}) => ({ dono: 'A', sampleRateContexto: 48000, canais: [canal('a'), canal('b')], reserva: reserva(), ativo: null, ...extra });
const pcm = (/** @type {number} */ n = FRAMES, ch = 2) => ({ canais: Array.from({ length: ch }, () => new Float32Array(n)) });
const tick = () => new Promise((r) => setImmediate(r));

/** Decodificador controlável: cada chamada fica pendente até resolver/rejeitar manualmente. */
function falso() {
    /** @type {Array<{ hash: string, signal?: AbortSignal, resolver: (v?: any) => void, rejeitar: (e: any) => void }>} */
    const chamadas = [];
    let simultaneos = 0;
    let maxSimultaneos = 0;
    const decodificar = (/** @type {string} */ hash, /** @type {number} */ _t, /** @type {AbortSignal | undefined} */ signal) => new Promise((resolve, reject) => {
        simultaneos++; maxSimultaneos = Math.max(maxSimultaneos, simultaneos);
        chamadas.push({
            hash, signal,
            resolver: (v = pcm()) => { simultaneos--; resolve(v); },
            rejeitar: (e) => { simultaneos--; reject(e); },
        });
    });
    return { decodificar, chamadas, max: () => maxSimultaneos };
}
/** Resolve as chamadas pendentes uma a uma até esvaziar. */
async function drenar(/** @type {ReturnType<typeof falso>} */ f, /** @type {(hash: string) => any} */ fazer = () => pcm()) {
    for (let i = 0; i < 20; i++) {
        await tick();
        const c = f.chamadas.find((x) => !(/** @type {any} */ (x)).feito);
        if (!c) return;
        /** @type {any} */ (c).feito = true;
        c.resolver(fazer(c.hash));
    }
}

test('sucesso: decodifica em fila serial e entrega PCM por layerId', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    const r = p.preparar(pedido());
    await drenar(f);
    const res = await r;
    assert.equal(res.ok, true);
    assert.equal(res.ok && res.modo, 'completo');
    assert.deepEqual([...(res.ok ? res.pcm.keys() : [])], ['a', 'b']);
    assert.equal(f.max(), 1, 'nunca dois decodes simultâneos');
    assert.equal(p.estatisticas().entradas, 2);
    assert.equal(p.estatisticas().bytesResidentes, 2 * 2 * FRAMES * 4);
});

test('fila serial é global entre donos', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    const r1 = p.preparar(pedido({ dono: 'A', canais: [canal('a')] }));
    const r2 = p.preparar(pedido({ dono: 'B', canais: [canal('b')] }));
    await tick();
    assert.equal(f.chamadas.length, 1);
    await drenar(f);
    assert.equal((await r1).ok && (await r2).ok, true);
    assert.equal(f.max(), 1);
});

test('trocar pedido do mesmo dono durante decode: a segunda vence, a primeira resolve CANCELADO', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    const r1 = p.preparar(pedido({ canais: [canal('velha')] }));
    await tick();
    const r2 = p.preparar(pedido({ canais: [canal('nova')] }));
    await tick();
    assert.equal(f.chamadas[0].signal?.aborted, true);
    f.chamadas[0].resolver(); // decode da antiga termina depois, mesmo assim nada é entregue
    const a = await r1;
    assert.equal(a.ok, false);
    assert.equal(a.ok === false && a.codigo, 'CANCELADO');
    await drenar(f);
    const b = await r2;
    assert.equal(b.ok, true);
    assert.deepEqual([...(b.ok ? b.pcm.keys() : [])], ['nova']);
    assert.equal(p.estatisticas().pinsPorChave[chaveCache('h-velha', 48000)], undefined, 'não cacheou a cancelada');
    assert.equal(f.chamadas.length, 2, 'a cancelada na fila não decodifica');
});

test('tentativa cancelada ainda na fila nunca chama o decodificador', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    const r1 = p.preparar(pedido({ dono: 'A', canais: [canal('a')] }));
    const r2 = p.preparar(pedido({ dono: 'B', canais: [canal('b')] }));
    await tick();
    p.liberarDono('B');
    f.chamadas[0].resolver();
    assert.equal((await r1).ok, true);
    assert.equal((await r2).ok === false && (await r2).codigo, 'CANCELADO');
    assert.equal(f.chamadas.length, 1);
});

test('signal abortado: antes e durante', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    const ja = AbortSignal.abort();
    const r0 = await p.preparar(pedido(), { signal: ja });
    assert.equal(r0.ok === false && r0.codigo, 'CANCELADO');
    assert.equal(f.chamadas.length, 0);
    const ctl = new AbortController();
    const r1 = p.preparar(pedido(), { signal: ctl.signal });
    await tick();
    ctl.abort();
    f.chamadas[0].rejeitar(Object.assign(new Error('x'), { name: 'AbortError' }));
    const res = await r1;
    assert.equal(res.ok === false && res.codigo, 'CANCELADO');
    assert.equal(p.estatisticas().entradas, 0);
});

test('fonte corrompida: tentativa falha por inteiro e oferece só a reserva', async () => {
    for (const ruim of [() => pcm(FRAMES - 1), () => pcm(FRAMES, 1), () => ({ canais: [new Float32Array(FRAMES).fill(NaN), new Float32Array(FRAMES)] }), () => ({ ...pcm(), sampleRate: 44100 })]) {
        const f = falso();
        const p = criarPreparador({ decodificar: f.decodificar });
        const r = p.preparar(pedido());
        await tick();
        f.chamadas[0].resolver(pcm()); // a ok
        await tick();
        f.chamadas[1].resolver(ruim()); // b corrompida
        const res = await r;
        assert.equal(res.ok, false);
        assert.equal(res.ok === false && res.codigo, 'CANAL_INVALIDO');
        assert.equal(res.ok === false && res.layerId, 'b');
        assert.deepEqual(res.ok === false && res.ofertas, ['reserva']);
        assert.equal(p.estatisticas().entradas, 0, 'libera os pins próprios, sem pacote parcial');
    }
});

test('decode que lança, sem reserva: sem ofertas', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    const r = p.preparar(pedido({ reserva: null }));
    await tick();
    f.chamadas[0].rejeitar(new Error('corrompido'));
    const res = await r;
    assert.equal(res.ok === false && res.codigo, 'CANAL_INVALIDO');
    assert.deepEqual(res.ok === false && res.ofertas, []);
});

test('reserva exige escolha explícita e decodifica só a reserva', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    // 5 canais estéreo de ~64 MiB não cabem; a reserva (pequena) cabe.
    const grande = { frames: 8 * MiB, channelCount: 2, bytesComprimidos: 1000 };
    const base = pedido({ canais: [canal('a', grande)] });
    const r = await p.preparar(base);
    assert.equal(r.ok === false && r.codigo, 'RESERVA_NECESSARIA');
    assert.deepEqual(r.ok === false && r.ofertas, ['reserva']);
    assert.equal(f.chamadas.length, 0);
    const r2 = p.preparar({ ...base, escolha: 'reserva' });
    await drenar(f);
    const res = await r2;
    assert.equal(res.ok && res.modo, 'reserva');
    assert.deepEqual([...(res.ok ? res.pcm.keys() : [])], ['reserva']);
    assert.deepEqual(f.chamadas.map((c) => c.hash), ['h-reserva']);
});

test('sem memória com execução anterior ativa: oferece sem parar nada nem decodificar', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    const ativo = { bytesResidentes: 128 * MiB };
    const r = await p.preparar(pedido({ ativo }));
    assert.equal(r.ok === false && r.codigo, 'SEM_MEMORIA');
    assert.deepEqual(r.ok === false && r.ofertas, ['reserva', 'parar-anterior']);
    assert.equal(f.chamadas.length, 0);
    // sem reserva válida: só parar-anterior
    const r2 = await p.preparar(pedido({ ativo, reserva: null }));
    assert.deepEqual(r2.ok === false && r2.ofertas, ['parar-anterior']);
    // o chamador confirma e pede de novo com ativo: null
    const r3 = p.preparar(pedido({ ativo: null }));
    await drenar(f);
    assert.equal((await r3).ok, true);
});

test('sem memória mesmo sem a anterior: sem ofertas de parar', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    const r = await p.preparar(pedido({ canais: [canal('a', { frames: 40 * MiB })], reserva: null, ativo: { bytesResidentes: MiB } }));
    assert.equal(r.ok === false && r.codigo, 'SEM_MEMORIA');
    assert.deepEqual(r.ok === false && r.ofertas, []);
    assert.equal(f.chamadas.length, 0);
});

test('cache reaproveita entre donos e a falha não expulsa fonte pinada por outro dono', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    const a = p.preparar(pedido({ dono: 'A', canais: [canal('a')] }));
    await drenar(f);
    const ra = await a;
    assert.equal(ra.ok, true);
    // B reusa 'a' (sem novo decode) e falha em 'c'
    const b = p.preparar(pedido({ dono: 'B', canais: [canal('a'), canal('c')] }));
    await tick();
    assert.deepEqual(f.chamadas.map((c) => c.hash), ['h-a', 'h-c']);
    assert.equal(p.estatisticas().pinsPorChave[chaveCache('h-a', 48000)], 2);
    f.chamadas[1].rejeitar(new Error('ruim'));
    assert.equal((await b).ok, false);
    assert.equal(p.estatisticas().pinsPorChave[chaveCache('h-a', 48000)], 1, 'só os pins de B saíram');
    assert.equal(p.estatisticas().entradas, 1);
    assert.equal(ra.ok && ra.pcm.get('a')?.canais.length, 2);
});

test('liberar é idempotente e remove entradas sem dono; liberarDono libera tudo do dono', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    const a = p.preparar(pedido({ dono: 'A', canais: [canal('a')] }));
    await drenar(f);
    const ra = await a;
    const b = await p.preparar(pedido({ dono: 'B', canais: [canal('a')] }));
    assert.equal(b.ok, true);
    assert.equal(f.chamadas.length, 1, 'cache hit');
    if (!ra.ok || !b.ok) return;
    ra.liberar(); ra.liberar();
    assert.equal(p.estatisticas().pinsPorChave[chaveCache('h-a', 48000)], 1);
    p.liberarDono('B');
    assert.equal(p.estatisticas().entradas, 0);
    b.liberar(); // já liberado: sem efeito
    assert.equal(p.estatisticas().entradas, 0);
});

test('descartar cancela tudo, limpa o cache e é idempotente', async () => {
    const f = falso();
    const p = criarPreparador({ decodificar: f.decodificar });
    const r = p.preparar(pedido());
    await tick();
    p.descartar();
    f.chamadas[0].resolver();
    assert.equal((await r).ok === false && (await r).codigo, 'CANCELADO');
    p.descartar();
    assert.equal(p.estatisticas().entradas, 0);
    assert.equal((await p.preparar(pedido())).ok, false);
});
