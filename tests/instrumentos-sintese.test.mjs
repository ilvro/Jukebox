import test from 'node:test';
import assert from 'node:assert/strict';

import { sha256Hex } from '../studio/instrumentos/derivados.mjs';
import { hashDescritorInstrumento } from '../studio/instrumentos/instrumentos.mjs';
import { compilarPlanoSintese } from '../studio/instrumentos/sintese-plano.mjs';
import { CODIGOS_RENDER, pontosEnvelope, renderizarPlano } from '../studio/instrumentos/sintese-render.mjs';
import { IDS_TIMBRES_REFERENCIA, quantizarEHashear } from '../studio/instrumentos/timbres-referencia.mjs';
import { CODIGOS_BANCO, criarBancoComTimbresReferencia, criarBancoLocal } from '../studio/instrumentos/bancos.js';
import { CODIGOS_SINTETIZADOR, criarCacheRender, criarSintetizador } from '../studio/instrumentos/sintese.js';

const SR = 48000;
const nota = (id, pitch, startFrame, durationFrames) => ({ id, pitch, startFrame, durationFrames, velocity: 100, channel: 0, origin: 'manual' });
const frase = () => ({
    id: 'frase', revision: 1, sampleRate: SR, controls: [],
    notes: [nota('a', 60, 0, 12000), nota('b', 64, 12000, 12000), nota('c', 67, 24000, 12000), nota('d', 72, 36000, 24000), nota('acorde', 60, 36000, 24000)],
});
const sintetizador = (extra = {}) => {
    const { banco, bankHashes } = criarBancoComTimbresReferencia();
    return { banco, bankHashes, sint: criarSintetizador({ banco, ceder: async () => {}, ...extra }) };
};

test('mesma frase nos três timbres: comprimento do plano, não silêncio e hash determinístico', async () => {
    const { sint, bankHashes } = sintetizador();
    const hashes = new Set();
    for (const id of IDS_TIMBRES_REFERENCIA) {
        const a = await sint.renderizar({ partitura: frase(), bankHash: bankHashes[id], tamanhoBloco: 4096 });
        assert.equal(a.ok, true, id);
        assert.equal(a.lengthFrames, a.plano.lengthFrames);
        assert.equal(a.canais[0].length, a.plano.lengthFrames);
        assert.ok(a.plano.lengthFrames > 60000);
        assert.ok(a.pico > 0.01 && a.pico < 4, `${id} pico ${a.pico}`);
        assert.equal(a.doCache, false);
        hashes.add(a.hashPcm);
    }
    assert.equal(hashes.size, 3); // timbres diferentes
});

test('render determinístico e com cache por receita + plano; mudar a frase invalida', async () => {
    const { sint, banco, bankHashes } = sintetizador();
    const id = bankHashes['piano-teste'];
    const um = await sint.renderizar({ partitura: frase(), bankHash: id });
    const dois = await sint.renderizar({ partitura: frase(), bankHash: id });
    assert.equal(dois.doCache, true);
    assert.equal(dois.chave, um.chave);
    assert.equal(dois.hashPcm, um.hashPcm);
    // render novo sem cache (outro sintetizador, mesmo banco) dá o mesmo PCM
    const outro = criarSintetizador({ banco, ceder: async () => {} });
    assert.equal((await outro.renderizar({ partitura: frase(), bankHash: id })).hashPcm, um.hashPcm);
    const alterada = frase();
    alterada.notes.push(nota('e', 62, 0, 1000));
    const tres = await sint.renderizar({ partitura: alterada, bankHash: id });
    assert.equal(tres.doCache, false);
    assert.notEqual(tres.chave, um.chave);
    assert.notEqual(tres.hashPcm, um.hashPcm);
});

test('render puro repetido: mesmo hash por execução, em blocos de tamanhos diferentes', () => {
    const { banco, bankHashes } = criarBancoComTimbresReferencia();
    const b = banco.resolver(bankHashes['cordas-teste']);
    const r = compilarPlanoSintese(frase(), b.descritor);
    assert.equal(r.ok, true);
    const x = renderizarPlano(r.plano, b.descritor, b.amostras, { tamanhoBloco: 1000 });
    const y = renderizarPlano(r.plano, b.descritor, b.amostras, { tamanhoBloco: 99999 });
    assert.equal(x.hashPcm, y.hashPcm);
    assert.ok(x.pico > 0.01);
});

test('cordas: o loop da amostra é contínuo (sem salto na costura)', () => {
    const { banco, bankHashes } = criarBancoComTimbresReferencia();
    const { descritor, amostras } = banco.resolver(bankHashes['cordas-teste']);
    for (const z of descritor.zones) {
        const s = amostras.get(z.sampleHash).canais[0];
        const salto = Math.abs(s[z.loop.startFrame] - s[z.loop.endFrame - 1]);
        let passoMaximo = 0;
        for (let i = z.loop.startFrame + 1; i < z.loop.endFrame; i++) passoMaximo = Math.max(passoMaximo, Math.abs(s[i] - s[i - 1]));
        assert.ok(salto <= passoMaximo * 1.01 + 1e-4, `${z.id}: salto ${salto} vs ${passoMaximo}`);
    }
});

test('banco ausente e amostras faltando são explícitos, com hashes', async () => {
    const { sint, banco, bankHashes } = sintetizador();
    const fantasma = 'f'.repeat(64);
    const r = await sint.renderizar({ partitura: frase(), bankHash: fantasma });
    assert.equal(r.ok, false);
    assert.equal(r.codigo, CODIGOS_BANCO.BANCO_AUSENTE);
    assert.deepEqual(r.hashes, [fantasma]);
    // registro de banco com amostra faltando lista os hashes
    const d = banco.resolver(bankHashes['piano-teste']).descritor;
    const outro = criarBancoLocal();
    const reg = outro.registrar(d, new Map());
    assert.equal(reg.ok, false);
    assert.equal(reg.codigo, CODIGOS_BANCO.AMOSTRA_AUSENTE);
    assert.deepEqual(reg.hashes, [...new Set(d.zones.map((z) => z.sampleHash))].sort());
    // renderizador puro também recusa amostra ausente
    const plano = compilarPlanoSintese(frase(), d).plano;
    const rr = renderizarPlano(plano, d, new Map());
    assert.equal(rr.codigo, CODIGOS_RENDER.AMOSTRA_AUSENTE);
    assert.ok(rr.hashes.length > 0);
});

test('banco: descritor inválido, amostra incoerente e limite são recusados', () => {
    const { banco, bankHashes } = criarBancoComTimbresReferencia();
    const { descritor, amostras } = banco.resolver(bankHashes['piano-teste']);
    const b = criarBancoLocal();
    assert.equal(b.registrar({ ...descritor, format: 'sf2' }, amostras).codigo, CODIGOS_BANCO.DESCRITOR_INVALIDO);
    const ruim = new Map(amostras);
    const [h, a] = [...ruim][0];
    ruim.set(h, { ...a, frames: a.frames - 1 });
    assert.equal(b.registrar(descritor, ruim).codigo, CODIGOS_BANCO.AMOSTRA_INCONSISTENTE);
    assert.equal(criarBancoLocal({ limiteBytes: 1000 }).registrar(descritor, amostras).codigo, CODIGOS_BANCO.LIMITE_EXCEDIDO);
    const ok = b.registrar(descritor, amostras);
    assert.equal(ok.ok, true);
    assert.equal(ok.bankHash, hashDescritorInstrumento(descritor));
    assert.equal(b.registrar(descritor, amostras).ok, true); // idempotente
    assert.equal(b.listar().length, 1);
});

test('descritores dos timbres: declaram teste não realista; hash da amostra é o SHA-256 do PCM', () => {
    const { banco, bankHashes } = criarBancoComTimbresReferencia();
    for (const id of IDS_TIMBRES_REFERENCIA) {
        const { descritor, amostras } = banco.resolver(bankHashes[id]);
        assert.match(descritor.description, /teste.*não realista/);
        for (const [hash, a] of amostras) assert.equal(quantizarEHashear(a.canais[0]).hash, hash);
    }
});

test('nota fora da extensão é erro explícito por nota (caixa de música começa em 60)', async () => {
    const { sint, bankHashes } = sintetizador();
    const p = frase();
    p.notes.push(nota('grave', 40, 0, 1000));
    const r = await sint.renderizar({ partitura: p, bankHash: bankHashes['caixa-de-musica-teste'] });
    assert.equal(r.ok, false);
    assert.equal(r.codigo, CODIGOS_SINTETIZADOR.PLANO_RECUSADO);
    assert.deepEqual(r.erros.map((e) => [e.codigo, e.detalhes.noteId]), [['NOTA_FORA_DA_EXTENSAO', 'grave']]);
});

// Banco mínimo com amostra impulso para medir alinhamento.
function bancoImpulso({ latencySeconds = 0, attackSeconds = 0 } = {}) {
    const pcm = new Float32Array(2400);
    pcm[0] = 1;
    const q = quantizarEHashear(pcm);
    const descritor = {
        format: 'sampler-wav-v1', name: 'impulso',
        zones: [{ id: 'z', pitchRange: [0, 127], velocityRange: [1, 127], rootPitch: 60, sampleHash: q.hash, sampleRate: SR, sampleFrames: 2400, sampleBytes: q.bytes, gain: 1 }],
        envelope: { attackSeconds, decaySeconds: 0, sustainLevel: 1, releaseSeconds: 0 },
        capabilities: { minPitch: 0, maxPitch: 127, maxPolyphony: 8, pedal: false, latencySeconds, maxTailSeconds: 1, maxBytes: q.bytes },
    };
    const banco = criarBancoLocal();
    const reg = banco.registrar(descritor, new Map([[q.hash, { sampleRate: SR, frames: 2400, canais: [q.quantizado] }]]));
    assert.equal(reg.ok, true);
    return { banco, bankHash: reg.bankHash };
}

test('alinhamento: impulso de ataque no quadro N aparece em N + latência, exatamente', async () => {
    for (const [lat, N] of [[0, 1000], [0.01, 1000], [0.0025, 777]]) {
        const { banco, bankHash } = bancoImpulso({ latencySeconds: lat });
        const sint = criarSintetizador({ banco, ceder: async () => {} });
        const r = await sint.renderizar({ partitura: { id: 'p', revision: 1, sampleRate: SR, controls: [], notes: [nota('n', 60, N, 5000)] }, bankHash });
        assert.equal(r.ok, true);
        const canal = r.canais[0];
        const primeiro = canal.findIndex((v) => v !== 0);
        assert.equal(primeiro, N + Math.round(lat * SR));
        assert.ok(canal[primeiro] > 0.7); // ganho = velocidade 100/127
        assert.equal(canal.reduce((n, v) => n + (v !== 0 ? 1 : 0), 0), 1); // só o impulso
        assert.equal(r.plano.latencyFrames, Math.round(lat * SR));
    }
});

test('interpolação: oitava acima toca o impulso na metade do tempo e ele continua em um quadro só', async () => {
    const { banco, bankHash } = bancoImpulso();
    const sint = criarSintetizador({ banco, ceder: async () => {} });
    const r = await sint.renderizar({ partitura: { id: 'p', revision: 1, sampleRate: SR, controls: [], notes: [nota('n', 72, 100, 5000)] }, bankHash });
    assert.equal(r.canais[0].findIndex((v) => v !== 0), 100);
});

test('envelope: pontos de ataque, decaimento truncado pelo release e fim', () => {
    const plano = { envelope: { attackFrames: 100, decayFrames: 100, sustainLevel: 0.5, releaseFrames: 200 } };
    const voz = { soundStartFrame: 1000, releaseFrame: 1050, endFrame: 1250 };
    const p = pontosEnvelope(plano.envelope, voz);
    assert.deepEqual(p, [{ frame: 1000, valor: 0 }, { frame: 1050, valor: 0.5 }, { frame: 1250, valor: 0 }]);
});

test('cancelamento por AbortSignal interrompe o render e não vai para o cache', async () => {
    const { sint, bankHashes } = sintetizador();
    const ac = new AbortController();
    let blocos = 0;
    const r = await sint.renderizar({ partitura: frase(), bankHash: bankHashes['piano-teste'], tamanhoBloco: 2048, signal: ac.signal, aoProgresso: () => { if (++blocos === 3) ac.abort(); } });
    assert.equal(r.ok, false);
    assert.equal(r.codigo, CODIGOS_RENDER.CANCELADO);
    assert.equal(blocos, 3);
    assert.equal(sint.cache.estatisticas().entradas, 0);
    const pronto = await sint.renderizar({ partitura: frase(), bankHash: bankHashes['piano-teste'] });
    assert.equal(pronto.ok, true);
});

test('cache LRU respeita o limite de bytes', () => {
    const c = criarCacheRender({ limiteBytes: 100 });
    assert.equal(c.guardar('a', 1, 60), true);
    assert.equal(c.guardar('b', 2, 60), true); // expulsa a
    assert.equal(c.obter('a'), undefined);
    assert.equal(c.obter('b'), 2);
    assert.equal(c.guardar('grande', 3, 101), false);
    assert.equal(c.estatisticas().entradas, 1);
});

// --- Escuta com contexto falso ---------------------------------------------------------------------------------
function contextoFalso() {
    const fontes = [];
    const ganhos = [];
    const ctx = {
        currentTime: 10,
        sampleRate: SR,
        createBuffer: (canais, frames, taxa) => ({ canais, frames, taxa, dados: Array.from({ length: canais }, () => new Float32Array(frames)), getChannelData(i) { return this.dados[i]; } }),
        createBufferSource() {
            const f = { starts: [], stops: [], desconectado: 0, loop: false, playbackRate: { value: 1, eventos: [], setValueAtTime(v, t) { this.eventos.push([v, t]); } }, connect() {}, disconnect() { this.desconectado++; }, start(t) { this.starts.push(t); }, stop(t) { this.stops.push(t); } };
            fontes.push(f);
            return f;
        },
        createGain() {
            const g = { desconectado: 0, gain: { eventos: [], setValueAtTime(v, t) { this.eventos.push(['set', v, t]); }, linearRampToValueAtTime(v, t) { this.eventos.push(['ramp', v, t]); } }, connect() {}, disconnect() { this.desconectado++; } };
            ganhos.push(g);
            return g;
        },
    };
    return { ctx, fontes, ganhos };
}
function escutaFalsa(ctx) {
    const descartaveis = new Set();
    return {
        obterContexto: () => ctx,
        obterDestino: () => ({ destino: true }),
        iniciar: async () => ({ ok: true }),
        registrarDescartavel: (fn) => { descartaveis.add(fn); return () => descartaveis.delete(fn); },
        parar() { for (const fn of [...descartaveis]) fn(); },
        descartaveis,
    };
}

test('escuta: agenda as mesmas vozes do plano e pararTudo para todas (stop + disconnect)', async () => {
    const { banco, bankHashes } = criarBancoComTimbresReferencia();
    const { ctx, fontes, ganhos } = contextoFalso();
    const escuta = escutaFalsa(ctx);
    const sint = criarSintetizador({ banco, escuta });
    const r = await sint.ouvir({ partitura: frase(), bankHash: bankHashes['cordas-teste'] });
    assert.equal(r.ok, true);
    assert.equal(r.vozes, r.plano.voices.length);
    assert.equal(fontes.length, r.plano.voices.length);
    assert.equal(sint.quantidadeVozesAtivas(), fontes.length);
    // agendamento = plano: início no tempo do quadro e loop configurado
    const v0 = r.plano.voices[0];
    assert.ok(Math.abs(fontes[0].starts[0] - (10 + 0.05 + v0.soundStartFrame / SR)) < 1e-9);
    assert.equal(fontes[0].loop, true);
    assert.ok(fontes[0].loopEnd > fontes[0].loopStart);
    sint.pararTudo();
    assert.equal(sint.quantidadeVozesAtivas(), 0);
    for (const f of fontes) {
        assert.ok(f.stops.length >= 2, 'stop agendado no plano e stop imediato');
        assert.ok(f.desconectado >= 1);
    }
    for (const g of ganhos) assert.ok(g.desconectado >= 1);
    sint.pararTudo(); // idempotente
});

test('escuta: parar a escuta privada e abortar o sinal param todas as vozes', async () => {
    const { banco, bankHashes } = criarBancoComTimbresReferencia();
    const { ctx, fontes } = contextoFalso();
    const escuta = escutaFalsa(ctx);
    const sint = criarSintetizador({ banco, escuta });
    await sint.ouvir({ partitura: frase(), bankHash: bankHashes['piano-teste'] });
    assert.ok(sint.quantidadeVozesAtivas() > 0);
    escuta.parar();
    assert.equal(sint.quantidadeVozesAtivas(), 0);
    assert.ok(fontes.every((f) => f.desconectado >= 1));

    const ac = new AbortController();
    const f2 = contextoFalso();
    const s2 = criarSintetizador({ banco, escuta: escutaFalsa(f2.ctx) });
    await s2.ouvir({ partitura: frase(), bankHash: bankHashes['piano-teste'], signal: ac.signal });
    assert.ok(s2.quantidadeVozesAtivas() > 0);
    ac.abort();
    assert.equal(s2.quantidadeVozesAtivas(), 0);
    assert.ok(f2.fontes.every((f) => f.stops.length >= 2));
});

test('escuta de nota isolada, banco ausente e escuta indisponível', async () => {
    const { banco, bankHashes } = criarBancoComTimbresReferencia();
    const { ctx, fontes } = contextoFalso();
    const sint = criarSintetizador({ banco, escuta: escutaFalsa(ctx) });
    const r = await sint.ouvirNota({ bankHash: bankHashes['caixa-de-musica-teste'], pitch: 72 });
    assert.equal(r.ok, true);
    assert.equal(fontes.length, 1);
    assert.equal(fontes[0].playbackRate.value > 0, true);
    const fora = await sint.ouvirNota({ bankHash: bankHashes['caixa-de-musica-teste'], pitch: 30 });
    assert.equal(fora.codigo, CODIGOS_SINTETIZADOR.PLANO_RECUSADO);
    assert.equal((await sint.ouvirNota({ bankHash: 'e'.repeat(64), pitch: 60 })).codigo, CODIGOS_BANCO.BANCO_AUSENTE);
    const semEscuta = criarSintetizador({ banco, escuta: { obterContexto: () => null, obterDestino: () => null, iniciar: async () => ({ ok: false, motivo: 'audio-indisponivel', mensagem: 'sem áudio' }), registrarDescartavel: () => () => {} } });
    assert.equal((await semEscuta.ouvirNota({ bankHash: bankHashes['piano-teste'], pitch: 60 })).codigo, CODIGOS_SINTETIZADOR.ESCUTA_INDISPONIVEL);
    assert.equal(semEscuta.quantidadeVozesAtivas(), 0);
});

test('sha256 do descritor do timbre é o bankHash registrado', () => {
    const { banco, bankHashes } = criarBancoComTimbresReferencia();
    for (const id of IDS_TIMBRES_REFERENCIA) assert.equal(banco.resolver(bankHashes[id]).descritor && hashDescritorInstrumento(banco.resolver(bankHashes[id]).descritor), bankHashes[id]);
    assert.equal(sha256Hex('x').length, 64);
});
