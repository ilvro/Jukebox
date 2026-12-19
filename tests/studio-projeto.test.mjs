import test from 'node:test';
import assert from 'node:assert/strict';

import {
    TAXA_AMOSTRAGEM_PADRAO,
    compassosParaQuadros,
    contemQuadro,
    converterComprimentoEntreTaxas,
    converterQuadrosEntreTaxas,
    fimDoIntervalo,
    intersecaoIntervalos,
    intervaloDeDuracao,
    intervalosSobrepoem,
    quadrosParaSegundos,
    segundosParaQuadros,
} from '../studio/tempo.mjs';
import {
    CLASSIFICACAO_DOCUMENTO,
    CODIGOS_LEITURA,
    DISPONIBILIDADE_FONTE,
    REGISTRO_MIGRACOES_PADRAO,
    VERSAO_ESQUEMA_ATUAL,
    carregarDocumentoProtegido,
    clonarProjeto,
    criarClipe,
    criarEnvelopeExtensao,
    criarFonte,
    criarGeradorIdSequencial,
    criarGrupo,
    criarMarcador,
    criarPista,
    criarProjeto,
    criarRegistroMigracoes,
    desserializarProjeto,
    exportarBytesProtegidos,
    migrarDocumento,
    serializarProjeto,
} from '../studio/projeto.mjs';
import {
    CODIGOS_DISPONIBILIDADE,
    CODIGOS_VALIDACAO,
    validarProjeto,
} from '../studio/validacao.mjs';

function criarFixtureCasaVazia() {
    const opcoes = {
        gerarId: criarGeradorIdSequencial('cv'),
        agora: () => '2026-12-13T00:00:00.000Z',
    };

    const quadrosFixture = compassosParaQuadros(8, 120, TAXA_AMOSTRAGEM_PADRAO, 4);
    const quadros44k = segundosParaQuadros(16, 44100);

    const fontePiano48k = criarFonte({
        hash: 'sha256:piano-48k-0001',
        name: 'piano-48k.wav',
        mimeType: 'audio/wav',
        originalSampleRate: 48000,
        channels: 2,
        originalFrames: quadrosFixture,
        sampleRate: TAXA_AMOSTRAGEM_PADRAO,
    }, opcoes);

    const fonteAmbiente44k = criarFonte({
        hash: 'sha256:ambiente-44k-0002',
        name: 'ambiente-44k.wav',
        mimeType: 'audio/wav',
        originalSampleRate: 44100,
        channels: 2,
        originalFrames: quadros44k,
        sampleRate: TAXA_AMOSTRAGEM_PADRAO,
        converterVersion: 'offline-v1',
    }, opcoes);

    const grupoPrincipal = criarGrupo({ name: 'Casa vazia', gain: 1.0 }, opcoes);
    const grupoMelodia = criarGrupo({
        name: 'Melodia',
        gain: 1.25, // ganho > 1 é válido e entra na análise de pico
        parentGroupId: grupoPrincipal.id,
    }, opcoes);

    const pistaPiano = criarPista({
        name: 'Piano',
        gain: 1.5,
        pan: -0.25,
        parentGroupId: grupoMelodia.id,
    }, opcoes);

    const pistaAmbiente = criarPista({
        name: 'Ambiente',
        gain: 0.8,
        pan: 0.25,
        parentGroupId: grupoPrincipal.id,
    }, opcoes);

    const metade = quadrosFixture / 2; // 384.000 quadros (compassos 1-4 e 5-8)
    const clipePianoA = criarClipe({
        trackId: pistaPiano.id,
        sourceId: fontePiano48k.id,
        startFrame: 0,
        sourceOffsetFrame: 0,
        durationFrames: metade,
        gain: 1.0,
        fadeIn: 480,
        fadeOut: 480,
    }, opcoes);

    const clipePianoB = criarClipe({
        trackId: pistaPiano.id,
        sourceId: fontePiano48k.id,
        startFrame: metade - 240, // sobreposição permitida
        sourceOffsetFrame: metade - 240,
        durationFrames: metade + 240,
        gain: 1.1,
        fadeIn: 240,
        fadeOut: 960,
    }, opcoes);

    const clipeAmbiente = criarClipe({
        trackId: pistaAmbiente.id,
        sourceId: fonteAmbiente44k.id,
        startFrame: 0,
        sourceOffsetFrame: 0,
        durationFrames: quadrosFixture,
        gain: 0.9,
        fadeIn: 0,
        fadeOut: 2400,
    }, opcoes);

    const marcadorInicio = criarMarcador({ name: 'Compasso 1', frame: 0 }, opcoes);
    const marcadorCompasso5 = criarMarcador({ name: 'Compasso 5', frame: metade }, opcoes);

    const projeto = criarProjeto({
        name: 'Casa vazia',
        revision: 1,
        sampleRate: TAXA_AMOSTRAGEM_PADRAO,
        sources: [fontePiano48k, fonteAmbiente44k],
        groups: [grupoPrincipal, grupoMelodia],
        tracks: [pistaPiano, pistaAmbiente],
        clips: [clipePianoA, clipePianoB, clipeAmbiente],
        markers: [marcadorInicio, marcadorCompasso5],
        extensions: {
            'musica-adaptativa': criarEnvelopeExtensao(1, {
                estados: ['exploracao', 'tensao', 'combate'],
                camadasPorPista: { [pistaPiano.id]: 'melodia' },
            }),
            instrumentos: criarEnvelopeExtensao(2, {
                stemReferencia: fontePiano48k.id,
                metadadoFuturo: { aninhado: [1, 2, 3], ativo: true },
            }),
        },
    }, opcoes);

    return {
        projeto,
        quadrosFixture,
        quadros44k,
        fontePiano48k,
        fonteAmbiente44k,
        grupoPrincipal,
        grupoMelodia,
        pistaPiano,
        pistaAmbiente,
        clipePianoA,
        clipePianoB,
        clipeAmbiente,
    };
}

test('fixture comum (8 compassos, 120 BPM, 48 kHz = 768.000 quadros) conserva posições e passa na validação sem DOM', () => {
    const { projeto, quadrosFixture, fontePiano48k, fonteAmbiente44k } = criarFixtureCasaVazia();

    assert.equal(quadrosFixture, 768000);
    assert.equal(quadrosParaSegundos(quadrosFixture, 48000), 16);
    assert.equal(projeto.schemaVersion, VERSAO_ESQUEMA_ATUAL);
    assert.equal(projeto.sampleRate, 48000);
    assert.equal(projeto.createdAt, '2026-12-13T00:00:00.000Z');
    assert.equal(projeto.updatedAt, '2026-12-13T00:00:00.000Z');

    // Estado efêmero de UI fica fora do documento musical.
    assert.equal('selection' in projeto, false);
    assert.equal('zoom' in projeto, false);
    assert.equal('playhead' in projeto, false);
    assert.equal('undoStack' in projeto, false);
    assert.equal('solo' in projeto.tracks[0], false);

    // Duas taxas de origem (48 kHz e 44,1 kHz) preservam originalFrames e convertem para 768.000 quadros do projeto.
    assert.equal(fontePiano48k.originalSampleRate, 48000);
    assert.equal(fontePiano48k.originalFrames, 768000);
    assert.equal(fontePiano48k.projectFrames, 768000);

    assert.equal(fonteAmbiente44k.originalSampleRate, 44100);
    assert.equal(fonteAmbiente44k.originalFrames, 705600);
    assert.equal(fonteAmbiente44k.projectFrames, 768000);

    const resultado = validarProjeto(projeto);
    assert.equal(resultado.valido, true);
    assert.deepEqual(resultado.problemas, []);
    assert.deepEqual(resultado.avisosDisponibilidade, []);
});

test('round-trip JSON preserva documento completo, posições em quadros e extensões opacas versionadas', () => {
    const { projeto } = criarFixtureCasaVazia();
    const json = serializarProjeto(projeto);
    const restaurado = desserializarProjeto(json);

    assert.deepEqual(restaurado, projeto);
    const resultado = validarProjeto(restaurado);
    assert.equal(resultado.valido, true);
    assert.deepEqual(resultado.problemas, []);

    // Extensões opacas preservam payload arbitrário intacto.
    const doc = /** @type {typeof projeto} */ (restaurado);
    assert.deepEqual(doc.extensions['musica-adaptativa'], {
        schemaVersion: 1,
        data: {
            estados: ['exploracao', 'tensao', 'combate'],
            camadasPorPista: { [projeto.tracks[0].id]: 'melodia' },
        },
    });
    assert.deepEqual(doc.extensions.instrumentos, {
        schemaVersion: 2,
        data: {
            stemReferencia: projeto.sources[0].id,
            metadadoFuturo: { aninhado: [1, 2, 3], ativo: true },
        },
    });
});

test('conversão entre taxas de amostragem é determinística e exata sem divergência por pista', () => {
    // 16 s em 44,1 kHz -> exatamente 768.000 quadros em 48 kHz
    assert.equal(converterComprimentoEntreTaxas(705600, 44100, 48000), 768000);
    // Mesma taxa mantém valor exato
    assert.equal(converterComprimentoEntreTaxas(768000, 48000, 48000), 768000);
    // 1 segundo em 96 kHz -> 48.000 em 48 kHz
    assert.equal(converterComprimentoEntreTaxas(96000, 96000, 48000), 48000);
    // 0 quadros para posição
    assert.equal(converterQuadrosEntreTaxas(0, 44100, 48000), 0);
    // Arredondamento determinístico meio-para-cima para valor não exato (1 quadro @ 44100 -> 48000 => 1.088... -> 1)
    assert.equal(converterComprimentoEntreTaxas(1, 44100, 48000), 1);
    // 441 quadros (10 ms @ 44,1 kHz) -> 480 quadros (10 ms @ 48 kHz)
    assert.equal(converterComprimentoEntreTaxas(441, 44100, 48000), 480);
});

test('semântica de intervalos semiabertos [início, fim) trata extremidades exclusivas corretamente', () => {
    const a = intervaloDeDuracao(0, 384000);
    const b = intervaloDeDuracao(384000, 384000);

    assert.deepEqual(a, { inicioFrame: 0, fimFrame: 384000 });
    assert.deepEqual(b, { inicioFrame: 384000, fimFrame: 768000 });

    // Início inclusivo, fim exclusivo
    assert.equal(contemQuadro(a.inicioFrame, a.fimFrame, 0), true);
    assert.equal(contemQuadro(a.inicioFrame, a.fimFrame, 383999), true);
    assert.equal(contemQuadro(a.inicioFrame, a.fimFrame, 384000), false);
    assert.equal(contemQuadro(b.inicioFrame, b.fimFrame, 384000), true);
    assert.equal(contemQuadro(b.inicioFrame, b.fimFrame, 768000), false);

    // Intervalos adjacentes [0, 384000) e [384000, 768000) não se sobrepõem
    assert.equal(intervalosSobrepoem(a.inicioFrame, a.fimFrame, b.inicioFrame, b.fimFrame), false);
    assert.equal(intersecaoIntervalos(a.inicioFrame, a.fimFrame, b.inicioFrame, b.fimFrame), null);

    // Sobreposição parcial
    assert.equal(intervalosSobrepoem(0, 400000, 384000, 768000), true);
    assert.deepEqual(
        intersecaoIntervalos(0, 400000, 384000, 768000),
        { inicioFrame: 384000, fimFrame: 400000 }
    );

    // Overflow em fimDoIntervalo retorna null
    assert.equal(fimDoIntervalo(Number.MAX_SAFE_INTEGER, 1), null);
});

test('validação rejeita overflow, NaN, Infinity e quadros fracionários com código e caminho sem mutar', () => {
    const { projeto } = criarFixtureCasaVazia();
    const doc = clonarProjeto(projeto);

    doc.clips[0].startFrame = Number.MAX_SAFE_INTEGER + 1;
    doc.clips[1].startFrame = Number.MAX_SAFE_INTEGER - 10;
    doc.clips[1].durationFrames = 20;
    doc.clips[2].sourceOffsetFrame = Number.NaN;
    doc.markers[0].frame = Number.POSITIVE_INFINITY;
    doc.markers[1].frame = 123.5;

    const snapshotAntes = {
        c0: doc.clips[0].startFrame,
        c1Start: doc.clips[1].startFrame,
        c1Dur: doc.clips[1].durationFrames,
        c2Off: doc.clips[2].sourceOffsetFrame,
        m0: doc.markers[0].frame,
        m1: doc.markers[1].frame,
    };

    const res = validarProjeto(doc);
    assert.equal(res.valido, false);

    const encontrar = (codigo, caminho) =>
        res.problemas.some((p) => p.codigo === codigo && p.caminho === caminho);

    assert.equal(encontrar(CODIGOS_VALIDACAO.QUADRO_INVALIDO, 'clips[0].startFrame'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.OVERFLOW_QUADRO, 'clips[1].durationFrames'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.QUADRO_INVALIDO, 'clips[2].sourceOffsetFrame'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.QUADRO_INVALIDO, 'markers[0].frame'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.QUADRO_INVALIDO, 'markers[1].frame'), true);

    // Não corrigiu silenciosamente nenhum valor
    assert.equal(doc.clips[0].startFrame, snapshotAntes.c0);
    assert.equal(doc.clips[1].startFrame, snapshotAntes.c1Start);
    assert.equal(doc.clips[1].durationFrames, snapshotAntes.c1Dur);
    assert.equal(Number.isNaN(doc.clips[2].sourceOffsetFrame), true);
    assert.equal(doc.markers[0].frame, snapshotAntes.m0);
    assert.equal(doc.markers[1].frame, snapshotAntes.m1);
});

test('validação rejeita posição negativa, duração zero e clipe excedendo duração da fonte', () => {
    const { projeto } = criarFixtureCasaVazia();
    const doc = clonarProjeto(projeto);

    doc.clips[0].startFrame = -1;
    doc.clips[0].durationFrames = 0;
    doc.clips[1].sourceOffsetFrame = 700000;
    doc.clips[1].durationFrames = 100000; // 700000 + 100000 = 800000 > 768000
    doc.clips[2].sourceOffsetFrame = 768000; // igual ao fim exclusivo -> excede fonte
    doc.clips[2].durationFrames = 10;
    doc.markers[0].frame = -5;

    const res = validarProjeto(doc);
    assert.equal(res.valido, false);

    const encontrar = (codigo, caminho) =>
        res.problemas.some((p) => p.codigo === codigo && p.caminho === caminho);

    assert.equal(encontrar(CODIGOS_VALIDACAO.POSICAO_NEGATIVA, 'clips[0].startFrame'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.DURACAO_INVALIDA, 'clips[0].durationFrames'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.CLIPE_EXCEDE_FONTE, 'clips[1].durationFrames'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.CLIPE_EXCEDE_FONTE, 'clips[2].sourceOffsetFrame'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.POSICAO_NEGATIVA, 'markers[0].frame'), true);
});

test('validação aceita ganhos > 1 e rejeita ganhos negativos/não finitos, pan fora de [-1, 1] e fades excedendo duração', () => {
    const { projeto } = criarFixtureCasaVazia();

    // Confirma explicitamente que ganho > 1 é aceito em grupo, pista e clipe
    const docGanhoAlto = clonarProjeto(projeto);
    docGanhoAlto.groups[0].gain = 2.5;
    docGanhoAlto.tracks[0].gain = 3.0;
    docGanhoAlto.clips[0].gain = 4.0;
    assert.equal(validarProjeto(docGanhoAlto).valido, true);

    // Agora testa casos inválidos
    const doc = clonarProjeto(projeto);
    doc.groups[0].gain = -0.1;
    doc.tracks[0].gain = Number.POSITIVE_INFINITY;
    doc.tracks[0].pan = 1.01;
    doc.tracks[1].pan = -1.5;
    doc.clips[0].gain = Number.NaN;
    doc.clips[0].fadeIn = doc.clips[0].durationFrames + 1;
    doc.clips[1].fadeIn = Math.floor(doc.clips[1].durationFrames / 2) + 10;
    doc.clips[1].fadeOut = Math.floor(doc.clips[1].durationFrames / 2) + 10; // soma excede duração
    doc.clips[2].fadeOut = -10;

    const res = validarProjeto(doc);
    assert.equal(res.valido, false);

    const encontrar = (codigo, caminho) =>
        res.problemas.some((p) => p.codigo === codigo && p.caminho === caminho);

    assert.equal(encontrar(CODIGOS_VALIDACAO.GANHO_INVALIDO, 'groups[0].gain'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.GANHO_INVALIDO, 'tracks[0].gain'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.PAN_INVALIDO, 'tracks[0].pan'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.PAN_INVALIDO, 'tracks[1].pan'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.GANHO_INVALIDO, 'clips[0].gain'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.FADE_EXCEDE_DURACAO, 'clips[0].fadeIn'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.FADE_EXCEDE_DURACAO, 'clips[1].fadeOut'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.FADE_INVALIDO, 'clips[2].fadeOut'), true);
});

test('validação detecta IDs duplicados, fonte ausente no manifesto e referências inválidas', () => {
    const { projeto } = criarFixtureCasaVazia();
    const doc = clonarProjeto(projeto);

    doc.sources[1].id = doc.sources[0].id;
    doc.tracks[1].id = doc.tracks[0].id;
    doc.tracks[1].parentGroupId = 'grp-inexistente';
    doc.clips[0].sourceId = 'src-ausente-no-manifesto';
    doc.clips[1].trackId = 'trk-inexistente';
    doc.clips[2].id = doc.clips[0].id;
    doc.markers[1].id = doc.markers[0].id;

    const res = validarProjeto(doc);
    assert.equal(res.valido, false);

    const encontrar = (codigo, caminho) =>
        res.problemas.some((p) => p.codigo === codigo && p.caminho === caminho);

    assert.equal(encontrar(CODIGOS_VALIDACAO.ID_DUPLICADO, 'sources[1].id'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.ID_DUPLICADO, 'tracks[1].id'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.REFERENCIA_GRUPO_INEXISTENTE, 'tracks[1].parentGroupId'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.REFERENCIA_FONTE_INEXISTENTE, 'clips[0].sourceId'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.REFERENCIA_PISTA_INEXISTENTE, 'clips[1].trackId'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.ID_DUPLICADO, 'clips[2].id'), true);
    assert.equal(encontrar(CODIGOS_VALIDACAO.ID_DUPLICADO, 'markers[1].id'), true);
});

test('validação detecta hierarquia de grupos cíclica (direta e indireta)', () => {
    const opcoes = { agora: () => '2026-12-13T00:00:00.000Z' };

    // Ciclo direto: A -> A
    const projDireto = criarProjeto({
        id: 'prj-ciclo-direto',
        groups: [criarGrupo({ id: 'g-a', name: 'A', parentGroupId: 'g-a' })],
    }, opcoes);

    const resDireto = validarProjeto(projDireto);
    assert.equal(resDireto.valido, false);
    assert.equal(
        resDireto.problemas.some(
            (p) => p.codigo === CODIGOS_VALIDACAO.GRUPO_CICLICO && p.caminho === 'groups[0].parentGroupId'
        ),
        true
    );

    // Ciclo indireto: A -> B -> C -> A (com descendente D -> A fora do ciclo)
    const projIndireto = criarProjeto({
        id: 'prj-ciclo-indireto',
        groups: [
            criarGrupo({ id: 'g-a', name: 'A', parentGroupId: 'g-b' }),
            criarGrupo({ id: 'g-b', name: 'B', parentGroupId: 'g-c' }),
            criarGrupo({ id: 'g-c', name: 'C', parentGroupId: 'g-a' }),
            criarGrupo({ id: 'g-d', name: 'D', parentGroupId: 'g-a' }),
        ],
    }, opcoes);

    const resIndireto = validarProjeto(projIndireto);
    assert.equal(resIndireto.valido, false);
    const caminhosCiclo = resIndireto.problemas
        .filter((p) => p.codigo === CODIGOS_VALIDACAO.GRUPO_CICLICO)
        .map((p) => p.caminho);

    assert.deepEqual(caminhosCiclo, [
        'groups[0].parentGroupId',
        'groups[1].parentGroupId',
        'groups[2].parentGroupId',
    ]);
});

test('fonte declarada com blob temporariamente ausente é aviso de disponibilidade, não corrupção do documento', () => {
    const { projeto } = criarFixtureCasaVazia();
    const doc = clonarProjeto(projeto);
    doc.sources[1].availability = DISPONIBILIDADE_FONTE.BLOB_AUSENTE;

    const res = validarProjeto(doc);
    assert.equal(res.valido, true);
    assert.deepEqual(res.problemas, []);
    assert.equal(res.avisosDisponibilidade.length, 1);
    assert.equal(res.avisosDisponibilidade[0].codigo, CODIGOS_DISPONIBILIDADE.FONTE_BLOB_AUSENTE);
    assert.equal(res.avisosDisponibilidade[0].caminho, 'sources[1]');
    assert.equal(res.avisosDisponibilidade[0].sourceId, doc.sources[1].id);
    assert.equal(res.avisosDisponibilidade[0].hash, doc.sources[1].hash);
});

test('extensões opacas inválidas são reportadas sem interpretar dados de extensões válidas', () => {
    const { projeto } = criarFixtureCasaVazia();
    const doc = clonarProjeto(projeto);

    // Extensão opaca válida com payload primitivo ou complexo continua aceita
    doc.extensions['futuro-desconhecido'] = { schemaVersion: 99, data: 'payload-opaco-qualquer' };
    assert.equal(validarProjeto(doc).valido, true);

    // Envelope malformado (sem schemaVersion válido ou sem data) é rejeitado
    /** @type {any} */ (doc.extensions).invalidaA = { schemaVersion: 0, data: {} };
    /** @type {any} */ (doc.extensions).invalidaB = { schemaVersion: 1 };

    const res = validarProjeto(doc);
    assert.equal(res.valido, false);
    assert.equal(
        res.problemas.some(
            (p) => p.codigo === CODIGOS_VALIDACAO.EXTENSAO_INVALIDA && p.caminho === 'extensions.invalidaA.schemaVersion'
        ),
        true
    );
    assert.equal(
        res.problemas.some(
            (p) => p.codigo === CODIGOS_VALIDACAO.EXTENSAO_INVALIDA && p.caminho === 'extensions.invalidaB.data'
        ),
        true
    );
});

// --- ST02b: Leitura protegida e migrações ---

test('leitura protegida classifica documento V1 suportado e não altera os bytes originais', () => {
    const { projeto } = criarFixtureCasaVazia();
    // Formatação com espaços extras propositais para provar preservação byte-a-byte
    const textoOriginal = `${JSON.stringify(projeto, null, 2)}\n`;
    const bytesEntrada = new TextEncoder().encode(textoOriginal);
    const copiaReferencia = new Uint8Array(bytesEntrada);

    const leitura = carregarDocumentoProtegido(bytesEntrada);
    assert.equal(leitura.classificacao, CLASSIFICACAO_DOCUMENTO.SUPORTADA);
    assert.equal(leitura.somenteLeitura, false);
    assert.equal(leitura.podeSalvar, true);
    assert.equal(leitura.podePublicar, true);
    assert.equal(leitura.podeExportarOriginal, true);
    assert.equal(leitura.versaoOriginal, 1);
    assert.equal(leitura.migrado, false);
    assert.deepEqual(leitura.problemas, []);
    assert.deepEqual(leitura.documento, projeto);

    // Exportar devolve exatamente os mesmos bytes originais
    const exportados = exportarBytesProtegidos(leitura);
    assert.deepEqual(exportados, copiaReferencia);

    // Mutar o retorno exportado ou o buffer de entrada depois de abrir/cancelar não corrompe bytes preservados
    exportados[0] = 0;
    bytesEntrada[0] = 0;
    assert.deepEqual(exportarBytesProtegidos(leitura), copiaReferencia);
});

test('versão futura abre em modo somente leitura, bloqueia salvar/publicar e preserva bytes e extensões na exportação', () => {
    const { projeto } = criarFixtureCasaVazia();
    const docFuturo = {
        ...projeto,
        schemaVersion: 3,
        campoFuturoRaiz: { modoExperimental: 'espacial', versaoMotor: 7 },
        extensions: {
            ...projeto.extensions,
            'extensao-futura-desconhecida': {
                schemaVersion: 5,
                data: { camadas: ['norte', 'sul'], pesos: [0.25, 0.75] },
                metadadoExtraOpaco: 'preservar-intacto',
            },
        },
    };
    const textoOriginal = JSON.stringify(docFuturo, null, 4);
    const bytesOriginais = new TextEncoder().encode(textoOriginal);

    const leitura = carregarDocumentoProtegido(bytesOriginais);
    assert.equal(leitura.classificacao, CLASSIFICACAO_DOCUMENTO.FUTURA);
    assert.equal(leitura.somenteLeitura, true);
    assert.equal(leitura.podeSalvar, false);
    assert.equal(leitura.podePublicar, false);
    assert.equal(leitura.podeExportarOriginal, true);
    assert.equal(leitura.versaoOriginal, 3);
    assert.equal(leitura.documento, null);
    assert.deepEqual(leitura.problemas, []);
    assert.ok(leitura.aviso && leitura.aviso.includes('v3'));

    // Inspeção somente leitura disponível com extensões desconhecidas preservadas
    assert.equal(leitura.resumoInspecao?.schemaVersion, 3);
    assert.equal(leitura.resumoInspecao?.name, 'Casa vazia');
    assert.equal(leitura.resumoInspecao?.extensoes.includes('extensao-futura-desconhecida'), true);
    assert.deepEqual(
        /** @type {any} */ (leitura.documentoBruto)?.extensions['extensao-futura-desconhecida'],
        docFuturo.extensions['extensao-futura-desconhecida']
    );

    // Exportação protegida devolve byte-a-byte o original intacto
    const bytesExportados = exportarBytesProtegidos(leitura);
    assert.deepEqual(bytesExportados, bytesOriginais);
    assert.equal(new TextDecoder().decode(bytesExportados), textoOriginal);
});

test('leitura protegida classifica JSON malformado, UTF-8 inválido, schemaVersion ausente e erros estruturais localizáveis', () => {
    // 1. JSON malformado
    const leituraJson = carregarDocumentoProtegido('{ "schemaVersion": 1, quebrado');
    assert.equal(leituraJson.classificacao, CLASSIFICACAO_DOCUMENTO.INVALIDA);
    assert.equal(leituraJson.somenteLeitura, true);
    assert.equal(leituraJson.podeSalvar, false);
    assert.equal(leituraJson.podePublicar, false);
    assert.equal(leituraJson.problemas[0].codigo, CODIGOS_LEITURA.JSON_INVALIDO);
    assert.equal(leituraJson.problemas[0].caminho, '$');

    // 2. Bytes UTF-8 inválidos
    const bytesCorrompidos = new Uint8Array([0xff, 0xfe, 0x00]);
    const leituraBytes = carregarDocumentoProtegido(bytesCorrompidos);
    assert.equal(leituraBytes.classificacao, CLASSIFICACAO_DOCUMENTO.INVALIDA);
    assert.equal(leituraBytes.problemas[0].codigo, CODIGOS_LEITURA.BYTES_INVALIDOS);
    assert.deepEqual(exportarBytesProtegidos(leituraBytes), bytesCorrompidos);

    // 3. schemaVersion ausente
    const leituraSemVersao = carregarDocumentoProtegido(JSON.stringify({ id: 'prj-sem-versao' }));
    assert.equal(leituraSemVersao.classificacao, CLASSIFICACAO_DOCUMENTO.INVALIDA);
    assert.equal(
        leituraSemVersao.problemas.some(
            (p) => p.codigo === CODIGOS_VALIDACAO.VERSAO_ESQUEMA_INVALIDA && p.caminho === 'schemaVersion'
        ),
        true
    );

    // 4. Documento V1 com erro estrutural localizável (caminho exato)
    const { projeto } = criarFixtureCasaVazia();
    const invalido = clonarProjeto(projeto);
    invalido.clips[0].durationFrames = 0;
    const leituraEstrutural = carregarDocumentoProtegido(JSON.stringify(invalido));
    assert.equal(leituraEstrutural.classificacao, CLASSIFICACAO_DOCUMENTO.INVALIDA);
    assert.equal(leituraEstrutural.podeSalvar, false);
    assert.equal(leituraEstrutural.podePublicar, false);
    assert.equal(
        leituraEstrutural.problemas.some(
            (p) => p.codigo === CODIGOS_VALIDACAO.DURACAO_INVALIDA && p.caminho === 'clips[0].durationFrames'
        ),
        true
    );
});

test('extensão desconhecida sobrevive à leitura e exportação protegida em documento V1', () => {
    const { projeto } = criarFixtureCasaVazia();
    const doc = clonarProjeto(projeto);
    /** @type {any} */ (doc.extensions)['plugin-terceiro'] = {
        schemaVersion: 4,
        data: { lista: ['a', { b: 2 }], flag: true },
        extraDesconhecido: 'manter',
    };

    const bytesOriginais = new TextEncoder().encode(JSON.stringify(doc));
    const leitura = carregarDocumentoProtegido(bytesOriginais);

    assert.equal(leitura.classificacao, CLASSIFICACAO_DOCUMENTO.SUPORTADA);
    assert.deepEqual(
        /** @type {any} */ (leitura.documento)?.extensions['plugin-terceiro'],
        /** @type {any} */ (doc.extensions)['plugin-terceiro']
    );
    assert.deepEqual(exportarBytesProtegidos(leitura), bytesOriginais);
});

test('registro de migrações nasce vazio e executa encadeamento puro sem mutar o documento original', () => {
    // Registro padrão não inventa versões legadas inexistentes
    assert.deepEqual(REGISTRO_MIGRACOES_PADRAO.listar(), []);
    assert.equal(REGISTRO_MIGRACOES_PADRAO.podeMigrar(1, 1), true);
    assert.equal(REGISTRO_MIGRACOES_PADRAO.podeMigrar(1, 2), false);

    // Encadeamento puro com migradores injetados (v1 -> v2 -> v3)
    const registro = criarRegistroMigracoes([
        {
            de: 1,
            para: 2,
            migrar(doc) {
                return { ...doc, migradoV2: true };
            },
        },
        {
            de: 2,
            para: 3,
            migrar(doc) {
                return { ...doc, migradoV3: 'ok' };
            },
        },
    ]);

    assert.equal(registro.podeMigrar(1, 3), true);
    assert.equal(registro.podeMigrar(1, 4), false);

    const { projeto } = criarFixtureCasaVazia();
    const snapshotOriginal = JSON.stringify(projeto);

    const res = migrarDocumento(projeto, { registro, versaoAlvo: 3 });
    assert.equal(res.ok, true);
    assert.equal(res.migrado, true);
    assert.equal(res.versaoOriginal, 1);
    assert.equal(res.versaoFinal, 3);
    assert.deepEqual(res.passos, [{ de: 1, para: 2 }, { de: 2, para: 3 }]);
    assert.equal(res.documento?.schemaVersion, 3);
    assert.equal(res.documento?.migradoV2, true);
    assert.equal(res.documento?.migradoV3, 'ok');
    // Extensões preservadas após migração
    assert.deepEqual(res.documento?.extensions, projeto.extensions);
    // Documento original nunca foi mutado
    assert.equal(JSON.stringify(projeto), snapshotOriginal);

    // Falha quando não há migrador até a versão alvo
    const semRota = migrarDocumento(projeto, { registro, versaoAlvo: 4 });
    assert.equal(semRota.ok, false);
    assert.equal(semRota.problemas[0].codigo, CODIGOS_LEITURA.MIGRACAO_INDISPONIVEL);

    // Falha capturada quando migrador lança erro
    const registroQuebrado = criarRegistroMigracoes([
        {
            de: 1,
            para: 2,
            migrar() {
                throw new Error('erro-simulado');
            },
        },
    ]);
    const falhou = migrarDocumento(projeto, { registro: registroQuebrado, versaoAlvo: 2 });
    assert.equal(falhou.ok, false);
    assert.equal(falhou.problemas[0].codigo, CODIGOS_LEITURA.MIGRACAO_FALHOU);
    assert.equal(JSON.stringify(projeto), snapshotOriginal);
});
