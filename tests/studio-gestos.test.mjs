import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarGrupo, criarMarcador, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { AVISO_HISTORICO_REABERTURA } from '../studio/historico.mjs';
import {
    CODIGOS_GESTO,
    clipesDoGrupo,
    criarGestoArrasto,
    criarSessaoEdicao,
    interpretarAtalhoHistorico,
    planejarDividirNoQuadro,
    planejarDuplicar,
    planejarExcluir,
    planejarMover,
    planejarMoverPorPasso,
    planejarPropriedade,
} from '../studio/gestos.mjs';

function fixture() {
    const opcoes = { gerarId: criarGeradorIdSequencial('t'), agora: () => '2026-12-13T00:00:00.000Z' };
    const fonte = criarFonte({ id: 'src-a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 100000 }, opcoes);
    const grupo = criarGrupo({ id: 'grp-1', name: 'Bateria' }, opcoes);
    const sub = criarGrupo({ id: 'grp-2', name: 'Sub', parentGroupId: 'grp-1' }, opcoes);
    const p1 = criarPista({ id: 'trk-1', name: 'P1', parentGroupId: 'grp-1' }, opcoes);
    const p2 = criarPista({ id: 'trk-2', name: 'P2', parentGroupId: 'grp-2' }, opcoes);
    const p3 = criarPista({ id: 'trk-3', name: 'P3' }, opcoes);
    const clipes = [
        criarClipe({ id: 'c1', trackId: 'trk-1', sourceId: 'src-a', startFrame: 1000, durationFrames: 4000, gain: 0.8 }),
        criarClipe({ id: 'c2', trackId: 'trk-1', sourceId: 'src-a', startFrame: 6000, durationFrames: 1000 }),
        criarClipe({ id: 'c3', trackId: 'trk-2', sourceId: 'src-a', startFrame: 2000, durationFrames: 500 }),
        criarClipe({ id: 'c4', trackId: 'trk-3', sourceId: 'src-a', startFrame: 9000, durationFrames: 500 }),
        criarClipe({ id: 'c5', trackId: 'trk-1', sourceId: 'src-a', startFrame: 20000, durationFrames: 300 }),
    ];
    return criarProjeto({
        id: 'prj-1', sources: [fonte], tracks: [p1, p2, p3], clips: clipes, groups: [grupo, sub],
        markers: [criarMarcador({ id: 'm1', name: 'verso', frame: 10000 })],
    }, opcoes);
}

/** Sessão com documento em memória e contagem de gravações (o que alimenta o autosave). */
function sessaoDe(doc, { somenteLeitura = false } = {}) {
    const estado = { doc, registros: 0 };
    const sessao = criarSessaoEdicao({
        obterDocumento: () => estado.doc,
        registrar: (d) => {
            if (somenteLeitura) return false;
            estado.doc = d;
            estado.registros += 1;
            return true;
        },
        gerarId: criarGeradorIdSequencial('n'),
    });
    return { estado, sessao };
}

const posicoes = (doc) => Object.fromEntries(doc.clips.map((c) => [c.id, c.startFrame]));

test('mover grupo afeta todos os membros (inclusive subgrupos) e desfazer restaura todas as posições', () => {
    const doc = fixture();
    const ids = clipesDoGrupo(doc, 'grp-1');
    assert.deepEqual(ids.sort(), ['c1', 'c2', 'c3', 'c5']);
    assert.equal(ids.includes('c4'), false);

    const { estado, sessao } = sessaoDe(doc);
    const original = posicoes(doc);
    const plano = planejarMover(doc, { clipeIds: ids, deltaFrames: 700 });
    assert.equal(plano.ok, true);
    assert.equal(plano.comando.tipo, 'lote');
    const r = sessao.executar(plano.comando, 'mover grupo');
    assert.equal(r.ok, true);
    assert.equal(validarProjeto(estado.doc).valido, true);
    for (const id of ids) assert.equal(posicoes(estado.doc)[id], original[id] + 700);
    assert.equal(posicoes(estado.doc).c4, original.c4);
    assert.deepEqual(sessao.tamanho(), { desfazer: 1, refazer: 0 }, 'um gesto de grupo = uma entrada de histórico');

    assert.equal(sessao.desfazer().ok, true);
    assert.deepEqual(estado.doc.clips, doc.clips);
    assert.equal(sessao.refazer().ok, true);
    assert.equal(posicoes(estado.doc).c3, 2700);
    assert.equal(sessao.desfazer().ok, true);
    assert.deepEqual(posicoes(estado.doc), original);
});

test('teclado e mouse produzem o mesmo comando (um clipe e um grupo)', () => {
    const doc = fixture();
    for (const ids of [['c1'], ['c1', 'c2', 'c3']]) {
        // Mouse: 3 px a 480 quadros/px; teclado: 3 passos de 480 quadros.
        const gesto = criarGestoArrasto({ projeto: doc, clipeIds: ids, xInicial: 100, quadrosPorPixel: 480 });
        gesto.atualizar(103);
        const mouse = gesto.confirmar();
        const teclado = planejarMoverPorPasso(doc, ids, 3, 480);
        assert.equal(mouse.ok, true);
        assert.deepEqual(mouse.comando, teclado.comando);
        const a = aplicarComando(doc, mouse.comando);
        const b = aplicarComando(doc, teclado.comando);
        assert.deepEqual(a.documento.clips, b.documento.clips);
    }
    // Campo numérico de início = o mesmo `mover` que o arrasto de um clipe.
    const numerico = planejarPropriedade(doc, 'c1', 'startFrame', '2440');
    assert.deepEqual(numerico.comando, planejarMoverPorPasso(doc, ['c1'], 3, 480).comando);
});

test('arrasto cancelado não gera comando nem grava revisão; confirmado grava uma vez', () => {
    const doc = fixture();
    const { estado, sessao } = sessaoDe(doc);
    const gesto = criarGestoArrasto({ projeto: doc, clipeIds: ['c1'], xInicial: 0, quadrosPorPixel: 100 });
    assert.equal(gesto.atualizar(50).ok, true, 'a prévia calcula sem gravar');
    gesto.cancelar();
    const depois = gesto.confirmar();
    assert.equal(depois.ok, false);
    assert.equal(depois.erro.codigo, CODIGOS_GESTO.GESTO_CANCELADO);
    assert.equal(estado.registros, 0);
    assert.equal(sessao.podeDesfazer(), false);
    assert.deepEqual(estado.doc, doc);

    const g2 = criarGestoArrasto({ projeto: doc, clipeIds: ['c1'], xInicial: 0, quadrosPorPixel: 100 });
    g2.atualizar(50);
    const plano = g2.confirmar();
    assert.equal(sessao.executar(plano.comando).ok, true);
    assert.equal(estado.registros, 1);
    assert.equal(g2.confirmar().ok, false, 'um gesto confirma uma única vez');
    // Sem movimento efetivo também não vira comando.
    const g3 = criarGestoArrasto({ projeto: doc, clipeIds: ['c1'], xInicial: 5, quadrosPorPixel: 100 });
    g3.atualizar(5);
    assert.equal(g3.confirmar().erro.codigo, CODIGOS_GESTO.SEM_MUDANCA);
});

test('deslocamento que produz quadro negativo é recusado inteiro, com mensagem', () => {
    const doc = fixture();
    const r = planejarMover(doc, { clipeIds: ['c1', 'c2'], deltaFrames: -1001 });
    assert.equal(r.ok, false);
    assert.equal(r.erro.codigo, CODIGOS_GESTO.DESLOCAMENTO_NEGATIVO);
    assert.match(r.erro.mensagem, /antes do quadro 0/);
    // Um único membro negativo recusa o grupo todo (nada de movimento parcial).
    assert.equal(planejarMoverPorPasso(doc, ['c1', 'c2', 'c3'], -1, 1500).ok, false);
    // No limite exato (início 0) é permitido.
    const exato = planejarMover(doc, { clipeIds: ['c1'], deltaFrames: -1000 });
    assert.equal(exato.ok, true);
    assert.equal(aplicarComando(doc, exato.comando).documento.clips[0].startFrame, 0);
    // Não passa dos inteiros seguros.
    assert.equal(planejarMover(doc, { clipeIds: ['c1'], deltaFrames: Number.MAX_SAFE_INTEGER }).erro.codigo, CODIGOS_GESTO.DESLOCAMENTO_EXCEDE_LIMITE);
    // A sessão não grava nada quando o plano é recusado.
    const { estado } = sessaoDe(doc);
    assert.equal(estado.registros, 0);
});

test('snap a marcador move o grupo por um deslocamento comum e preserva offsets relativos', () => {
    const doc = fixture();
    const ids = ['c1', 'c2'];
    const relativo = doc.clips[1].startFrame - doc.clips[0].startFrame;
    // Início do grupo a 1000 + 8995 = 9995: fica a 5 quadros do marcador em 10000.
    const snap = { ativo: true, toleranciaFrames: 10 };
    const com = planejarMover(doc, { clipeIds: ids, deltaFrames: 8995, snap });
    assert.equal(com.ok, true);
    assert.equal(com.snap, 'm1');
    assert.equal(com.deltaFrames, 9000);
    const novo = aplicarComando(doc, com.comando).documento;
    assert.equal(novo.clips[0].startFrame, 10000);
    assert.equal(novo.clips[1].startFrame - novo.clips[0].startFrame, relativo);
    // Sem snap: posição literal. Fora da tolerância: sem snap.
    assert.equal(planejarMover(doc, { clipeIds: ids, deltaFrames: 8995 }).deltaFrames, 8995);
    assert.equal(planejarMover(doc, { clipeIds: ids, deltaFrames: 8900, snap }).snap, null);
    // Também encaixa o fim do grupo: fim de c2 = 7000 + delta.
    const fim = planejarMover(doc, { clipeIds: ids, deltaFrames: 2997, snap });
    assert.equal(fim.snap, 'm1');
    assert.equal(fim.deltaFrames, 3000);
    // O deslocamento final com snap continua passando pela recusa de quadro negativo.
    assert.equal(planejarMover(doc, { clipeIds: ids, deltaFrames: -1500, snap }).erro.codigo, CODIGOS_GESTO.DESLOCAMENTO_NEGATIVO);
});

test('deslocar seguintes é explícito, limitado às pistas selecionadas e ao que vem depois da edição', () => {
    const doc = fixture();
    // Padrão: sobrepõe, não empurra ninguém.
    const padrao = planejarMover(doc, { clipeIds: ['c1'], deltaFrames: 3000 });
    assert.deepEqual(padrao.deslocados, []);
    assert.equal(padrao.comando.tipo, 'mover');

    // Com a opção: c2 (6000) e c5 (20000) na mesma pista seguem; c3/c4 de outras pistas não.
    const ripple = planejarMover(doc, { clipeIds: ['c1'], deltaFrames: 3000, deslocarSeguintes: true });
    assert.deepEqual(ripple.deslocados.sort(), ['c2', 'c5']);
    assert.equal(ripple.comando.tipo, 'lote');
    const novo = aplicarComando(doc, ripple.comando).documento;
    assert.deepEqual(posicoes(novo), { c1: 4000, c2: 9000, c3: 2000, c4: 9000, c5: 23000 });

    // Pistas explícitas: incluir a pista 3 também desloca c4.
    const duas = planejarMover(doc, { clipeIds: ['c1'], deltaFrames: 100, deslocarSeguintes: true, pistaIds: ['trk-1', 'trk-3'] });
    assert.deepEqual(duas.deslocados.sort(), ['c2', 'c4', 'c5']);
    // Desfazer o gesto inteiro (lote) restaura tudo.
    const { estado, sessao } = sessaoDe(doc);
    sessao.executar(ripple.comando);
    sessao.desfazer();
    assert.deepEqual(estado.doc.clips, doc.clips);
});

test('teclado: dividir no playhead, excluir e duplicar viram comandos aplicáveis', () => {
    const doc = fixture();
    const div = planejarDividirNoQuadro(doc, ['c1'], 3000);
    assert.deepEqual(div.comando, { tipo: 'dividir', clipeId: 'c1', quadro: 3000 });
    assert.equal(aplicarComando(doc, div.comando, { gerarId: criarGeradorIdSequencial('x') }).documento.clips.length, 6);
    assert.equal(planejarDividirNoQuadro(doc, ['c1'], 1000).erro.codigo, CODIGOS_GESTO.QUADRO_FORA_DO_CLIPE);
    assert.equal(planejarDividirNoQuadro(doc, ['c1'], 5000).erro.codigo, CODIGOS_GESTO.QUADRO_FORA_DO_CLIPE);
    assert.equal(planejarDividirNoQuadro(doc, ['c1', 'c2'], 3000).comando.tipo, 'dividir', 'só quem contém o quadro');
    assert.equal(planejarDividirNoQuadro(doc, [], 3000).erro.codigo, CODIGOS_GESTO.SEM_SELECAO);

    assert.equal(aplicarComando(doc, planejarExcluir(['c1', 'c2']).comando).documento.clips.length, 3);
    assert.equal(aplicarComando(doc, planejarDuplicar(['c1']).comando, { gerarId: criarGeradorIdSequencial('y') }).documento.clips.length, 6);
    assert.equal(planejarExcluir([]).ok, false);
});

test('campos numéricos editáveis usam os mesmos comandos e respeitam a validação do documento', () => {
    const doc = fixture();
    const ganho = planejarPropriedade(doc, 'c1', 'gain', '0,5');
    assert.equal(aplicarComando(doc, ganho.comando).documento.clips[0].gain, 0.5);
    const fade = planejarPropriedade(doc, 'c1', 'fadeIn', '200');
    assert.equal(aplicarComando(doc, fade.comando).documento.clips[0].fadeIn, 200);
    const dur = planejarPropriedade(doc, 'c1', 'durationFrames', 1500);
    assert.equal(aplicarComando(doc, dur.comando).documento.clips[0].durationFrames, 1500);
    assert.equal(aplicarComando(doc, dur.comando).documento.clips[0].startFrame, 1000);
    // Duração além da fonte: o comando é montado, mas aplicarComando recusa sem mudar nada.
    const longa = planejarPropriedade(doc, 'c1', 'durationFrames', 900000);
    assert.equal(aplicarComando(doc, longa.comando).ok, false);
    for (const [campo, valor] of [['startFrame', '-1'], ['startFrame', '1.5'], ['startFrame', 'abc'], ['startFrame', ''], ['gain', '-1'], ['durationFrames', '0'], ['nome', '1']]) {
        assert.equal(planejarPropriedade(doc, 'c1', campo, valor).ok, false, `${campo}=${valor}`);
    }
    assert.equal(planejarPropriedade(doc, 'c1', 'startFrame', 1000).erro.codigo, CODIGOS_GESTO.SEM_MUDANCA);
});

test('sessão: somente leitura não grava nem entra no histórico; reiniciar descarta e o aviso existe', () => {
    const doc = fixture();
    const ro = sessaoDe(doc, { somenteLeitura: true });
    const r = ro.sessao.executar(planejarMover(doc, { clipeIds: ['c1'], deltaFrames: 10 }).comando);
    assert.equal(r.ok, false);
    assert.equal(r.erro.codigo, CODIGOS_GESTO.SOMENTE_LEITURA);
    assert.equal(ro.sessao.podeDesfazer(), false);

    const { sessao } = sessaoDe(doc);
    sessao.executar(planejarMover(doc, { clipeIds: ['c1'], deltaFrames: 10 }).comando);
    assert.equal(sessao.podeDesfazer(), true);
    sessao.reiniciar();
    assert.equal(sessao.podeDesfazer(), false);
    assert.equal(sessao.aviso, AVISO_HISTORICO_REABERTURA);
    assert.equal(sessao.desfazer().ok, false);
    // Comando inválido não deixa rastro.
    assert.equal(sessao.executar({ tipo: 'mover', clipeId: 'nao-existe', startFrame: 1 }).ok, false);
    assert.equal(sessao.podeDesfazer(), false);
});

test('atalhos de histórico: Ctrl+Z, Ctrl+Shift+Z e Ctrl+Y', () => {
    const base = { ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
    assert.equal(interpretarAtalhoHistorico({ ...base, key: 'z' }), 'desfazer');
    assert.equal(interpretarAtalhoHistorico({ ...base, key: 'Z', shiftKey: true }), 'refazer');
    assert.equal(interpretarAtalhoHistorico({ ...base, key: 'y' }), 'refazer');
    assert.equal(interpretarAtalhoHistorico({ ...base, ctrlKey: false, metaKey: true, key: 'z' }), 'desfazer');
    assert.equal(interpretarAtalhoHistorico({ ...base, ctrlKey: false, key: 'z' }), null);
    assert.equal(interpretarAtalhoHistorico({ ...base, altKey: true, key: 'z' }), null);
    assert.equal(interpretarAtalhoHistorico({ ...base, key: 'd' }), null);
});
