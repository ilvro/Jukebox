import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarGrupo, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { compilarPlano } from '../studio/plano-audio.mjs';
import { criarExecucaoAudio } from '../studio/grafo-audio.js';
import { criarSessaoEdicao } from '../studio/gestos.mjs';
import {
    DB_MAXIMO,
    MENSAGEM_SOMA_SATURADA,
    analisarSoma,
    avisoDeSaturacao,
    criarPeakHold,
    dbParaLinear,
    formatarDb,
    formatarPan,
    formatarPico,
    lerDbDigitado,
    lerPanDigitado,
    linearParaDb,
    planejarAjusteMixer,
    planejarCrossfade,
} from '../studio/mixer.mjs';

function fixture() {
    const opcoes = { gerarId: criarGeradorIdSequencial('t'), agora: () => '2026-12-13T00:00:00.000Z' };
    const fonte = criarFonte({ id: 'src-a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 48000 }, opcoes);
    const grupo = criarGrupo({ id: 'grp-1', name: 'Bateria' }, opcoes);
    const p1 = criarPista({ id: 'trk-1', name: 'P1', parentGroupId: 'grp-1' }, opcoes);
    const p2 = criarPista({ id: 'trk-2', name: 'P2' }, opcoes);
    const clipes = [
        criarClipe({ id: 'c1', trackId: 'trk-1', sourceId: 'src-a', startFrame: 0, durationFrames: 1000 }),
        criarClipe({ id: 'c2', trackId: 'trk-2', sourceId: 'src-a', startFrame: 0, durationFrames: 1000 }),
        criarClipe({ id: 'c3', trackId: 'trk-1', sourceId: 'src-a', startFrame: 800, durationFrames: 1000 }),
    ];
    return criarProjeto({ id: 'prj', sources: [fonte], tracks: [p1, p2], clips: clipes, groups: [grupo] }, opcoes);
}

/** Fonte estéreo correlacionada: o mesmo sinal 0,7 nas duas pistas soma 1,4. */
const pcm = () => [new Float32Array(48000).fill(0.7), new Float32Array(48000).fill(0.7)];

function sessaoDe(doc) {
    const estado = { doc };
    const sessao = criarSessaoEdicao({
        obterDocumento: () => estado.doc,
        registrar: (d) => { estado.doc = d; return true; },
    });
    return { estado, sessao };
}

test('conversão dB <-> linear, formatação e leitura de campos', () => {
    assert.equal(dbParaLinear(0), 1);
    assert.ok(Math.abs(dbParaLinear(-6) - 0.5012) < 1e-4);
    assert.equal(dbParaLinear(-Infinity), 0);
    assert.ok(Math.abs(linearParaDb(dbParaLinear(-12.5)) + 12.5) < 1e-9);
    assert.equal(linearParaDb(0), -Infinity);
    assert.ok(Number.isNaN(linearParaDb(-1)));
    assert.equal(formatarDb(1), '0,0 dB');
    assert.equal(formatarDb(0), '-∞ dB');
    assert.equal(formatarDb(0.5), '-6,0 dB');
    assert.equal(formatarPico(1.4), '2,9 dBFS');
    assert.equal(lerDbDigitado('-6').linear, dbParaLinear(-6));
    assert.equal(lerDbDigitado('−6,5 dB').linear, dbParaLinear(-6.5));
    assert.equal(lerDbDigitado('-inf').linear, 0);
    assert.equal(lerDbDigitado('-90').linear, 0, 'abaixo do mínimo da interface = mudo');
    assert.equal(lerDbDigitado('+3').ok, true);
    assert.equal(lerDbDigitado(`${DB_MAXIMO + 1}`).ok, false);
    for (const ruim of ['abc', '', '1e3', '--1']) assert.equal(lerDbDigitado(ruim).ok, false, ruim);
    assert.equal(formatarPan(0), 'C');
    assert.equal(formatarPan(-0.3), 'E 30');
    assert.equal(formatarPan(0.5), 'D 50');
    assert.equal(lerPanDigitado('E 30').pan, -0.3);
    assert.equal(lerPanDigitado('d50').pan, 0.5);
    assert.equal(lerPanDigitado('c').pan, 0);
    assert.equal(lerPanDigitado('-20').pan, -0.2);
    assert.equal(lerPanDigitado('101').ok, false);
    assert.equal(lerPanDigitado('xyz').ok, false);
});

test('soma de pistas correlacionadas acima de 1 sinaliza saturação, sem normalizar nem limitar', () => {
    const doc = fixture();
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 700, modo: 'escuta' });
    assert.equal(plano.ok, true);
    const r = analisarSoma(plano, () => pcm());
    assert.ok(Math.abs(r.picoPorPista['trk-1'] - 0.7) < 1e-6);
    assert.ok(Math.abs(r.picoPorPista['trk-2'] - 0.7) < 1e-6);
    assert.ok(r.picoMestre > 1.39 && r.picoMestre < 1.41, `pico ${r.picoMestre}`);
    assert.equal(r.saturada, true);
    assert.equal(r.aviso, MENSAGEM_SOMA_SATURADA);
    assert.match(r.aviso, /Nada foi normalizado nem limitado/);
    assert.equal(avisoDeSaturacao(1), null, 'exatamente 1,0 ainda cabe');
    assert.equal(avisoDeSaturacao(1.0001) !== null, true);

    // O usuário corrige no mixer; o pico cai e nenhum valor foi alterado automaticamente.
    const { estado, sessao } = sessaoDe(doc);
    assert.deepEqual(estado.doc.tracks.map((p) => p.gain), [1, 1]);
    const ajuste = planejarAjusteMixer(doc, { alvo: 'pista', id: 'trk-2', campo: 'gain', valor: dbParaLinear(-12) });
    assert.equal(sessao.executar(ajuste.comando).ok, true);
    const plano2 = compilarPlano(estado.doc, { inicioFrame: 0, fimFrame: 700, modo: 'escuta' });
    assert.equal(analisarSoma(plano2, () => pcm()).saturada, false);
});

test('ajuste numérico de ganho, pan, mudo e grupo aplica e desfaz com o histórico', () => {
    const doc = fixture();
    const { estado, sessao } = sessaoDe(doc);
    const original = structuredClone(doc);
    const passos = [
        { alvo: 'pista', id: 'trk-1', campo: 'gain', valor: lerDbDigitado('-6').linear },
        { alvo: 'pista', id: 'trk-1', campo: 'pan', valor: lerPanDigitado('E 30').pan },
        { alvo: 'pista', id: 'trk-2', campo: 'muted', valor: true },
        { alvo: 'grupo', id: 'grp-1', campo: 'gain', valor: 0.5 },
        { alvo: 'grupo', id: 'grp-1', campo: 'muted', valor: true },
    ];
    for (const p of passos) {
        const plano = planejarAjusteMixer(estado.doc, p);
        assert.equal(plano.ok, true, JSON.stringify(plano));
        const r = sessao.executar(plano.comando, 'Mixer');
        assert.equal(r.ok, true, JSON.stringify(r.erro));
        assert.equal(validarProjeto(estado.doc).valido, true);
    }
    assert.ok(Math.abs(estado.doc.tracks[0].gain - 0.5012) < 1e-3);
    assert.equal(estado.doc.tracks[0].pan, -0.3);
    assert.equal(estado.doc.tracks[1].muted, true);
    assert.equal(estado.doc.groups[0].gain, 0.5);
    assert.equal(estado.doc.groups[0].muted, true);
    assert.equal(sessao.tamanho().desfazer, 5, 'cada ajuste confirmado é uma entrada de histórico');

    for (let i = 0; i < 5; i += 1) assert.equal(sessao.desfazer().ok, true);
    assert.deepEqual(estado.doc.tracks, original.tracks);
    assert.deepEqual(estado.doc.groups, original.groups);
    assert.deepEqual(estado.doc.clips, original.clips);
    assert.equal(sessao.refazer().ok, true);
    assert.ok(Math.abs(estado.doc.tracks[0].gain - 0.5012) < 1e-3);
});

test('ajustes inválidos são recusados sem mudar o documento', () => {
    const doc = fixture();
    assert.equal(planejarAjusteMixer(doc, { alvo: 'pista', id: 'nao-existe', campo: 'gain', valor: 1 }).ok, false);
    assert.equal(planejarAjusteMixer(doc, { alvo: 'pista', id: 'trk-1', campo: 'gain', valor: 1 }).erro.codigo, 'SEM_MUDANCA');
    for (const ajuste of [
        { alvo: 'pista', id: 'trk-1', campo: 'pan', valor: 2 },
        { alvo: 'pista', id: 'trk-1', campo: 'gain', valor: -1 },
        { alvo: 'pista', id: 'trk-1', campo: 'muted', valor: 'sim' },
        { alvo: 'grupo', id: 'grp-1', campo: 'pan', valor: 0.5 },
        { alvo: 'pista', id: 'trk-1', campo: 'name', valor: 'x' },
    ]) {
        const r = aplicarComando(doc, { tipo: 'mixer', ajustes: [ajuste] });
        assert.equal(r.ok, false, JSON.stringify(ajuste));
    }
    assert.equal(aplicarComando(doc, { tipo: 'mixer', ajustes: [] }).ok, false);
});

test('mixer dentro de um lote com clipes também é revertido de uma vez', () => {
    const doc = fixture();
    const { estado, sessao } = sessaoDe(doc);
    const r = sessao.executar({
        tipo: 'lote',
        comandos: [
            { tipo: 'mover', clipeId: 'c1', startFrame: 5 },
            { tipo: 'mixer', ajustes: [{ alvo: 'pista', id: 'trk-1', campo: 'muted', valor: true }] },
        ],
    });
    assert.equal(r.ok, true);
    assert.equal(estado.doc.clips[0].startFrame, 5);
    assert.equal(estado.doc.tracks[0].muted, true);
    sessao.desfazer();
    assert.deepEqual(estado.doc, doc);
});

test('peak hold guarda o maior pico até o reset', () => {
    const hold = criarPeakHold();
    for (const v of [0.1, 0.9, 1.2, 0.3, 0]) hold.atualizar(v);
    assert.deepEqual(hold.obter(), { atual: 0, maximo: 1.2, saturou: true });
    hold.resetar();
    assert.deepEqual(hold.obter(), { atual: 0, maximo: 0, saturou: false });
    assert.deepEqual(hold.atualizar(Number.NaN), { atual: 0, maximo: 0, saturou: false });
});

function ctxFalso({ comAnalisador = true } = {}) {
    const criados = [];
    const no = (extra = {}) => {
        const n = { conexoes: new Set(), connect(d) { n.conexoes.add(d); }, disconnect(d) { if (d) n.conexoes.delete(d); else n.conexoes.clear(); }, ...extra };
        criados.push(n);
        return n;
    };
    const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} });
    const ctx = {
        currentTime: 0,
        createGain: () => no({ gain: param() }),
        createStereoPanner: () => no({ pan: param() }),
        createBufferSource: () => no({ start() {}, stop() {}, buffer: null, onended: null }),
    };
    if (comAnalisador) {
        ctx.createAnalyser = () => no({ fftSize: 0, valor: 0, getFloatTimeDomainData(buf) { buf.fill(0); buf[3] = -this.valor; } });
    }
    return { ctx, criados };
}

test('tap de medição lê o pico de amostra por pista e do mestre, e é desligado ao cancelar', () => {
    const doc = fixture();
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 1000, modo: 'escuta' });
    const { ctx, criados } = ctxFalso();
    const mestre = ctx.createGain();
    const exec = criarExecucaoAudio(ctx, mestre);
    exec.agendarEventos({ plano, bufferDaFonte: () => ({}), instanteDoQuadro: (f) => f / 48000 });
    const analisadores = criados.filter((n) => 'fftSize' in n);
    assert.equal(analisadores.length, plano.pistas.length + 1, 'um por pista e um do mestre');
    analisadores.forEach((a, i) => { a.valor = 0.25 * (i + 1); });
    const picos = exec.lerPicos();
    assert.ok(picos);
    assert.equal(Object.keys(picos.pistas).length, plano.pistas.length);
    assert.ok(picos.mestre > 0);
    assert.ok(Object.values(picos.pistas).every((p) => p > 0));
    // O mestre privado só ganhou o tap de leitura; o analisador não tem saída.
    assert.ok([...mestre.conexoes].some((d) => 'fftSize' in d));
    exec.cancelar();
    assert.equal(exec.nosAtivos(), 0);
    assert.equal(mestre.conexoes.size, 0, 'o tap sai do mestre ao descartar');
    assert.equal(exec.lerPicos(), null);
});

test('contexto sem AnalyserNode continua tocando e simplesmente não mede', () => {
    const doc = fixture();
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 1000, modo: 'escuta' });
    const { ctx, criados } = ctxFalso({ comAnalisador: false });
    const exec = criarExecucaoAudio(ctx, ctx.createGain());
    assert.ok(exec.agendarEventos({ plano, bufferDaFonte: () => ({}), instanteDoQuadro: (f) => f / 48000 }) > 0);
    assert.equal(exec.lerPicos(), null);
    assert.equal(criados.some((n) => 'fftSize' in n), false);
    exec.cancelar();
});

test('destino sem saídas (AudioDestinationNode em OfflineAudioContext) não falha ao criar tap mestre', () => {
    const doc = fixture();
    const plano = compilarPlano(doc, { inicioFrame: 0, fimFrame: 1000, modo: 'publicacao' });
    const { ctx } = ctxFalso({ comAnalisador: true });
    const destinoSemSaida = {
        numberOfOutputs: 0,
        connect() { throw new Error('Failed to execute connect: output index (0) exceeds number of outputs (0)'); },
        disconnect() {},
    };
    const exec = criarExecucaoAudio(ctx, destinoSemSaida);
    assert.ok(exec.agendarEventos({ plano, bufferDaFonte: () => ({}), instanteDoQuadro: (f) => f / 48000 }) > 0);
    exec.cancelar();
});

test('crossfade: dois clipes sobrepostos da mesma pista; escolha de curva; desfazer restaura', () => {
    const doc = fixture();
    assert.equal(planejarCrossfade(['c1'], 'linear').ok, false);
    assert.match(planejarCrossfade(['c1', 'c2', 'c3'], 'linear').erro.mensagem, /exatamente dois/);
    for (const curva of ['linear', 'potencia-constante']) {
        const plano = planejarCrossfade(['c1', 'c3'], curva);
        const { estado, sessao } = sessaoDe(doc);
        assert.equal(sessao.executar(plano.comando).ok, true);
        const [a, , b] = estado.doc.clips;
        assert.equal(a.fadeOut, 200);
        assert.equal(b.fadeIn, 200);
        assert.equal(a.fadeOutCurve, curva);
        assert.equal(b.fadeInCurve, curva);
        sessao.desfazer();
        assert.deepEqual(estado.doc.clips, doc.clips);
    }
    // Pistas diferentes: o comando recusa e nada muda.
    const r = aplicarComando(doc, planejarCrossfade(['c1', 'c2'], 'linear').comando);
    assert.equal(r.ok, false);
});
