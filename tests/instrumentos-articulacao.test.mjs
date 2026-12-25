import test from 'node:test';
import assert from 'node:assert/strict';

import { criarGeradorIdSequencial } from '../studio/projeto.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { lerExtensaoInstrumentos, validarDocumentoInstrumentos } from '../studio/instrumentos/documento.mjs';
import { aplicarComandoExtensaoInstrumentos } from '../studio/instrumentos/revisoes.mjs';
import {
    CC_MODULACAO,
    CODIGOS_ARTICULACAO as K,
    PERFIS_ARTICULACAO,
    aplicarAdaptacaoArticulacaoReversivel,
    planejarAdaptacaoArticulacao,
    resolverPerfilArticulacao,
} from '../studio/instrumentos/articulacao.mjs';
import { dadosExemplo, projetoExemplo } from './instrumentos-exemplos.mjs';

const SR = 48000;
const nota = (id, startFrame, durationFrames, pitch, extra = {}) => ({
    id,
    startFrame,
    durationFrames,
    pitch,
    velocity: 88,
    channel: 0,
    origin: 'manual',
    ...extra,
});

const criarPartitura = (notes, controls = [], extra = {}) => ({
    id: 'par-teste',
    revision: 1,
    sampleRate: SR,
    origin: 'manual',
    notes,
    controls,
    ...extra,
});

const lerDados = (doc) => {
    const leitura = lerExtensaoInstrumentos(doc);
    assert.equal(leitura.estado, 'suportada');
    return leitura.dados;
};

// ---------- Piano -> Cordas ----------

test('piano -> cordas: registra limites de extensão, aplica ataque lento, legato e vibrato sem mutar entrada', () => {
    const notasOriginais = [
        nota('n1', 0, 24000, 36),       // C2 (abaixo de 40) + na origem 0 (ataque limitado)
        nota('n2', 30000, 24000, 60),   // C4 (dentro da extensão)
        nota('n3', 60000, 24000, 100),  // E7 (acima de 96)
    ];
    const partitura = criarPartitura(notasOriginais, [
        { id: 'c-orig', type: 'controle', controller: 64, frame: 500, channel: 0, value: 127 },
    ]);
    const copiaAntes = structuredClone(partitura);

    const plano = planejarAdaptacaoArticulacao({
        partitura,
        perfil: 'cordas',
        politicaExtensao: 'registrar-limite',
    });

    assert.equal(plano.ok, true);
    // Nunca muta partitura original
    assert.deepEqual(partitura, copiaAntes);

    // Extensão: detecta n1 (36 < 40) e n3 (100 > 96), mantendo ambas sem descarte
    assert.equal(plano.notasForaExtensao.length, 2);
    assert.deepEqual(
        plano.notasForaExtensao.map((x) => [x.id, x.direcao, x.pitchOriginal, x.pitchFinal]),
        [
            ['n1', 'abaixo', 36, 36],
            ['n3', 'acima', 100, 100],
        ],
    );
    assert.equal(plano.notas.length, 3);
    assert.ok(plano.limites.some((l) => l.codigo === K.EXTENSAO_EXCEDIDA && l.notaId === 'n1'));
    assert.ok(plano.limites.some((l) => l.codigo === K.EXTENSAO_EXCEDIDA && l.notaId === 'n3'));

    // Legato: n1 (0..24000) estendida até início de n2 (30000) -> duração 30000
    // Ataque lento (65ms = 3120 quadros): n1 em 0 fica limitada na origem; n2 (30000 -> 26880), n3 (60000 -> 56880)
    const n1 = plano.notas.find((n) => n.id === 'n1');
    const n2 = plano.notas.find((n) => n.id === 'n2');
    const n3 = plano.notas.find((n) => n.id === 'n3');
    assert.equal(n1.startFrame, 0);
    assert.equal(n1.durationFrames, 30000);
    assert.ok(plano.limites.some((l) => l.codigo === K.ATAQUE_LIMITADO_ORIGEM && l.notaId === 'n1'));
    assert.equal(n2.startFrame, 30000 - 3120);
    assert.equal(n2.startFrame + n2.durationFrames, 60000); // legato até n3 + fim preservado
    assert.equal(n3.startFrame, 60000 - 3120);
    assert.equal(n3.startFrame + n3.durationFrames, 84000);

    // Vibrato: controles CC1 gerados deterministicamente, preservando controle original
    assert.ok(plano.controles.some((c) => c.id === 'c-orig'));
    const cc1 = plano.controles.filter((c) => c.type === 'controle' && c.controller === CC_MODULACAO);
    assert.equal(cc1.length, 6); // on + off por nota
    assert.ok(cc1.some((c) => c.value > 0));
    assert.ok(cc1.some((c) => c.value === 0));
});

test('piano -> cordas com transpor-oitava transpõe mínimo de oitavas sem descartar notas', () => {
    const partitura = criarPartitura([
        nota('grave', 10000, 12000, 28), // E1 -> +12 = 40 (E2, 1 oitava)
        nota('aguda', 30000, 12000, 108), // C8 -> -12 = 96 (C7, -1 oitava)
    ]);
    const plano = planejarAdaptacaoArticulacao({
        partitura,
        perfil: 'cordas',
        politicaExtensao: 'transpor-oitava',
    });
    assert.equal(plano.ok, true);
    assert.equal(plano.notas.find((n) => n.id === 'grave').pitch, 40);
    assert.equal(plano.notas.find((n) => n.id === 'aguda').pitch, 96);
    assert.deepEqual(
        plano.notasForaExtensao.map((x) => [x.id, x.oitavasTranspostas, x.pitchFinal]),
        [
            ['grave', 1, 40],
            ['aguda', -1, 96],
        ],
    );
    assert.ok(plano.avisos.every((a) => a.codigo === K.EXTENSAO_TRANSPOSTA));
});

test('piano -> cordas: frase longa exige prévia de respiração (RESPIRACAO_REQUER_PREVIA) e só aplica após confirmação', () => {
    // Cordas tem respiracaoMaxSeg = 8s (384000 quadros a 48kHz).
    // Criamos uma frase contínua de 10 segundos (480000 quadros).
    const partitura = criarPartitura([
        nota('f1', 0, 240000, 60),       // 0s..5s
        nota('f2', 240000, 240000, 62),  // 5s..10s -> excede 8s
    ]);

    const bloqueado = planejarAdaptacaoArticulacao({
        partitura,
        perfil: 'cordas',
        confirmarRespiracao: false,
    });
    assert.equal(bloqueado.ok, false);
    assert.equal(bloqueado.erro.codigo, K.RESPIRACAO_REQUER_PREVIA);
    assert.equal(bloqueado.previaRespiracao.length, 1);
    assert.equal(bloqueado.previaRespiracao[0].notaId, 'f2');
    assert.ok(bloqueado.previaRespiracao[0].encurtamentoFrames > 0);
    assert.ok(bloqueado.previaRespiracao[0].duracaoDepoisFrames >= 1);

    // Após confirmar prévia, aplica o encurtamento e registra aviso
    const confirmado = planejarAdaptacaoArticulacao({
        partitura,
        perfil: 'cordas',
        confirmarRespiracao: true,
    });
    assert.equal(confirmado.ok, true);
    assert.equal(confirmado.previaRespiracao.length, 1);
    assert.ok(confirmado.avisos.some((a) => a.codigo === K.RESPIRACAO_APLICADA && a.notaId === 'f2'));
    const f2 = confirmado.notas.find((n) => n.id === 'f2');
    // Fim de f2 foi encurtado para respeitar limite de 8s (384000)
    assert.equal(f2.startFrame + f2.durationFrames, 384000);
});

// ---------- Baixo -> Sintetizador-baixo ----------

test('baixo -> sintetizador-baixo: registra limites de extensão, aplica legato e glide via pitch-bend', () => {
    const partitura = criarPartitura([
        nota('b1', 0, 20000, 24),       // C1 (abaixo de 28)
        nota('b2', 24000, 24000, 40),   // E2 (salto de -16 semitons -> limitado a ±2 semitons)
        nota('b3', 48000, 24000, 42),   // F#2 (salto de -2 semitons -> dentro do alcance)
        nota('b4', 72000, 24000, 72),   // C5 (acima de 67)
    ]);

    const plano = planejarAdaptacaoArticulacao({
        partitura,
        perfil: 'sintetizador-baixo',
    });
    assert.equal(plano.ok, true);

    // Extensão 28..67
    assert.deepEqual(
        plano.notasForaExtensao.map((x) => [x.id, x.direcao]),
        [
            ['b1', 'abaixo'],
            ['b4', 'acima'],
        ],
    );

    // Legato: b1 (0..20000) estendida até 24000
    assert.equal(plano.notas.find((n) => n.id === 'b1').durationFrames, 24000);

    // Glide via pitch-bend (35ms = 1680 quadros)
    const bends = plano.controles.filter((c) => c.type === 'pitch-bend');
    assert.equal(bends.length, 6); // b2, b3 e b4 têm início + retorno ao centro (0)
    assert.ok(plano.limites.some((l) => l.codigo === K.GLIDE_LIMITADO_BEND && l.notaId === 'b2'));

    // b3 veio de pitch 40 -> 42 (deltaSemitons = -2, exatamente -alcance -> bendInicial = -8191)
    const bendB3Ini = bends.find((c) => c.frame === 48000);
    const bendB3Fim = bends.find((c) => c.frame === 48000 + 1680);
    assert.equal(bendB3Ini.value, -8191);
    assert.equal(bendB3Fim.value, 0);

    // Sem vibrato e sem respiração no sintetizador-baixo
    assert.equal(plano.controles.filter((c) => c.type === 'controle' && c.controller === CC_MODULACAO).length, 0);
    assert.deepEqual(plano.previaRespiracao, []);
});

// ---------- Perfil neutro ----------

test('perfil neutro: conserva notas e controles bit-a-bit idênticos', () => {
    const partitura = criarPartitura(
        [
            nota('x1', 0, 500000, 21, { origin: 'inferida', confidence: 0.72 }),
            nota('x2', 520000, 12000, 108, { origin: 'manual' }),
        ],
        [
            { id: 'ctrl-1', type: 'pitch-bend', frame: 120, channel: 0, value: 400 },
            { id: 'ctrl-2', type: 'controle', controller: 64, frame: 300, channel: 0, value: 127 },
        ],
    );

    const plano = planejarAdaptacaoArticulacao({ partitura, perfil: 'neutro' });
    assert.equal(plano.ok, true);
    assert.equal(plano.neutro, true);
    assert.equal(plano.semMudanca, true);
    assert.deepEqual(plano.notas, partitura.notes);
    assert.deepEqual(plano.controles, partitura.controls);
    assert.deepEqual(plano.notasForaExtensao, []);
    assert.deepEqual(plano.previaRespiracao, []);
    assert.deepEqual(plano.limites, []);
    assert.notEqual(plano.notas, partitura.notes);
});

// ---------- Frase parcial ----------

test('transformação por frase parcial: notas externas permanecem bit-a-bit intactas', () => {
    const externaAntes = nota('ext-1', 0, 10000, 30, { origin: 'inferida', confidence: 0.9 }); // fora da extensão cordas
    const dentro1 = nota('in-1', 48000, 10000, 60);
    const dentro2 = nota('in-2', 62000, 10000, 64);
    const externaDepois = nota('ext-2', 120000, 10000, 105, { origin: 'inferida', confidence: 0.85 }); // fora da extensão

    const partitura = criarPartitura([externaAntes, dentro1, dentro2, externaDepois]);
    const plano = planejarAdaptacaoArticulacao({
        partitura,
        perfil: 'cordas',
        frase: { startFrame: 48000, endFrame: 96000 },
    });

    assert.equal(plano.ok, true);
    // Notas externas permanecem exatamente iguais
    assert.deepEqual(plano.notas.find((n) => n.id === 'ext-1'), externaAntes);
    assert.deepEqual(plano.notas.find((n) => n.id === 'ext-2'), externaDepois);
    // Notas externas fora da extensão não entram no relatório da frase
    assert.deepEqual(plano.notasForaExtensao, []);
    // Notas internas foram adaptadas (ataque lento + legato + vibrato)
    const adapt1 = plano.notas.find((n) => n.id === 'in-1');
    assert.ok(adapt1.startFrame < dentro1.startFrame);
    assert.equal(plano.controlesAdicionados.length, 4); // CC1 on/off só para in-1 e in-2
});

// ---------- Reversibilidade e desfazer ----------

test('aplicarAdaptacaoArticulacaoReversivel: desfazer (inversa) restaura notas e controles exatos', () => {
    const dados = dadosExemplo();
    const parManual = dados.scores.find((s) => s.id === 'par-2');
    parManual.notes = [
        nota('m1', 10000, 20000, 36),
        nota('m2', 36000, 20000, 62),
    ];
    parManual.controls = [
        { id: 'c-keep', type: 'controle', controller: 64, frame: 1000, channel: 0, value: 127 },
    ];
    const projeto = projetoExemplo(dados);
    const notasAntes = structuredClone(parManual.notes);
    const controlesAntes = structuredClone(parManual.controls);

    const res = aplicarAdaptacaoArticulacaoReversivel(projeto, {
        scoreId: 'par-2',
        perfil: 'cordas',
        gerarId: criarGeradorIdSequencial('art'),
    });

    assert.equal(res.ok, true);
    assert.equal(res.dobrouLinha, false);
    assert.equal(res.scoreId, 'par-2');
    assert.equal(validarDocumentoInstrumentos(res.documento).valido, true);

    const parDepois = lerDados(res.documento).scores.find((s) => s.id === 'par-2');
    assert.equal(parDepois.revision, 2);
    assert.notDeepEqual(parDepois.notes, notasAntes);
    assert.ok(parDepois.controls.length > controlesAntes.length);

    // Desfazer via aplicarComando (Studio) e via aplicarComandoExtensaoInstrumentos
    const desfeitoStudio = aplicarComando(res.documento, res.inversa);
    assert.equal(desfeitoStudio.ok, true);
    const parRestaurada = lerDados(desfeitoStudio.documento).scores.find((s) => s.id === 'par-2');
    assert.equal(parRestaurada.revision, 1);
    assert.deepEqual(parRestaurada.notes, notasAntes);
    assert.deepEqual(parRestaurada.controls, controlesAntes);

    const desfeitoExt = aplicarComandoExtensaoInstrumentos(res.documento, res.inversa);
    assert.equal(desfeitoExt.ok, true);
    assert.deepEqual(lerDados(desfeitoExt.documento).scores.find((s) => s.id === 'par-2').notes, notasAntes);
});

test('aplicarAdaptacaoArticulacaoReversivel em partitura inferida bruta cria revisão manual e preserva a bruta', () => {
    const dados = dadosExemplo();
    const projeto = projetoExemplo(dados);
    const brutaAntes = structuredClone(dados.scores.find((s) => s.id === 'par-1'));

    const res = aplicarAdaptacaoArticulacaoReversivel(projeto, {
        scoreId: 'par-1',
        perfil: 'sintetizador-baixo',
        gerarId: criarGeradorIdSequencial('rev'),
    });

    assert.equal(res.ok, true);
    assert.equal(res.dobrouLinha, false);
    assert.equal(res.criouRevisaoManual, true);
    assert.notEqual(res.scoreId, 'par-1');
    assert.equal(validarDocumentoInstrumentos(res.documento).valido, true);

    const d = lerDados(res.documento);
    assert.deepEqual(d.scores.find((s) => s.id === 'par-1'), brutaAntes);
    const rev = d.scores.find((s) => s.id === res.scoreId);
    assert.equal(rev.origin, 'manual');
    assert.equal(rev.derivedFromScoreId, 'par-1');

    const desfeito = aplicarComando(res.documento, res.inversa);
    assert.equal(desfeito.ok, true);
    assert.equal(lerDados(desfeito.documento).scores.some((s) => s.id === res.scoreId), false);
});

// ---------- Dobrar linha ----------

test('dobrarLinha: true cria nova partitura independente e nova receita derivada sem substituir original; desfazer remove dobra', () => {
    const dados = dadosExemplo();
    const parManual = dados.scores.find((s) => s.id === 'par-2');
    parManual.notes = [
        nota('d1', 10000, 12000, 48),
        nota('d2', 26000, 12000, 50),
    ];
    const projeto = projetoExemplo(dados);
    const scoresAntes = structuredClone(lerDados(projeto).scores);
    const recipesAntes = structuredClone(lerDados(projeto).recipes);

    const res = aplicarAdaptacaoArticulacaoReversivel(projeto, {
        scoreId: 'par-2',
        perfil: 'sopro',
        dobrarLinha: true,
        gerarId: criarGeradorIdSequencial('dob'),
    });

    assert.equal(res.ok, true);
    assert.equal(res.dobrouLinha, true);
    assert.notEqual(res.scoreId, 'par-2');
    assert.equal(res.scoreOriginalId, 'par-2');
    assert.ok(res.recipeId);
    assert.equal(validarDocumentoInstrumentos(res.documento).valido, true);

    const depois = lerDados(res.documento);
    // Original permanece intacto
    assert.deepEqual(depois.scores.find((s) => s.id === 'par-2'), scoresAntes.find((s) => s.id === 'par-2'));
    assert.deepEqual(depois.recipes.find((r) => r.id === 'rec-1'), recipesAntes.find((r) => r.id === 'rec-1'));

    // Nova partitura independente e nova receita derivada (sem supersedes)
    const novaPartitura = depois.scores.find((s) => s.id === res.scoreId);
    const novaReceita = depois.recipes.find((r) => r.id === res.recipeId);
    assert.ok(novaPartitura);
    assert.equal(novaPartitura.derivedFromScoreId, 'par-2');
    assert.equal(novaPartitura.revision, 1);
    assert.ok(novaPartitura.controls.some((c) => c.type === 'controle' && c.controller === CC_MODULACAO));

    assert.ok(novaReceita);
    assert.equal(novaReceita.scoreId, res.scoreId);
    assert.equal(novaReceita.scoreRevision, 1);
    assert.equal(novaReceita.supersedes, undefined);
    assert.equal(novaReceita.parameters.articulacao.perfilId, 'sopro');
    assert.equal(novaReceita.parameters.articulacao.dobradaDeScoreId, 'par-2');

    // Desfazer remove a dobra (partitura e receita) mantendo original intacto
    const desfeito = aplicarComando(res.documento, res.inversa);
    assert.equal(desfeito.ok, true);
    const aposDesfazer = lerDados(desfeito.documento);
    assert.deepEqual(aposDesfazer.scores, scoresAntes);
    assert.deepEqual(aposDesfazer.recipes, recipesAntes);
});

// ---------- Perfis editáveis e validações ----------

test('catálogo editável e perfil customizado são aceitos; entradas inválidas falham explicitamente', () => {
    const custom = { ...PERFIS_ARTICULACAO.sopro, id: 'sopro-curto', respiracaoMaxSeg: 2 };
    const resolvido = resolverPerfilArticulacao(custom);
    assert.equal(resolvido.ok, true);
    assert.equal(resolvido.perfil.respiracaoMaxSeg, 2);

    assert.equal(resolverPerfilArticulacao('inexistente').ok, false);
    assert.equal(
        planejarAdaptacaoArticulacao({
            partitura: criarPartitura([]),
            perfil: 'cordas',
            frase: { startFrame: 500, endFrame: 500 },
        }).erro.codigo,
        K.FRASE_INVALIDA,
    );
});
