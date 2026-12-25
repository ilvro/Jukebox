import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DISPONIBILIDADE_FONTE,
    criarGeradorIdSequencial,
    criarMarcador,
    criarProjeto,
} from '../studio/projeto.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { compilarPlano } from '../studio/plano-audio.mjs';
import { criarEnvelopeInstrumentos, lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';
import { planejarImportacaoStems } from '../studio/instrumentos/comparacao.mjs';
import {
    CODIGOS_REGIAO,
    calcularLimitesRegiao,
    comporAudioRegional,
    criarLoopsBordas,
    planejarTrocaRegional,
    validarPublicacaoRegional,
} from '../studio/instrumentos/regiao.mjs';

const SR = 48000;
const COMPASSO_5_INICIO = 384000; // 8 s a 48 kHz
const COMPASSO_8_FIM = 768000;    // 16 s a 48 kHz
const DURACAO_TOTAL = 960000;     // 20 s a 48 kHz

const opcoes = (sufixo = 'reg') => ({ gerarId: criarGeradorIdSequencial(sufixo), agora: () => '2026-12-13T00:00:00.000Z' });
const nota = (id, pitch, startFrame, durationFrames = 24000, extra = {}) => ({
    id,
    pitch,
    startFrame,
    durationFrames,
    velocity: 100,
    channel: 0,
    origin: 'manual',
    ...extra,
});
const cc64 = (id, frame, value, channel = 0) => ({
    id,
    type: 'controle',
    controller: 64,
    frame,
    channel,
    value,
});

/** Cria projeto com stems sincronizados (piano, baixo, bateria) de 20 s a 48 kHz e partitura/tomada opcionais. */
function criarCenarioRegional({
    notas = [
        nota('n1', 60, 400000, 48000),
        nota('n2', 64, 500000, 48000),
        nota('n3', 67, 650000, 48000),
    ],
    controles = [],
    incluirTomada = false,
    avaliacaoTomada = 'aceita',
} = {}) {
    const ger = opcoes();
    const base = criarProjeto({ id: 'prj-reg', markers: [criarMarcador({ id: 'm0', frame: 0 })] }, ger);
    const stem = (chave, papel) => ({
        chave,
        hash: `hash-${chave}`,
        nome: `${chave}.wav`,
        mimeType: 'audio/wav',
        originalSampleRate: SR,
        channels: 2,
        originalFrames: DURACAO_TOTAL,
        papel,
    });
    const imp = planejarImportacaoStems(base, {
        referencia: 'bateria',
        stems: [stem('piano', 'piano'), stem('baixo', 'baixo'), stem('bateria', 'percussao')],
    }, ger);
    assert.equal(imp.ok, true, JSON.stringify(imp.erro));
    const projeto = imp.documento;
    const dados = lerExtensaoInstrumentos(projeto).dados;
    const fontePiano = projeto.sources.find((f) => f.hash === 'hash-piano');
    const grupo = dados.groups[0];

    let tomadaId;
    if (incluirTomada) {
        tomadaId = 'tomada-auto-1';
        dados.takes.push({
            id: tomadaId,
            sourceId: fontePiano.id,
            sourceHash: fontePiano.hash,
            startFrame: COMPASSO_5_INICIO,
            endFrame: COMPASSO_8_FIM,
            sampleRate: SR,
            contextBeforeFrames: 48000,
            contextAfterFrames: 48000,
            protocolVersion: '1.0',
            tool: 'transcritor-teste',
            model: 'modelo-piano-v1',
            weightsHash: 'hash-pesos-v1',
            parameters: { sensibilidade: 0.5 },
            outputHashes: ['hash-saida-tomada'],
            origin: 'estimada',
            evaluation: avaliacaoTomada,
        });
    }

    dados.scores.push({
        id: 'par-reg',
        revision: 1,
        sampleRate: SR,
        origin: 'manual',
        ...(tomadaId ? { sourceTakeId: tomadaId } : {}),
        notes: notas,
        controls: controles,
    });
    projeto.extensions.instrumentos = criarEnvelopeInstrumentos(dados);
    assert.equal(validarProjeto(projeto).valido, true);

    return {
        projeto,
        grupo,
        fontePiano,
        alvo: { grupoId: grupo.id, sourceId: fontePiano.id },
        tomadaId,
    };
}

/** Cria um plano de síntese mínimo coerente com a partitura e duração pedida. */
function criarPlanoFalso({ scoreId = 'par-reg', scoreRevision = 1, duracaoFrames, latencyFrames = 480, tailFrames = 2400 }) {
    return {
        scoreId,
        scoreRevision,
        descriptorHash: 'hash-banco-caixa',
        sampleRate: SR,
        latencyFrames,
        tailFrames,
        lengthFrames: duracaoFrames + latencyFrames,
        voices: [{ noteId: 'n1', startFrame: latencyFrames, endFrame: latencyFrames + 24000 }],
    };
}

test('IN15a: trocar compassos 5–8 (384000..768000) preserva áudio seco fora da região+margens bit-a-bit em comporAudioRegional e nos clipes', () => {
    const fadeInFrames = 1200;
    const fadeOutFrames = 2400;

    // 1. Validação PCM bit-a-bit em comporAudioRegional
    const total = DURACAO_TOTAL;
    const origL = new Float32Array(total);
    const origR = new Float32Array(total);
    const sintL = new Float32Array(total);
    const sintR = new Float32Array(total);
    for (let i = 0; i < total; i++) {
        origL[i] = Math.sin(i * 0.01) * 0.5;
        origR[i] = Math.cos(i * 0.01) * 0.4;
        sintL[i] = 0.25;
        sintR[i] = -0.25;
    }

    const comp = comporAudioRegional({
        originalCanais: [origL, origR],
        sintetizadoCanais: [sintL, sintR],
        startFrame: COMPASSO_5_INICIO,
        endFrame: COMPASSO_8_FIM,
        fadeInFrames,
        fadeOutFrames,
    });
    assert.equal(comp.ok, true);
    assert.equal(comp.inicioFade, COMPASSO_5_INICIO - fadeInFrames);
    assert.equal(comp.fimFade, COMPASSO_8_FIM + fadeOutFrames);

    // Fora de [startFrame - fadeInFrames, endFrame + fadeOutFrames): bit-a-bit idêntico ao original
    const bitsOrigL = new Uint32Array(origL.buffer);
    const bitsOutL = new Uint32Array(comp.canais[0].buffer);
    const bitsOrigR = new Uint32Array(origR.buffer);
    const bitsOutR = new Uint32Array(comp.canais[1].buffer);

    for (let i = 0; i < comp.inicioFade; i += 97) {
        assert.equal(bitsOutL[i], bitsOrigL[i], `L antes da margem divergiu no quadro ${i}`);
        assert.equal(bitsOutR[i], bitsOrigR[i], `R antes da margem divergiu no quadro ${i}`);
    }
    assert.equal(bitsOutL[comp.inicioFade - 1], bitsOrigL[comp.inicioFade - 1]);
    assert.equal(bitsOutL[comp.fimFade], bitsOrigL[comp.fimFade]);
    for (let i = comp.fimFade; i < total; i += 97) {
        assert.equal(bitsOutL[i], bitsOrigL[i], `L depois da margem divergiu no quadro ${i}`);
        assert.equal(bitsOutR[i], bitsOrigR[i], `R depois da margem divergiu no quadro ${i}`);
    }

    // Dentro da região central [384000, 768000): 100% sintetizado, sem duplicação do original
    assert.equal(comp.canais[0][COMPASSO_5_INICIO], 0.25);
    assert.equal(comp.canais[1][COMPASSO_5_INICIO], -0.25);
    assert.equal(comp.canais[0][COMPASSO_8_FIM - 1], 0.25);

    // No meio do fadeIn: mistura suave 50/50 sem pico duplicado
    const meioFadeIn = comp.inicioFade + fadeInFrames / 2;
    assert.ok(Math.abs(comp.canais[0][meioFadeIn] - (origL[meioFadeIn] * 0.5 + 0.25 * 0.5)) < 1e-6);

    // 2. Validação nos clipes do projeto (stem limpo, sem modelo/tomada)
    const cen = criarCenarioRegional();
    const partitura = lerExtensaoInstrumentos(cen.projeto).dados.scores[0];
    const limites = calcularLimitesRegiao({
        partitura,
        selecao: { startFrame: COMPASSO_5_INICIO, endFrame: COMPASSO_8_FIM },
        caudaFrames: 0,
        fadeInFrames,
        fadeOutFrames,
        origemCanal: 'stem-limpo',
    });
    assert.equal(limites.ok, true);
    assert.equal(limites.inicioEfetivo, COMPASSO_5_INICIO - fadeInFrames);
    assert.equal(limites.fimEfetivo, COMPASSO_8_FIM + fadeOutFrames);

    const duracaoSintese = limites.fimEfetivo - limites.inicioEfetivo;
    const plano = criarPlanoFalso({ duracaoFrames: duracaoSintese, latencyFrames: 480, tailFrames: 0 });
    const troca = planejarTrocaRegional(cen.projeto, {
        alvo: cen.alvo,
        scoreId: 'par-reg',
        plano,
        saida: { hash: 'hash-sint-regiao', channels: 2, frames: plano.lengthFrames },
        selecao: { startFrame: COMPASSO_5_INICIO, endFrame: COMPASSO_8_FIM },
        limites,
        fadeInFrames,
        fadeOutFrames,
        origemProcesso: 'manual',
        instrumentoNome: 'Caixa de música',
    }, opcoes());
    assert.equal(troca.ok, true, JSON.stringify(troca.erro));
    assert.equal(validarProjeto(troca.documento).valido, true);

    // Clipe original dividido em exatamente 2 remanescentes: antes e depois da região+margens
    assert.equal(troca.clipesRemanescentes.antes.length, 1);
    assert.equal(troca.clipesRemanescentes.depois.length, 1);
    const clipeAntes = troca.documento.clips.find((c) => c.id === troca.clipesRemanescentes.antes[0]);
    const clipeDepois = troca.documento.clips.find((c) => c.id === troca.clipesRemanescentes.depois[0]);
    const clipeSint = troca.documento.clips.find((c) => c.id === troca.clipeId);

    assert.equal(clipeAntes.startFrame, 0);
    assert.equal(clipeAntes.durationFrames, COMPASSO_5_INICIO - fadeInFrames);
    assert.equal(clipeAntes.sourceOffsetFrame, 0);
    assert.equal(clipeAntes.fadeOut, 0);

    assert.equal(clipeDepois.startFrame, COMPASSO_8_FIM + fadeOutFrames);
    assert.equal(clipeDepois.sourceOffsetFrame, COMPASSO_8_FIM + fadeOutFrames);
    assert.equal(clipeDepois.durationFrames, DURACAO_TOTAL - (COMPASSO_8_FIM + fadeOutFrames));
    assert.equal(clipeDepois.fadeIn, 0);

    assert.equal(clipeSint.startFrame, COMPASSO_5_INICIO - fadeInFrames);
    assert.equal(clipeSint.sourceOffsetFrame, 480);
    assert.equal(clipeSint.durationFrames, duracaoSintese);
    assert.equal(clipeSint.fadeIn, fadeInFrames);
    assert.equal(clipeSint.fadeOut, fadeOutFrames);

    // Sem duplicação da parte na região: em [384000, 768000) o plano de áudio só toca a fonte sintetizada (além de baixo/bateria)
    const planoRegiao = compilarPlano(troca.documento, {
        inicioFrame: COMPASSO_5_INICIO,
        fimFrame: COMPASSO_8_FIM,
        modo: 'escuta',
    });
    assert.equal(planoRegiao.ok, true);
    const fontesNaRegiao = new Set(planoRegiao.eventos.map((e) => e.sourceId));
    assert.equal(fontesNaRegiao.has(cen.fontePiano.id), false, 'piano original não toca dentro da região substituída');
    assert.equal(fontesNaRegiao.has(troca.fonteId), true, 'fonte sintetizada toca na região');
    assert.equal(fontesNaRegiao.size, 3); // baixo, bateria, sintetizado

    // Fora da região (ex.: compassos 1–4): só o piano original toca, sem a pista sintetizada
    const planoAntes = compilarPlano(troca.documento, {
        inicioFrame: 0,
        fimFrame: COMPASSO_5_INICIO - fadeInFrames,
        modo: 'escuta',
    });
    const fontesAntes = new Set(planoAntes.eventos.map((e) => e.sourceId));
    assert.equal(fontesAntes.has(cen.fontePiano.id), true);
    assert.equal(fontesAntes.has(troca.fonteId), false);
});

test('IN15a: nota sustentada e pedal CC64 atravessando bordas inicial e final são contabilizados na margem efetiva', () => {
    const partitura = {
        notes: [
            nota('cruza-ini', 60, 360000, 48000),  // 360000..408000 (cruza 384000)
            nota('interna', 64, 480000, 96000),    // 480000..576000 (interna)
            nota('cruza-fim', 67, 740000, 60000),  // 740000..800000 (cruza 768000)
        ],
        controls: [
            cc64('cc1', 350000, 127), // pedal pressionado antes da entrada
            cc64('cc2', 420000, 0),   // solta dentro da região
            cc64('cc3', 720000, 100), // pressiona novamente antes da saída
            cc64('cc4', 820000, 0),   // fecha depois de 768000 e depois da nota cruza-fim
        ],
    };

    const r = calcularLimitesRegiao({
        partitura,
        selecao: { startFrame: COMPASSO_5_INICIO, endFrame: COMPASSO_8_FIM },
        caudaFrames: 4800,
        fadeInFrames: 1200,
        fadeOutFrames: 2400,
        origemCanal: 'stem-limpo',
    });
    assert.equal(r.ok, true);
    assert.deepEqual(r.notasQueCruzamInicio.map((n) => n.id), ['cruza-ini']);
    assert.deepEqual(r.notasInternas.map((n) => n.id), ['interna']);
    assert.deepEqual(r.notasQueCruzamFim.map((n) => n.id), ['cruza-fim']);

    assert.equal(r.pedalAtivoNaEntrada, true);
    assert.equal(r.pedalAtivoNaSaida, true);
    assert.equal(r.fimPedalFrame, 820000);
    assert.equal(r.pedalSemFechamento, false);

    // Margem efetiva engloba cruza-ini (360000) - fadeIn (1200) e fimPedalFrame (820000) + cauda (4800) + fadeOut (2400)
    assert.equal(r.inicioEfetivo, 360000 - 1200);
    assert.equal(r.fimEfetivo, 820000 + 4800 + 2400);
    assert.equal(r.margemAntesFrames, COMPASSO_5_INICIO - (360000 - 1200));
    assert.equal(r.margemDepoisFrames, (820000 + 4800 + 2400) - COMPASSO_8_FIM);
});

test('IN15a: stem limpo funciona sem modelo nem tomada; origem automática exige tomadaId válida', () => {
    const cen = criarCenarioRegional({ incluirTomada: false });
    const partitura = lerExtensaoInstrumentos(cen.projeto).dados.scores[0];
    const limites = calcularLimitesRegiao({
        partitura,
        selecao: { startFrame: COMPASSO_5_INICIO, endFrame: COMPASSO_8_FIM },
        fadeInFrames: 500,
        fadeOutFrames: 500,
        origemCanal: 'stem-limpo',
    });
    assert.equal(limites.ok, true);

    const plano = criarPlanoFalso({ duracaoFrames: limites.fimEfetivo - limites.inicioEfetivo });
    const basePedido = {
        alvo: cen.alvo,
        scoreId: 'par-reg',
        plano,
        saida: { hash: 'hash-sint-stem', channels: 2, frames: plano.lengthFrames },
        selecao: { startFrame: COMPASSO_5_INICIO, endFrame: COMPASSO_8_FIM },
        limites,
        fadeInFrames: 500,
        fadeOutFrames: 500,
    };

    // Manual sem tomada funciona perfeitamente
    const manual = planejarTrocaRegional(cen.projeto, { ...basePedido, origemProcesso: 'manual' }, opcoes());
    assert.equal(manual.ok, true);
    assert.equal(manual.tomadaId, null);

    // Automática sem tomadaId falha com TOMADA_AUSENTE
    const semTomada = planejarTrocaRegional(cen.projeto, { ...basePedido, origemProcesso: 'automatica' }, opcoes());
    assert.equal(semTomada.ok, false);
    assert.equal(semTomada.erro.codigo, CODIGOS_REGIAO.TOMADA_AUSENTE);

    // Automática com tomada inexistente falha com TOMADA_INEXISTENTE
    const tomadaInexistente = planejarTrocaRegional(cen.projeto, {
        ...basePedido,
        origemProcesso: 'automatica',
        tomadaId: 'nao-existe',
    }, opcoes());
    assert.equal(tomadaInexistente.ok, false);
    assert.equal(tomadaInexistente.erro.codigo, CODIGOS_REGIAO.TOMADA_INEXISTENTE);

    // Automática com tomada rejeitada falha com TOMADA_REJEITADA
    const cenRejeitada = criarCenarioRegional({ incluirTomada: true, avaliacaoTomada: 'rejeitada' });
    const tomadaRejeitada = planejarTrocaRegional(cenRejeitada.projeto, {
        ...basePedido,
        alvo: cenRejeitada.alvo,
        origemProcesso: 'automatica',
        tomadaId: cenRejeitada.tomadaId,
    }, opcoes());
    assert.equal(tomadaRejeitada.ok, false);
    assert.equal(tomadaRejeitada.erro.codigo, CODIGOS_REGIAO.TOMADA_REJEITADA);
});

test('IN15a: acorde misturado exige escolha explícita (ampliar-acorde vs recusar)', () => {
    const partitura = {
        notes: [
            nota('c4', 60, 400000, 48000),
            nota('e4', 64, 400000, 60000), // simultânea e mais longa
            nota('g4', 67, 390000, 50000), // simultânea e começa antes
        ],
        controls: [],
    };
    const entradaBase = {
        partitura,
        selecao: { startFrame: 400000, endFrame: 450000 },
        origemCanal: /** @type {const} */ ('acorde-misturado'),
        notasSelecionadasIds: ['c4'],
    };

    // Sem escolha explícita -> erro estruturado ACORDE_MISTURADO_EXIGE_ESCOLHA
    const semEscolha = calcularLimitesRegiao(entradaBase);
    assert.equal(semEscolha.ok, false);
    assert.equal(semEscolha.erro.codigo, CODIGOS_REGIAO.ACORDE_MISTURADO_EXIGE_ESCOLHA);

    // Escolha 'recusar' -> erro estruturado RECUSADO_PELO_USUARIO
    const recusado = calcularLimitesRegiao({ ...entradaBase, escolhaAcordeMisturado: 'recusar' });
    assert.equal(recusado.ok, false);
    assert.equal(recusado.erro.codigo, CODIGOS_REGIAO.RECUSADO_PELO_USUARIO);

    // Escolha 'ampliar-acorde' -> inclui todo o acorde e expande limites efetivos
    const ampliado = calcularLimitesRegiao({ ...entradaBase, escolhaAcordeMisturado: 'ampliar-acorde' });
    assert.equal(ampliado.ok, true);
    assert.equal(ampliado.acordeMisturadoDetectado, true);
    assert.equal(ampliado.acordeAmpliado, true);
    assert.deepEqual(ampliado.notasDoAcordeIncluidas.map((n) => n.id).sort(), ['c4', 'e4', 'g4']);
    assert.equal(ampliado.inicioEfetivo, 390000);
    assert.equal(ampliado.fimEfetivo, 460000);
});

test('IN15b: criarLoopsBordas gera intervalos prontos para auditoria das emendas com pre/post roll', () => {
    const loops = criarLoopsBordas({
        startFrame: COMPASSO_5_INICIO,
        endFrame: COMPASSO_8_FIM,
        margemAntesFrames: 4800,
        margemDepoisFrames: 9600,
        sampleRate: SR,
        preRollSeg: 1.5,
        postRollSeg: 1.5,
    });
    assert.equal(loops.ok, true);
    assert.equal(loops.bordaInicio.inicioMargemFrame, COMPASSO_5_INICIO - 4800);
    assert.equal(loops.bordaInicio.inicioFrame, COMPASSO_5_INICIO - 4800 - 72000);
    assert.equal(loops.bordaInicio.fimFrame, COMPASSO_5_INICIO + 72000);
    assert.equal(loops.bordaInicio.pontoEmendaFrame, COMPASSO_5_INICIO);

    assert.equal(loops.bordaFim.fimMargemFrame, COMPASSO_8_FIM + 9600);
    assert.equal(loops.bordaFim.inicioFrame, COMPASSO_8_FIM - 72000);
    assert.equal(loops.bordaFim.fimFrame, COMPASSO_8_FIM + 9600 + 72000);
    assert.equal(loops.bordaFim.pontoEmendaFrame, COMPASSO_8_FIM);
});

test('IN15b: desfazer o lote restaura exatamente fonte, clipes originais, pistas e receita anterior', () => {
    const cen = criarCenarioRegional({ incluirTomada: true, avaliacaoTomada: 'aceita' });
    const antes = structuredClone(cen.projeto);
    const limites = {
        inicioEfetivo: COMPASSO_5_INICIO - 1000,
        fimEfetivo: COMPASSO_8_FIM + 2000,
        margemAntesFrames: 1000,
        margemDepoisFrames: 2000,
    };
    const plano = criarPlanoFalso({ duracaoFrames: limites.fimEfetivo - limites.inicioEfetivo });
    const troca = planejarTrocaRegional(cen.projeto, {
        alvo: cen.alvo,
        scoreId: 'par-reg',
        plano,
        saida: { hash: 'hash-sint-undo', channels: 2, frames: plano.lengthFrames },
        selecao: { startFrame: COMPASSO_5_INICIO, endFrame: COMPASSO_8_FIM },
        limites,
        fadeInFrames: 1000,
        fadeOutFrames: 2000,
        origemProcesso: 'automatica',
        tomadaId: cen.tomadaId,
        instrumentoNome: 'Cordas',
    }, opcoes());
    assert.equal(troca.ok, true, JSON.stringify(troca.erro));

    // Confere registro na receita
    const dadosDepois = lerExtensaoInstrumentos(troca.documento).dados;
    const receita = dadosDepois.recipes.find((r) => r.id === troca.receitaId);
    assert.ok(receita);
    assert.deepEqual(receita.parameters.regiao, {
        startFrame: COMPASSO_5_INICIO,
        endFrame: COMPASSO_8_FIM,
        inicioEfetivo: limites.inicioEfetivo,
        fimEfetivo: limites.fimEfetivo,
    });
    assert.equal(receita.parameters.margemAntesFrames, 1000);
    assert.equal(receita.parameters.margemDepoisFrames, 2000);
    assert.equal(receita.parameters.fadeInFrames, 1000);
    assert.equal(receita.parameters.fadeOutFrames, 2000);
    assert.equal(receita.parameters.origemProcesso, 'automatica');
    assert.equal(receita.parameters.tomadaId, cen.tomadaId);

    // Desfazer o lote único restaura exatamente o documento original
    const desfeito = aplicarComando(troca.documento, troca.inversa);
    assert.equal(desfeito.ok, true, JSON.stringify(desfeito.erro));
    assert.deepEqual(desfeito.documento, antes);

    // Refazer volta exatamente ao estado pós-troca
    const refeito = aplicarComando(desfeito.documento, troca.direta);
    assert.equal(refeito.ok, true, JSON.stringify(refeito.erro));
    assert.deepEqual(refeito.documento, troca.documento);
});

test('IN15b: validarPublicacaoRegional bloqueia erro de alinhamento > 1 quadro ou mídia ausente e distingue evidência manual vs automática', () => {
    // 1. Caminho MANUAL
    const cenManual = criarCenarioRegional({ incluirTomada: false });
    const planoM = criarPlanoFalso({ duracaoFrames: COMPASSO_8_FIM - COMPASSO_5_INICIO + 1000 });
    const trocaM = planejarTrocaRegional(cenManual.projeto, {
        alvo: cenManual.alvo,
        scoreId: 'par-reg',
        plano: planoM,
        saida: { hash: 'hash-pub-manual', channels: 2, frames: planoM.lengthFrames },
        selecao: { startFrame: COMPASSO_5_INICIO, endFrame: COMPASSO_8_FIM },
        fadeInFrames: 500,
        fadeOutFrames: 500,
        origemProcesso: 'manual',
    }, opcoes());
    assert.equal(trocaM.ok, true);

    const todasMidiasM = new Set(trocaM.documento.sources.map((s) => s.hash));
    const okManual = validarPublicacaoRegional({
        projeto: trocaM.documento,
        receitaId: trocaM.receitaId,
        alinhamentoMedidoQuadros: 1,
        toleranciaQuadros: 1,
        midiasDisponiveis: todasMidiasM,
    });
    assert.equal(okManual.ok, true);
    assert.equal(okManual.podePublicar, true);
    assert.equal(okManual.evidencia.tipo, 'manual');
    assert.ok(okManual.evidencia.manual);
    assert.equal(okManual.evidencia.automatica, null);

    // Bloqueio por alinhamento > 1 quadro
    const erroAlinhamento = validarPublicacaoRegional({
        projeto: trocaM.documento,
        receitaId: trocaM.receitaId,
        alinhamentoMedidoQuadros: 2,
        toleranciaQuadros: 1,
        midiasDisponiveis: todasMidiasM,
    });
    assert.equal(erroAlinhamento.ok, false);
    assert.equal(erroAlinhamento.podePublicar, false);
    assert.equal(erroAlinhamento.erro.codigo, CODIGOS_REGIAO.ALINHAMENTO_INVALIDO);

    // Bloqueio por mídia ausente no armazenamento
    const semSintetizado = new Set([...todasMidiasM].filter((h) => h !== 'hash-pub-manual'));
    const erroMidia = validarPublicacaoRegional({
        projeto: trocaM.documento,
        receitaId: trocaM.receitaId,
        alinhamentoMedidoQuadros: 0,
        toleranciaQuadros: 1,
        midiasDisponiveis: semSintetizado,
    });
    assert.equal(erroMidia.ok, false);
    assert.equal(erroMidia.podePublicar, false);
    assert.equal(erroMidia.erro.codigo, CODIGOS_REGIAO.MIDIA_AUSENTE);
    assert.ok(erroMidia.midiasAusentes.some((m) => m.hash === 'hash-pub-manual'));

    // Bloqueio por fonte marcada como blob-ausente no documento
    const docBlobAusente = structuredClone(trocaM.documento);
    docBlobAusente.sources.find((s) => s.hash === 'hash-piano').availability = DISPONIBILIDADE_FONTE.BLOB_AUSENTE;
    const erroBlob = validarPublicacaoRegional({
        projeto: docBlobAusente,
        receitaId: trocaM.receitaId,
        alinhamentoMedidoQuadros: 0,
        toleranciaQuadros: 1,
        midiasDisponiveis: todasMidiasM,
    });
    assert.equal(erroBlob.ok, false);
    assert.equal(erroBlob.erro.codigo, CODIGOS_REGIAO.MIDIA_AUSENTE);

    // 2. Caminho AUTOMÁTICO
    const cenAuto = criarCenarioRegional({ incluirTomada: true, avaliacaoTomada: 'aceita' });
    const planoA = criarPlanoFalso({ duracaoFrames: COMPASSO_8_FIM - COMPASSO_5_INICIO + 1000 });
    const trocaA = planejarTrocaRegional(cenAuto.projeto, {
        alvo: cenAuto.alvo,
        scoreId: 'par-reg',
        plano: planoA,
        saida: { hash: 'hash-pub-auto', channels: 2, frames: planoA.lengthFrames },
        selecao: { startFrame: COMPASSO_5_INICIO, endFrame: COMPASSO_8_FIM },
        fadeInFrames: 500,
        fadeOutFrames: 500,
        origemProcesso: 'automatica',
        tomadaId: cenAuto.tomadaId,
    }, opcoes());
    assert.equal(trocaA.ok, true);

    const todasMidiasA = new Set(trocaA.documento.sources.map((s) => s.hash));
    const okAuto = validarPublicacaoRegional({
        projeto: trocaA.documento,
        receitaId: trocaA.receitaId,
        alinhamentoMedidoQuadros: -1,
        toleranciaQuadros: 1,
        midiasDisponiveis: todasMidiasA,
    });
    assert.equal(okAuto.ok, true);
    assert.equal(okAuto.podePublicar, true);
    assert.equal(okAuto.evidencia.tipo, 'automatica');
    assert.equal(okAuto.evidencia.manual, null);
    assert.ok(okAuto.evidencia.automatica);
    assert.equal(okAuto.evidencia.automatica.tomadaId, cenAuto.tomadaId);
    assert.equal(okAuto.evidencia.automatica.ferramenta, 'transcritor-teste');
    assert.equal(okAuto.evidencia.automatica.modelo, 'modelo-piano-v1');
    assert.equal(okAuto.evidencia.automatica.pesosHash, 'hash-pesos-v1');
});
