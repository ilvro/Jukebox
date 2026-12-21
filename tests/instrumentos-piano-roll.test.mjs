import test from 'node:test';
import assert from 'node:assert/strict';

import { criarGeradorIdSequencial } from '../studio/projeto.mjs';
import { criarSessaoEdicao } from '../studio/gestos.mjs';
import { lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';
import { aplicarComandosAsNotas, aplicarComandosNotas, cmd } from '../studio/instrumentos/notas-comandos.mjs';
import { criarRevisaoManual, incorporarAnalise } from '../studio/instrumentos/revisoes.mjs';
import {
    ALTURA_MAX,
    LINHA_PX_MAX,
    LINHA_PX_MIN,
    acaoDaTecla,
    alturaNoY,
    alturasVisiveis,
    campoDoErro,
    chaveEstadoPianoRoll,
    comandosDaEdicaoNumerica,
    descreverNota,
    ehTeclaPreta,
    enquadrarAlturas,
    idsNoRetangulo,
    lerAltura,
    lerEstadoPianoRoll,
    nomeDaAltura,
    normalizarVistaAlturas,
    notaSobPonto,
    passosDaGrade,
    planejarDesenho,
    planejarMover,
    planejarRedimensionar,
    retanguloDaNota,
    rotuloCurtoNota,
    serializarEstadoPianoRoll,
    textoConfianca,
    yDaAltura,
    zoomVertical,
} from '../studio/instrumentos/piano-roll-geometria.mjs';
import { projetoExemplo } from './instrumentos-exemplos.mjs';
import {
    calcularInterpretacao,
    intervalosDePedal,
    parametrosPadraoInterpretacao,
} from '../studio/instrumentos/piano-roll-interpretacao.mjs';

const nota = (id, startFrame, durationFrames, pitch, extra = {}) => ({ id, startFrame, durationFrames, pitch, velocity: 90, channel: 0, origin: 'manual', ...extra });
const vista = { inicioFrame: 0, quadrosPorPixel: 100 };
const va = { topo: 72, linhaPx: 10 };
const SR = 48000;

// ---------- Alturas ----------

test('nomes de altura, teclas pretas e leitura de alturas digitadas', () => {
    assert.equal(nomeDaAltura(60), 'C4');
    assert.equal(nomeDaAltura(61), 'C♯4');
    assert.equal(nomeDaAltura(61, { ascii: true }), 'C#4');
    assert.equal(nomeDaAltura(0), 'C-1');
    assert.equal(nomeDaAltura(127), 'G9');
    assert.deepEqual([...Array(12).keys()].filter((p) => ehTeclaPreta(60 + p)).map((p) => p), [1, 3, 6, 8, 10]);
    assert.equal(lerAltura('60'), 60);
    assert.equal(lerAltura('C4'), 60);
    assert.equal(lerAltura('c#4'), 61);
    assert.equal(lerAltura('Bb2'), 46);
    assert.equal(lerAltura('F♯3'), 54);
    assert.equal(lerAltura('C-1'), 0);
    assert.equal(lerAltura('128'), null);
    assert.equal(lerAltura('H2'), null);
    assert.equal(lerAltura('G#9'), null); // 128
});

test('vista vertical: y↔altura, limites, zoom ancorado e enquadramento', () => {
    // A linha da altura 71 é a primeira (topo 72); a 70 vem logo abaixo.
    assert.equal(yDaAltura(71, va), 0);
    assert.equal(yDaAltura(70, va), 10);
    assert.equal(alturaNoY(0, va), 71);
    assert.equal(alturaNoY(9.99, va), 71);
    assert.equal(alturaNoY(10, va), 70);
    assert.equal(alturaNoY(-5000, va), ALTURA_MAX);
    assert.equal(alturaNoY(1e6, va), 0);
    assert.deepEqual(alturasVisiveis(va, 100), { min: 62, max: 71 });
    // topo nunca passa de 128 nem deixa a faixa visível sair de 0.
    assert.equal(normalizarVistaAlturas({ topo: 500, linhaPx: 10 }, 100).topo, 128);
    assert.equal(normalizarVistaAlturas({ topo: 2, linhaPx: 10 }, 100).topo, 10);
    assert.equal(normalizarVistaAlturas({ topo: 60, linhaPx: 1 }, 100).linhaPx, LINHA_PX_MIN);
    assert.equal(normalizarVistaAlturas({ topo: 60, linhaPx: 99 }, 100).linhaPx, LINHA_PX_MAX);
    // Zoom ancorado: a altura sob o y de âncora fica no lugar.
    const z = zoomVertical(va, 20, 45, 300);
    assert.equal(alturaNoY(45, z), alturaNoY(45, va));
    // Enquadrar centraliza a faixa.
    const e = enquadrarAlturas({ topo: 100, linhaPx: 10 }, 60, 64, 200);
    const vis = alturasVisiveis(e, 200);
    assert.ok(vis.min < 60 && vis.max > 64, JSON.stringify(vis));
});

// ---------- Hit-test ----------

test('retângulo da nota, hit-test com borda direita, prioridade da seleção e retângulo de seleção', () => {
    const a = nota('a', 1000, 2000, 70); // x 10..30, y 10..20
    const b = nota('b', 1000, 2000, 70); // idêntica e desenhada depois
    assert.deepEqual(retanguloDaNota(a, vista, va), { x: 10, y: 10, w: 20, h: 10 });
    assert.deepEqual(notaSobPonto([a, b], 15, 15, vista, va), { id: 'b', zona: 'corpo' });
    assert.deepEqual(notaSobPonto([a, b], 15, 15, vista, va, { prioridade: new Set(['a']) }), { id: 'a', zona: 'corpo' });
    assert.deepEqual(notaSobPonto([a], 28, 15, vista, va), { id: 'a', zona: 'borda' });
    assert.equal(notaSobPonto([a], 31, 15, vista, va), null);
    assert.equal(notaSobPonto([a], 15, 21, vista, va), null);
    // Nota estreita ganha 4 px de área e nunca vira borda.
    const curta = nota('c', 1000, 50, 70);
    assert.deepEqual(notaSobPonto([curta], 13, 15, vista, va), { id: 'c', zona: 'corpo' });
    const notas = [a, nota('d', 5000, 1000, 68), nota('e', 9000, 1000, 60)];
    assert.deepEqual(idsNoRetangulo(notas, { x0: 60, y0: 40, x1: 5, y1: 5 }, vista, va).sort(), ['a', 'd']);
});

// ---------- Mouse e teclado produzem os mesmos comandos ----------

test('arrastar um passo/semitom gera o mesmo comando que a seta correspondente', () => {
    const notas = [nota('a', 4800, 2400, 60), nota('b', 9600, 2400, 64)];
    const selecao = new Set(['a', 'b']);
    const passos = passosDaGrade(vista.quadrosPorPixel, SR);
    const tecla = (key, extra = {}) => acaoDaTecla({ key, ...extra }, { notas, selecao, passos });

    const direita = tecla('ArrowRight');
    const mouseDireita = planejarMover(notas, notas[0], passos.fino / vista.quadrosPorPixel, 0, vista, va);
    assert.deepEqual(direita.comandos, mouseDireita.comandos);
    assert.deepEqual(direita.comandos, [cmd.mover(['a', 'b'], { deltaFrames: passos.fino })]);

    const acima = tecla('ArrowUp');
    const mouseAcima = planejarMover(notas, notas[0], 0, -va.linhaPx, vista, va);
    assert.deepEqual(acima.comandos, mouseAcima.comandos);
    assert.deepEqual(acima.comandos, [cmd.mover(['a', 'b'], { deltaPitch: 1 })]);
    assert.deepEqual(tecla('ArrowDown', { shiftKey: true }).comandos, [cmd.mover(['a', 'b'], { deltaPitch: -12 })]);
    assert.deepEqual(tecla('ArrowRight', { shiftKey: true }).comandos, [cmd.mover(['a', 'b'], { deltaFrames: passos.grosso })]);
    assert.deepEqual(tecla('ArrowLeft', { shiftKey: true }).comandos, [cmd.mover(['a', 'b'], { deltaFrames: -4800 })]); // travado no quadro 0

    const alonga = tecla('ArrowRight', { altKey: true });
    const mouseAlonga = planejarRedimensionar(notas, notas[0], passos.fino / vista.quadrosPorPixel, vista);
    assert.deepEqual(alonga.comandos, mouseAlonga.comandos);
    assert.deepEqual(alonga.comandos, [cmd.editar(['a', 'b'], { deltaDurationFrames: passos.fino })]);
});

test('gestos travam nos limites do domínio em vez de pedir um comando recusado', () => {
    const notas = [nota('a', 300, 2400, 126), nota('b', 9600, 100, 60)];
    // Arrastar muito para a esquerda e para cima: começa no quadro 0 e para na altura 127.
    const m = planejarMover(notas, notas[0], -1e6, -1e6, vista, va);
    assert.deepEqual([m.deltaFrames, m.deltaPitch], [-300, 1]);
    assert.equal(aplicarComandosAsNotas(notas, m.comandos).ok, true);
    // Encurtar demais: a mais curta fica com 1 quadro.
    const r = planejarRedimensionar(notas, notas[0], -1e6, vista);
    assert.equal(r.deltaDurationFrames, -99);
    assert.equal(aplicarComandosAsNotas(notas, r.comandos).ok, true);
    // Sem mudança: null.
    assert.equal(planejarMover(notas, notas[0], 0.004, 0.2, vista, va), null);
    // Teclado no limite vira aviso, não comando.
    const passos = passosDaGrade(vista.quadrosPorPixel, SR);
    const ctx = { notas: [nota('t', 0, 100, 127)], selecao: new Set(['t']), passos };
    assert.equal(acaoDaTecla({ key: 'ArrowUp' }, ctx).tipo, 'aviso');
    assert.equal(acaoDaTecla({ key: 'ArrowLeft' }, ctx).tipo, 'aviso');
    assert.equal(acaoDaTecla({ key: '+' }, { ...ctx, notas: [nota('t', 0, 100, 60, { velocity: 127 })] }).tipo, 'aviso');
    assert.deepEqual(acaoDaTecla({ key: '+' }, { ...ctx, notas: [nota('t', 0, 100, 60, { velocity: 122 })] }).comandos, [cmd.editar(['t'], { deltaVelocity: 5 })]);
    assert.equal(acaoDaTecla({ key: 'ArrowUp' }, { ...ctx, selecao: new Set() }).tipo, 'aviso');
});

test('mover com grade encaixa o início da nota agarrada', () => {
    const notas = [nota('a', 1234, 2400, 60)];
    const m = planejarMover(notas, notas[0], 30, 0, vista, va, { grade: 2400 });
    assert.equal(notas[0].startFrame + m.deltaFrames, 4800);
});

test('desenho: clique usa a duração padrão, arrasto define o intervalo, grade encaixa', () => {
    const clique = planejarDesenho({ x0: 50, y0: 15, x1: 51 }, vista, va, { duracaoPadrao: 9600 });
    assert.deepEqual(clique.nota, { startFrame: 5000, durationFrames: 9600, pitch: 70, velocity: 96, channel: 0 });
    assert.deepEqual(clique.comandos, [cmd.adicionar([clique.nota])]);
    const arrasto = planejarDesenho({ x0: 80, y0: 5, x1: 20 }, vista, va, { duracaoPadrao: 1, velocity: 70, channel: 3 });
    assert.deepEqual(arrasto.nota, { startFrame: 2000, durationFrames: 6000, pitch: 71, velocity: 70, channel: 3 });
    const grade = planejarDesenho({ x0: 13, y0: 5, x1: 61 }, vista, va, { duracaoPadrao: 1, grade: 2400 });
    assert.deepEqual([grade.nota.startFrame, grade.nota.durationFrames], [0, 7200]);
});

test('teclado: apagar, duplicar depois da seleção, navegar e selecionar todas', () => {
    const notas = [nota('a', 0, 1000, 60), nota('b', 500, 1000, 64), nota('c', 4000, 100, 67)];
    const passos = { fino: 100, grosso: 1000 };
    const ctx = { notas, selecao: new Set(['a', 'b']), foco: 'b', passos };
    assert.deepEqual(acaoDaTecla({ key: 'Delete' }, ctx).comandos, [cmd.apagar(['a', 'b'])]);
    const dup = acaoDaTecla({ key: 'd', ctrlKey: true }, ctx);
    assert.equal(dup.selecionarCriadas, true);
    assert.deepEqual(dup.comandos, [cmd.adicionar([
        { startFrame: 1500, durationFrames: 1000, pitch: 60, velocity: 90, channel: 0 },
        { startFrame: 2000, durationFrames: 1000, pitch: 64, velocity: 90, channel: 0 },
    ])]);
    assert.deepEqual(acaoDaTecla({ key: 'ArrowRight', ctrlKey: true }, ctx), { tipo: 'selecionar', ids: ['c'], foco: 'c' });
    assert.deepEqual(acaoDaTecla({ key: 'ArrowRight', ctrlKey: true, shiftKey: true }, ctx).ids.sort(), ['a', 'b', 'c']);
    assert.deepEqual(acaoDaTecla({ key: 'ArrowLeft', ctrlKey: true }, { ...ctx, selecao: new Set(), foco: null }), { tipo: 'selecionar', ids: ['c'], foco: 'c' });
    assert.deepEqual(acaoDaTecla({ key: 'a', ctrlKey: true }, ctx).ids, ['a', 'b', 'c']);
    assert.equal(acaoDaTecla({ key: 'x' }, ctx), null);
    assert.equal(acaoDaTecla({ key: 'z', ctrlKey: true }, ctx), null); // desfazer é do editor
});

// ---------- Edição numérica ----------

test('edição numérica vira um lote; o canal troca preservando id e confiança', () => {
    const n = nota('a', 4800, 2400, 60, { confidence: 0.8 });
    const r = comandosDaEdicaoNumerica(n, { inicio: '0.2s', duracao: '4800', altura: 'D4', velocidade: '100', canal: '0' }, SR);
    assert.deepEqual(r, { ok: true, comandos: [cmd.mover(['a'], { deltaFrames: 4800, deltaPitch: 2 }), cmd.editar(['a'], { durationFrames: 4800, velocity: 100 })] });
    const ap = aplicarComandosAsNotas([n], r.comandos);
    assert.deepEqual(ap.notas[0], { id: 'a', startFrame: 9600, durationFrames: 4800, pitch: 62, velocity: 100, channel: 0, origin: 'manual', confidence: 0.8 });

    const canal = comandosDaEdicaoNumerica(n, { canal: '9' }, SR);
    assert.deepEqual(canal.comandos, [cmd.editar(['a'], { channel: 9 })]);
    const apc = aplicarComandosAsNotas([nota('z', 0, 10, 40), n], canal.comandos);
    assert.equal(apc.ok, true);
    assert.deepEqual(apc.notas.find((x) => x.id === 'a'), { ...n, channel: 9, origin: 'manual' });

    assert.deepEqual(comandosDaEdicaoNumerica(n, { inicio: '4800', altura: '60' }, SR), { ok: true, comandos: [] });
    assert.equal(comandosDaEdicaoNumerica(n, { altura: 'X9' }, SR).campo, 'altura');
    assert.equal(comandosDaEdicaoNumerica(n, { inicio: 'abc' }, SR).campo, 'inicio');
    // Fora da faixa: vai para o domínio, que recusa com a mensagem e o código ligados ao campo.
    const fora = comandosDaEdicaoNumerica(n, { velocidade: '200' }, SR);
    const recusa = aplicarComandosAsNotas([n], fora.comandos);
    assert.equal(recusa.ok, false);
    assert.equal(campoDoErro(recusa.erro.codigo), 'velocidade');
    assert.equal(campoDoErro(aplicarComandosAsNotas([n], comandosDaEdicaoNumerica(n, { inicio: '-5' }, SR).comandos).erro.codigo), 'inicio');
    assert.equal(campoDoErro(aplicarComandosAsNotas([n], comandosDaEdicaoNumerica(n, { canal: '16' }, SR).comandos).erro.codigo), 'canal');
    assert.equal(campoDoErro(aplicarComandosAsNotas([n], comandosDaEdicaoNumerica(n, { altura: '128' }, SR).comandos).erro.codigo), 'altura');
});

test('confiança aparece como texto; ausência não vira certeza', () => {
    assert.equal(textoConfianca({ origin: 'inferida', confidence: 0.82 }), 'confiança 82%');
    assert.equal(textoConfianca({ origin: 'inferida' }), 'confiança não informada');
    assert.equal(textoConfianca({ origin: 'manual' }), 'manual');
    assert.equal(rotuloCurtoNota(nota('a', 0, 1, 60, { origin: 'inferida', confidence: 0.5 })), 'C4 · 50%');
    assert.equal(rotuloCurtoNota(nota('a', 0, 1, 61, { origin: 'inferida' })), 'C#4 · ?');
    assert.match(descreverNota(nota('a', 48000, 24000, 61, { origin: 'inferida', confidence: 0.4 }), SR), /C#4 \(61\).*0:01\.000.*24000 quadros.*inferida, confiança 40%/);
});

// ---------- Documento, sessão e histórico ----------

function cenario() {
    const gerarId = criarGeradorIdSequencial('g');
    const a = incorporarAnalise(projetoExemplo(), {
        take: { sourceId: 'src-a', sourceHash: 'hash-a', startFrame: 0, endFrame: 96000, sampleRate: 48000, protocolVersion: '1', tool: 'bp', parameters: {}, origin: 'estimada' },
        score: { notes: [{ id: 'n1', startFrame: 0, durationFrames: 24000, pitch: 48, velocity: 80, channel: 0, confidence: 0.7 }], controls: [] },
    }, { gerarId });
    assert.equal(a.ok, true);
    const m = criarRevisaoManual(a.documento, a.scoreId, { gerarId, id: 'manual' });
    assert.equal(m.ok, true);
    let doc = m.documento;
    const sessao = criarSessaoEdicao({ obterDocumento: () => doc, registrar: (d) => { doc = d; return true; } });
    return { sessao, doc: () => doc, brutaId: a.scoreId };
}
const notasDe = (doc, id) => lerExtensaoInstrumentos(doc).dados.scores.find((p) => p.id === id).notes;

test('um gesto = uma entrada de histórico; desfazer restaura; bruta recusa', () => {
    const { sessao, doc, brutaId } = cenario();
    const passos = { fino: 100, grosso: 1000 };
    const ctx = () => ({ notas: notasDe(doc(), 'manual'), selecao: new Set(['n1']), passos });
    // Mouse: mover uma oitava acima (corrige a oitava).
    const mouse = planejarMover(ctx().notas, ctx().notas[0], 0, -12 * va.linhaPx, vista, va);
    const r1 = aplicarComandosNotas(doc(), 'manual', mouse.comandos);
    assert.equal(sessao.executar(r1.direta, mouse.rotulo).ok, true);
    // Teclado: Shift+↓ desfaz o mesmo efeito com o mesmo tipo de comando.
    const tecla = acaoDaTecla({ key: 'ArrowDown', shiftKey: true }, ctx());
    const r2 = aplicarComandosNotas(doc(), 'manual', tecla.comandos);
    assert.equal(sessao.executar(r2.direta, tecla.rotulo).ok, true);
    assert.equal(notasDe(doc(), 'manual')[0].pitch, 48);
    sessao.desfazer();
    assert.equal(notasDe(doc(), 'manual')[0].pitch, 60);
    sessao.desfazer();
    assert.equal(notasDe(doc(), 'manual')[0].pitch, 48);
    assert.equal(sessao.podeDesfazer(), false);
    // A inferência bruta continua intacta e recusa comandos.
    assert.equal(notasDe(doc(), brutaId)[0].origin, 'inferida');
    const bruta = aplicarComandosNotas(doc(), brutaId, mouse.comandos);
    assert.equal(bruta.ok, false);
    assert.equal(bruta.erro.codigo, 'PARTITURA_BRUTA_IMUTAVEL');
});

// ---------- Persistência da vista ----------

test('estado da vista do piano roll: ida e volta tolerante, fora do documento', () => {
    assert.equal(chaveEstadoPianoRoll('p1'), 'jukebox-studio-piano-roll:p1');
    const texto = serializarEstadoPianoRoll({ scoreId: 's1', linhaPx: 18, topo: 77.5, aberto: true, timbre: 'cordas-teste', ondaTrackId: 't1', grade: true, ferramenta: 'selecao' });
    assert.deepEqual(lerEstadoPianoRoll(texto, { scoreIds: ['s1'], trackIds: ['t1'] }), { scoreId: 's1', linhaPx: 18, topo: 77.5, aberto: true, timbre: 'cordas-teste', ondaTrackId: 't1', grade: true, ferramenta: 'selecao' });
    const semRefs = lerEstadoPianoRoll(texto, { scoreIds: [], trackIds: [] });
    assert.equal(semRefs.scoreId, null);
    assert.equal(semRefs.ondaTrackId, null);
    assert.equal(lerEstadoPianoRoll('{"v":9}'), null);
    assert.equal(lerEstadoPianoRoll('nada'), null);
    assert.equal(lerEstadoPianoRoll(serializarEstadoPianoRoll({ linhaPx: 999 })).linhaPx, LINHA_PX_MAX);
});

// ---------- Painel de interpretação (IN12 na UI) ----------

test('painel de interpretação: prévia de quantizar, notas curtas, pedal, dinâmica e monofonia', () => {
    const notas = [
        nota('n1', 1200, 1000, 60, { velocity: 80 }),   // curta (< 50ms = 2400q)
        nota('n2', 1200, 12000, 64, { velocity: 100 }), // sobrepõe n1 (acorde)
        nota('n3', 24100, 12000, 67, { velocity: 90 }),
    ];
    const ctx = { notas, controles: [], ids: undefined, sampleRate: SR, selecaoRegua: null };
    const base = parametrosPadraoInterpretacao();

    // Quantizar com força 0 é neutro e não muda nada.
    const q0 = calcularInterpretacao('quantizar', { ...base, forca: '0', grade: '0.125s' }, ctx);
    assert.equal(q0.ok, true);
    if (q0.ok) {
        assert.equal(q0.neutra, true);
        assert.equal(q0.afetadas.size, 0);
    }

    // Quantizar com força 1 puxa ataques para múltiplos de 6000q (0.125s).
    const q1 = calcularInterpretacao('quantizar', { ...base, forca: '1', grade: '0.125s' }, ctx);
    assert.equal(q1.ok, true);
    if (q1.ok) {
        assert.equal(q1.neutra, false);
        assert.equal(q1.previa.notas.find((n) => n.id === 'n3')?.startFrame, 24000);
    }

    // Remover notas curtas lista a removida com nome da altura.
    const curtas = calcularInterpretacao('curtas', { ...base, limiar: '50ms' }, ctx);
    assert.equal(curtas.ok, true);
    if (curtas.ok) {
        assert.deepEqual(curtas.removidas.map((n) => n.id), ['n1']);
        assert.ok(curtas.linhas.some((l) => l.includes('C4')));
    }

    // Dinâmica fora de 1..127 com limite=recusar aponta a nota problemática; com clamp lista limitada.
    const dRec = calcularInterpretacao('dinamica', { ...base, offset: '50', limite: 'recusar' }, ctx);
    assert.equal(dRec.ok, false);
    if (!dRec.ok) assert.ok(dRec.problemas.includes('n2'));
    const dClamp = calcularInterpretacao('dinamica', { ...base, offset: '50', limite: 'clamp' }, ctx);
    assert.equal(dClamp.ok, true);
    if (dClamp.ok) assert.ok(dClamp.linhas.some((l) => l.includes('Limitada:')));

    // Monofonia detecta o acorde n1+n2 e prepara cópia com voz principal aguda (n2).
    const mono = calcularInterpretacao('monofonia', { ...base, criterio: 'aguda' }, ctx);
    assert.equal(mono.ok, true);
    if (mono.ok) {
        assert.equal(mono.acordes.length, 1);
        assert.deepEqual(mono.removidas.map((n) => n.id), ['n1']);
        assert.equal(mono.opcoesCopia?.criterio, 'aguda');
    }

    // Gerar pedal e extrair intervalos para a faixa visual.
    const ped = calcularInterpretacao('gerar-pedal', { ...base, canal: '0', periodo: '0.5s', liberar: '10ms' }, ctx);
    assert.equal(ped.ok, true);
    if (ped.ok) {
        const ivs = intervalosDePedal(ped.previa.controles);
        assert.ok(ivs.length >= 1);
        assert.ok(ivs.every((i) => i.up !== null && i.up > i.down));
    }
});
