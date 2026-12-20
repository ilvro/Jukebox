import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import { CODIGOS_COMANDO, aplicarComando } from '../studio/comandos.mjs';
import { AVISO_HISTORICO_REABERTURA, LIMITE_HISTORICO_PADRAO, criarHistorico } from '../studio/historico.mjs';

function fixture() {
    const opcoes = { gerarId: criarGeradorIdSequencial('t'), agora: () => '2026-12-13T00:00:00.000Z' };
    const fonte = criarFonte({ id: 'src-a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 100000 }, opcoes);
    const p1 = criarPista({ id: 'trk-1', name: 'P1' }, opcoes);
    const p2 = criarPista({ id: 'trk-2', name: 'P2' }, opcoes);
    const c1 = criarClipe({ id: 'clp-1', trackId: 'trk-1', sourceId: 'src-a', startFrame: 1000, sourceOffsetFrame: 500, durationFrames: 4000, gain: 0.8, fadeIn: 100, fadeOut: 200 });
    const c2 = criarClipe({ id: 'clp-2', trackId: 'trk-1', sourceId: 'src-a', startFrame: 6000, sourceOffsetFrame: 0, durationFrames: 1000 });
    const c3 = criarClipe({ id: 'clp-3', trackId: 'trk-2', sourceId: 'src-a', startFrame: 2000, sourceOffsetFrame: 10, durationFrames: 500 });
    return criarProjeto({ id: 'prj-1', sources: [fonte], tracks: [p1, p2], clips: [c1, c2, c3] }, opcoes);
}

const gerar = () => criarGeradorIdSequencial('n');

function ok(r) {
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    assert.equal(validarProjeto(r.documento).valido, true);
    return r;
}

test('dividir e reunir conservam fonte, ganho e fades', () => {
    const doc = fixture();
    const copiaEntrada = structuredClone(doc);
    const r = ok(aplicarComando(doc, { tipo: 'dividir', clipeId: 'clp-1', quadro: 3000 }, { gerarId: gerar() }));
    assert.deepEqual(doc, copiaEntrada, 'entrada não mutada');
    const [esq, dir] = [r.documento.clips[0], r.documento.clips[1]];
    assert.equal(esq.durationFrames, 2000);
    assert.equal(dir.startFrame, 3000);
    assert.equal(dir.sourceOffsetFrame, 500 + 2000);
    assert.equal(esq.sourceOffsetFrame + esq.durationFrames, dir.sourceOffsetFrame);
    assert.equal(esq.durationFrames + dir.durationFrames, 4000);
    assert.equal(esq.gain, 0.8);
    assert.equal(dir.gain, 0.8);
    assert.equal(esq.fadeIn, 100);
    assert.equal(esq.fadeOut, 0);
    assert.equal(dir.fadeIn, 0);
    assert.equal(dir.fadeOut, 200);
    assert.deepEqual(r.criados, [dir.id]);

    const m = ok(aplicarComando(r.documento, { tipo: 'reunir', clipeIds: [esq.id, dir.id] }));
    assert.deepEqual(m.documento.clips, doc.clips);
});

test('dividir recusa quadro nas bordas e reunir recusa clipes não contíguos', () => {
    const doc = fixture();
    for (const quadro of [1000, 5000, 10]) {
        const r = aplicarComando(doc, { tipo: 'dividir', clipeId: 'clp-1', quadro });
        assert.equal(r.ok, false);
        assert.equal(r.erro.codigo, CODIGOS_COMANDO.QUADRO_FORA_DO_CLIPE);
    }
    const r = aplicarComando(doc, { tipo: 'reunir', clipeIds: ['clp-1', 'clp-2'] });
    assert.equal(r.erro.codigo, CODIGOS_COMANDO.CLIPES_NAO_REUNIVEIS);
});

test('cada comando: aplicar + desfazer restaura o documento; refazer reaplica', () => {
    const doc = fixture();
    const comandos = [
        { tipo: 'mover', clipeId: 'clp-1', startFrame: 50, trackId: 'trk-2' },
        { tipo: 'dividir', clipeId: 'clp-1', quadro: 2500 },
        { tipo: 'aparar', clipeId: 'clp-1', inicioFrame: 1200, fimFrame: 4000 },
        { tipo: 'copiar', clipeIds: ['clp-1', 'clp-3'], destinoFrame: 9000, trackId: 'trk-1' },
        { tipo: 'duplicar', clipeIds: ['clp-2'] },
        { tipo: 'excluir', clipeIds: ['clp-1', 'clp-3'] },
        { tipo: 'alinhar', clipeIds: ['clp-2', 'clp-3', 'clp-1'] },
        { tipo: 'alinhar', clipeIds: ['clp-2', 'clp-3'], quadro: 7 },
        { tipo: 'lote', comandos: [{ tipo: 'mover', clipeId: 'clp-1', startFrame: 0 }, { tipo: 'excluir', clipeIds: ['clp-2'] }, { tipo: 'dividir', clipeId: 'clp-3', quadro: 2100 }] },
    ];
    for (const comando of comandos) {
        const r = ok(aplicarComando(doc, comando, { gerarId: gerar() }));
        assert.notDeepEqual(r.documento.clips, doc.clips, comando.tipo);
        const desfeito = ok(aplicarComando(r.documento, r.inversa));
        assert.deepEqual(desfeito.documento, doc, `desfazer ${comando.tipo}`);
        const refeito = ok(aplicarComando(desfeito.documento, desfeito.inversa));
        assert.deepEqual(refeito.documento, r.documento, `refazer ${comando.tipo}`);
    }
});

test('aparar ajusta offset e recusa exceder a fonte; alinhar usa o primeiro', () => {
    const doc = fixture();
    const r = ok(aplicarComando(doc, { tipo: 'aparar', clipeId: 'clp-1', inicioFrame: 1200, fimFrame: 1250 }));
    const c = r.documento.clips[0];
    assert.deepEqual([c.startFrame, c.sourceOffsetFrame, c.durationFrames], [1200, 700, 50]);
    assert.ok(c.fadeIn + c.fadeOut <= c.durationFrames);
    const longe = aplicarComando(doc, { tipo: 'aparar', clipeId: 'clp-1', fimFrame: 200000 });
    assert.equal(longe.ok, false);
    assert.equal(longe.erro.codigo, CODIGOS_COMANDO.PROJETO_INVALIDO);
    const antes = aplicarComando(doc, { tipo: 'aparar', clipeId: 'clp-1', inicioFrame: 0 });
    assert.equal(antes.ok, false, 'offset negativo na fonte');
    const al = ok(aplicarComando(doc, { tipo: 'alinhar', clipeIds: ['clp-3', 'clp-1'] }));
    assert.deepEqual(al.documento.clips.map((x) => x.startFrame), [2000, 6000, 2000]);
});

test('copiar e duplicar criam IDs novos sem colidir, mesmo com gerador colidente', () => {
    const doc = fixture();
    let n = 0;
    const colidente = () => (n++ < 3 ? 'clp-2' : `livre-${n}`);
    const r = ok(aplicarComando(doc, { tipo: 'duplicar', clipeIds: ['clp-1', 'clp-3'] }, { gerarId: colidente }));
    const ids = r.documento.clips.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(r.criados.length, 2);
    const dup = r.documento.clips.find((c) => c.id === r.criados[0]);
    assert.equal(dup.startFrame, 1000 + (5000 - 1000));
    assert.equal(dup.sourceOffsetFrame, 500);
});

test('falha não produz mudança parcial (lote com passo inválido)', () => {
    const doc = fixture();
    const antes = structuredClone(doc);
    const r = aplicarComando(doc, { tipo: 'lote', comandos: [{ tipo: 'mover', clipeId: 'clp-1', startFrame: 0 }, { tipo: 'excluir', clipeIds: ['nao-existe'] }] });
    assert.equal(r.ok, false);
    assert.equal(r.erro.codigo, CODIGOS_COMANDO.CLIPE_INEXISTENTE);
    assert.equal(r.erro.caminho, '$.comandos[1].clipeIds[0]');
    assert.deepEqual(doc, antes);
    assert.equal(aplicarComando(doc, { tipo: 'mover', clipeId: 'clp-1', startFrame: -1 }).ok, false);
    assert.equal(aplicarComando(doc, { tipo: 'mover', clipeId: 'clp-1', startFrame: 0, trackId: 'trk-x' }).erro.codigo, CODIGOS_COMANDO.PROJETO_INVALIDO);
    assert.equal(aplicarComando(doc, { tipo: 'voar' }).erro.codigo, CODIGOS_COMANDO.COMANDO_INVALIDO);
});

test('histórico: desfazer/refazer, nova edição limpa redo, checkpoint', () => {
    let doc = fixture();
    const h = criarHistorico({ documento: doc });
    const original = structuredClone(doc);
    const g = gerar();
    for (const cmd of [{ tipo: 'mover', clipeId: 'clp-1', startFrame: 10 }, { tipo: 'dividir', clipeId: 'clp-2', quadro: 6500 }]) {
        doc = ok(h.executar(doc, cmd, { gerarId: g })).documento;
    }
    assert.equal(h.estaNoCheckpoint(), false);
    doc = h.desfazer(doc).documento;
    assert.equal(h.podeRefazer(), true);
    const apos1 = structuredClone(doc);
    doc = h.refazer(doc).documento;
    doc = h.desfazer(doc).documento;
    assert.deepEqual(doc, apos1);
    doc = ok(h.executar(doc, { tipo: 'excluir', clipeIds: ['clp-3'] })).documento;
    assert.equal(h.podeRefazer(), false, 'nova edição limpa redo');
    doc = h.desfazer(doc).documento;
    doc = h.desfazer(doc).documento;
    assert.deepEqual(doc, original);
    assert.equal(h.podeDesfazer(), false);
    assert.equal(h.desfazer(doc).ok, false);
    assert.equal(h.estaNoCheckpoint(), true);
    assert.deepEqual(h.obterCheckpoint(), original);
    assert.ok(AVISO_HISTORICO_REABERTURA.includes('reabertura'));
});

test('histórico: limite de 100 comandos e entradas sem binários', () => {
    assert.equal(LIMITE_HISTORICO_PADRAO, 100);
    let doc = fixture();
    const h = criarHistorico({ documento: doc });
    for (let i = 0; i < 120; i += 1) {
        doc = ok(h.executar(doc, { tipo: 'mover', clipeId: 'clp-1', startFrame: i + 1 })).documento;
    }
    assert.equal(h.tamanho().desfazer, 100);
    for (let i = 0; i < 100; i += 1) doc = h.desfazer(doc).documento;
    assert.equal(h.podeDesfazer(), false);
    assert.equal(doc.clips[0].startFrame, 20);
    assert.throws(() => h.registrar({ tipo: 'patch', remover: [], inserir: [], pcm: new Float32Array(4) }), TypeError);
    assert.throws(() => h.registrar({ blob: new Blob(['x']) }), TypeError);
});
