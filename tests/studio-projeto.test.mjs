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
    exportarBytesProtegidos,
    migrarDocumento,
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

    return { projeto, quadrosFixture, fontePiano48k, fonteAmbiente44k };
}

test('fixture comum (8 compassos, 120 BPM, 48 kHz) converte fontes de duas taxas, fica sem estado de UI e valida', () => {
    const { projeto, quadrosFixture, fontePiano48k, fonteAmbiente44k } = criarFixtureCasaVazia();

    assert.equal(quadrosFixture, 768000);
    assert.equal(quadrosParaSegundos(quadrosFixture, 48000), 16);
    assert.equal(projeto.schemaVersion, VERSAO_ESQUEMA_ATUAL);
    assert.equal(projeto.createdAt, '2026-12-13T00:00:00.000Z');
    for (const efemero of ['selection', 'zoom', 'playhead', 'undoStack']) assert.equal(efemero in projeto, false);
    assert.equal('solo' in projeto.tracks[0], false);

    assert.deepEqual([fontePiano48k.originalFrames, fontePiano48k.projectFrames], [768000, 768000]);
    assert.deepEqual([fonteAmbiente44k.originalFrames, fonteAmbiente44k.projectFrames], [705600, 768000]);

    assert.deepEqual(validarProjeto(projeto), { valido: true, problemas: [], avisosDisponibilidade: [] });
});

test('conversão entre taxas é exata e determinística (meio para cima)', () => {
    assert.equal(converterComprimentoEntreTaxas(705600, 44100, 48000), 768000);
    assert.equal(converterComprimentoEntreTaxas(768000, 48000, 48000), 768000);
    assert.equal(converterComprimentoEntreTaxas(96000, 96000, 48000), 48000);
    assert.equal(converterComprimentoEntreTaxas(441, 44100, 48000), 480);
    assert.equal(converterComprimentoEntreTaxas(1, 44100, 48000), 1); // 1,088... arredonda para 1
    assert.equal(converterQuadrosEntreTaxas(0, 44100, 48000), 0);
});

test('intervalos semiabertos [início, fim): extremidade final exclusiva, adjacentes não se sobrepõem', () => {
    const a = intervaloDeDuracao(0, 384000);
    const b = intervaloDeDuracao(384000, 384000);
    assert.deepEqual(b, { inicioFrame: 384000, fimFrame: 768000 });

    assert.deepEqual([0, 383999, 384000].map((q) => contemQuadro(a.inicioFrame, a.fimFrame, q)), [true, true, false]);
    assert.equal(intervalosSobrepoem(a.inicioFrame, a.fimFrame, b.inicioFrame, b.fimFrame), false);
    assert.equal(intersecaoIntervalos(a.inicioFrame, a.fimFrame, b.inicioFrame, b.fimFrame), null);
    assert.deepEqual(intersecaoIntervalos(0, 400000, 384000, 768000), { inicioFrame: 384000, fimFrame: 400000 });
    assert.equal(fimDoIntervalo(Number.MAX_SAFE_INTEGER, 1), null);
});

/** Aplica `mutar` a uma cópia da fixture e devolve `codigo@caminho` de cada problema, sem mutar nada além da cópia. */
function problemasAposMutar(mutar) {
    const doc = clonarProjeto(criarFixtureCasaVazia().projeto);
    mutar(doc);
    const res = validarProjeto(doc);
    assert.equal(res.valido, res.problemas.length === 0);
    return res.problemas.map((p) => `${p.codigo}@${p.caminho}`);
}

const casosInvalidos = [
    ['overflow, NaN, Infinity e quadros fracionários', (d) => {
        d.clips[0].startFrame = Number.MAX_SAFE_INTEGER + 1;
        d.clips[1].startFrame = Number.MAX_SAFE_INTEGER - 10;
        d.clips[1].durationFrames = 20;
        d.clips[2].sourceOffsetFrame = Number.NaN;
        d.markers[0].frame = Number.POSITIVE_INFINITY;
        d.markers[1].frame = 123.5;
    }, [
        'QUADRO_INVALIDO@clips[0].startFrame', 'OVERFLOW_QUADRO@clips[1].durationFrames',
        'QUADRO_INVALIDO@clips[2].sourceOffsetFrame', 'QUADRO_INVALIDO@markers[0].frame', 'QUADRO_INVALIDO@markers[1].frame',
    ]],
    ['posição negativa, duração zero e clipe além da fonte', (d) => {
        d.clips[0].startFrame = -1;
        d.clips[0].durationFrames = 0;
        d.clips[1].sourceOffsetFrame = 700000;
        d.clips[1].durationFrames = 100000; // 800000 > 768000
        d.clips[2].sourceOffsetFrame = 768000; // fim exclusivo da fonte
        d.clips[2].durationFrames = 10;
        d.markers[0].frame = -5;
    }, [
        'POSICAO_NEGATIVA@clips[0].startFrame', 'DURACAO_INVALIDA@clips[0].durationFrames',
        'CLIPE_EXCEDE_FONTE@clips[1].durationFrames', 'CLIPE_EXCEDE_FONTE@clips[2].sourceOffsetFrame', 'POSICAO_NEGATIVA@markers[0].frame',
    ]],
    ['ganho, pan e fades', (d) => {
        d.groups[0].gain = -0.1;
        d.tracks[0].gain = Number.POSITIVE_INFINITY;
        d.tracks[0].pan = 1.01;
        d.tracks[1].pan = -1.5;
        d.clips[0].gain = Number.NaN;
        d.clips[0].fadeIn = d.clips[0].durationFrames + 1;
        d.clips[1].fadeIn = Math.floor(d.clips[1].durationFrames / 2) + 10;
        d.clips[1].fadeOut = Math.floor(d.clips[1].durationFrames / 2) + 10; // soma excede a duração
        d.clips[2].fadeOut = -10;
    }, [
        'GANHO_INVALIDO@groups[0].gain', 'GANHO_INVALIDO@tracks[0].gain', 'PAN_INVALIDO@tracks[0].pan', 'PAN_INVALIDO@tracks[1].pan',
        'GANHO_INVALIDO@clips[0].gain', 'FADE_EXCEDE_DURACAO@clips[0].fadeIn', 'FADE_EXCEDE_DURACAO@clips[1].fadeOut', 'FADE_INVALIDO@clips[2].fadeOut',
    ]],
    ['IDs duplicados e referências inexistentes', (d) => {
        d.sources[1].id = d.sources[0].id;
        d.tracks[1].id = d.tracks[0].id;
        d.tracks[1].parentGroupId = 'grp-inexistente';
        d.clips[0].sourceId = 'src-ausente-no-manifesto';
        d.clips[1].trackId = 'trk-inexistente';
        d.clips[2].id = d.clips[0].id;
        d.markers[1].id = d.markers[0].id;
    }, [
        'ID_DUPLICADO@sources[1].id', 'ID_DUPLICADO@tracks[1].id', 'REFERENCIA_GRUPO_INEXISTENTE@tracks[1].parentGroupId',
        'REFERENCIA_FONTE_INEXISTENTE@clips[0].sourceId', 'REFERENCIA_PISTA_INEXISTENTE@clips[1].trackId',
        'ID_DUPLICADO@clips[2].id', 'ID_DUPLICADO@markers[1].id',
    ]],
    ['extensões com envelope malformado', (d) => {
        d.extensions['futuro-desconhecido'] = { schemaVersion: 99, data: 'payload-opaco-qualquer' }; // válida
        d.extensions.invalidaA = { schemaVersion: 0, data: {} };
        d.extensions.invalidaB = { schemaVersion: 1 };
    }, ['EXTENSAO_INVALIDA@extensions.invalidaA.schemaVersion', 'EXTENSAO_INVALIDA@extensions.invalidaB.data']],
];

for (const [nome, mutar, esperados] of casosInvalidos) {
    test(`validação rejeita ${nome} com código e caminho`, () => {
        const encontrados = problemasAposMutar(mutar);
        for (const esperado of esperados) assert.ok(encontrados.includes(esperado), `faltou ${esperado}; veio ${encontrados}`);
    });
}

test('validação aceita ganhos > 1 e não corrige valores inválidos silenciosamente', () => {
    assert.deepEqual(problemasAposMutar((d) => {
        d.groups[0].gain = 2.5;
        d.tracks[0].gain = 3;
        d.clips[0].gain = 4;
    }), []);

    const doc = clonarProjeto(criarFixtureCasaVazia().projeto);
    doc.clips[2].sourceOffsetFrame = Number.NaN;
    validarProjeto(doc);
    assert.equal(Number.isNaN(doc.clips[2].sourceOffsetFrame), true);
});

test('validação detecta hierarquia de grupos cíclica (direta e indireta)', () => {
    const ciclicos = (grupos) => validarProjeto(criarProjeto({ groups: grupos.map(([id, pai]) => criarGrupo({ id, parentGroupId: pai })) }))
        .problemas.filter((p) => p.codigo === CODIGOS_VALIDACAO.GRUPO_CICLICO).map((p) => p.caminho);

    assert.deepEqual(ciclicos([['g-a', 'g-a']]), ['groups[0].parentGroupId']);
    // A -> B -> C -> A, com D -> A fora do ciclo (não é reportado)
    assert.deepEqual(ciclicos([['g-a', 'g-b'], ['g-b', 'g-c'], ['g-c', 'g-a'], ['g-d', 'g-a']]), [
        'groups[0].parentGroupId',
        'groups[1].parentGroupId',
        'groups[2].parentGroupId',
    ]);
});

test('fonte com blob ausente ou pendente é aviso de disponibilidade, não corrupção', () => {
    const doc = clonarProjeto(criarFixtureCasaVazia().projeto);
    doc.sources[0].availability = DISPONIBILIDADE_FONTE.PENDENTE;
    doc.sources[1].availability = DISPONIBILIDADE_FONTE.BLOB_AUSENTE;

    const res = validarProjeto(doc);
    assert.equal(res.valido, true);
    assert.deepEqual(res.problemas, []);
    assert.deepEqual(res.avisosDisponibilidade.map(({ codigo, caminho, sourceId, hash }) => ({ codigo, caminho, sourceId, hash })), [
        { codigo: CODIGOS_DISPONIBILIDADE.FONTE_PENDENTE, caminho: 'sources[0]', sourceId: doc.sources[0].id, hash: doc.sources[0].hash },
        { codigo: CODIGOS_DISPONIBILIDADE.FONTE_BLOB_AUSENTE, caminho: 'sources[1]', sourceId: doc.sources[1].id, hash: doc.sources[1].hash },
    ]);
});

// --- Leitura protegida e migrações ---

test('leitura protegida de V1 suportado: documento íntegro, bytes originais preservados e isolados', () => {
    const { projeto } = criarFixtureCasaVazia();
    // Formatação propositalmente não canônica para provar a preservação byte a byte.
    const bytesEntrada = new TextEncoder().encode(`${JSON.stringify(projeto, null, 2)}\n`);
    const copiaReferencia = new Uint8Array(bytesEntrada);

    const leitura = carregarDocumentoProtegido(bytesEntrada);
    assert.equal(leitura.classificacao, CLASSIFICACAO_DOCUMENTO.SUPORTADA);
    assert.deepEqual(
        [leitura.somenteLeitura, leitura.podeSalvar, leitura.podePublicar, leitura.podeExportarOriginal, leitura.migrado],
        [false, true, true, true, false]
    );
    assert.deepEqual(leitura.problemas, []);
    assert.deepEqual(leitura.documento, projeto);

    const exportados = exportarBytesProtegidos(leitura);
    assert.deepEqual(exportados, copiaReferencia);
    exportados[0] = 0;
    bytesEntrada[0] = 0;
    assert.deepEqual(exportarBytesProtegidos(leitura), copiaReferencia);
});

test('versão futura abre somente leitura, sem salvar/publicar, e preserva bytes e extensões desconhecidas', () => {
    const { projeto } = criarFixtureCasaVazia();
    const extensaoFutura = { schemaVersion: 5, data: { camadas: ['norte', 'sul'] }, metadadoExtraOpaco: 'preservar-intacto' };
    const docFuturo = {
        ...projeto,
        schemaVersion: 3,
        campoFuturoRaiz: { modoExperimental: 'espacial' },
        extensions: { ...projeto.extensions, 'extensao-futura-desconhecida': extensaoFutura },
    };
    const bytesOriginais = new TextEncoder().encode(JSON.stringify(docFuturo, null, 4));

    const leitura = carregarDocumentoProtegido(bytesOriginais);
    assert.equal(leitura.classificacao, CLASSIFICACAO_DOCUMENTO.FUTURA);
    assert.deepEqual(
        [leitura.somenteLeitura, leitura.podeSalvar, leitura.podePublicar, leitura.podeExportarOriginal, leitura.documento],
        [true, false, false, true, null]
    );
    assert.equal(leitura.versaoOriginal, 3);
    assert.ok(leitura.aviso?.includes('v3'));
    assert.equal(leitura.resumoInspecao?.name, 'Casa vazia');
    assert.equal(leitura.resumoInspecao?.extensoes.includes('extensao-futura-desconhecida'), true);
    assert.deepEqual(leitura.documentoBruto?.extensions['extensao-futura-desconhecida'], extensaoFutura);
    assert.deepEqual(exportarBytesProtegidos(leitura), bytesOriginais);
});

test('leitura protegida classifica como inválidos JSON malformado, UTF-8 inválido, sem schemaVersion e erro estrutural', () => {
    const bloqueada = (leitura) => {
        assert.equal(leitura.classificacao, CLASSIFICACAO_DOCUMENTO.INVALIDA);
        assert.deepEqual([leitura.somenteLeitura, leitura.podeSalvar, leitura.podePublicar], [true, false, false]);
        return leitura.problemas;
    };

    const json = bloqueada(carregarDocumentoProtegido('{ "schemaVersion": 1, quebrado'));
    assert.deepEqual([json[0].codigo, json[0].caminho], [CODIGOS_LEITURA.JSON_INVALIDO, '$']);

    const bytesCorrompidos = new Uint8Array([0xff, 0xfe, 0x00]);
    const leituraBytes = carregarDocumentoProtegido(bytesCorrompidos);
    assert.equal(bloqueada(leituraBytes)[0].codigo, CODIGOS_LEITURA.BYTES_INVALIDOS);
    assert.deepEqual(exportarBytesProtegidos(leituraBytes), bytesCorrompidos);

    const semVersao = bloqueada(carregarDocumentoProtegido(JSON.stringify({ id: 'prj-sem-versao' })));
    assert.ok(semVersao.some((p) => p.codigo === CODIGOS_VALIDACAO.VERSAO_ESQUEMA_INVALIDA && p.caminho === 'schemaVersion'));

    const invalido = clonarProjeto(criarFixtureCasaVazia().projeto);
    invalido.clips[0].durationFrames = 0;
    const estrutural = bloqueada(carregarDocumentoProtegido(JSON.stringify(invalido)));
    assert.ok(estrutural.some((p) => p.codigo === CODIGOS_VALIDACAO.DURACAO_INVALIDA && p.caminho === 'clips[0].durationFrames'));
});

test('extensão desconhecida sobrevive à leitura e exportação protegida em documento V1', () => {
    const doc = clonarProjeto(criarFixtureCasaVazia().projeto);
    doc.extensions['plugin-terceiro'] = { schemaVersion: 4, data: { lista: ['a', { b: 2 }], flag: true }, extraDesconhecido: 'manter' };

    const bytesOriginais = new TextEncoder().encode(JSON.stringify(doc));
    const leitura = carregarDocumentoProtegido(bytesOriginais);

    assert.equal(leitura.classificacao, CLASSIFICACAO_DOCUMENTO.SUPORTADA);
    assert.deepEqual(leitura.documento?.extensions['plugin-terceiro'], doc.extensions['plugin-terceiro']);
    assert.deepEqual(exportarBytesProtegidos(leitura), bytesOriginais);
});

test('migração: registro nasce vazio, encadeia migradores puros sem mutar o original e captura falhas', () => {
    assert.deepEqual(REGISTRO_MIGRACOES_PADRAO.listar(), []);
    assert.equal(REGISTRO_MIGRACOES_PADRAO.podeMigrar(1, 1), true);
    assert.equal(REGISTRO_MIGRACOES_PADRAO.podeMigrar(1, 2), false);

    const registro = criarRegistroMigracoes([
        { de: 1, para: 2, migrar: (doc) => ({ ...doc, migradoV2: true }) },
        { de: 2, para: 3, migrar: (doc) => ({ ...doc, migradoV3: 'ok' }) },
    ]);
    assert.deepEqual([registro.podeMigrar(1, 3), registro.podeMigrar(1, 4)], [true, false]);

    const { projeto } = criarFixtureCasaVazia();
    const snapshotOriginal = JSON.stringify(projeto);

    const res = migrarDocumento(projeto, { registro, versaoAlvo: 3 });
    assert.equal(res.ok, true);
    assert.deepEqual([res.migrado, res.versaoOriginal, res.versaoFinal], [true, 1, 3]);
    assert.deepEqual(res.passos, [{ de: 1, para: 2 }, { de: 2, para: 3 }]);
    assert.deepEqual([res.documento?.schemaVersion, res.documento?.migradoV2, res.documento?.migradoV3], [3, true, 'ok']);
    assert.deepEqual(res.documento?.extensions, projeto.extensions);

    const semRota = migrarDocumento(projeto, { registro, versaoAlvo: 4 });
    assert.deepEqual([semRota.ok, semRota.problemas[0].codigo], [false, CODIGOS_LEITURA.MIGRACAO_INDISPONIVEL]);

    const registroQuebrado = criarRegistroMigracoes([{ de: 1, para: 2, migrar() { throw new Error('erro-simulado'); } }]);
    const falhou = migrarDocumento(projeto, { registro: registroQuebrado, versaoAlvo: 2 });
    assert.deepEqual([falhou.ok, falhou.problemas[0].codigo], [false, CODIGOS_LEITURA.MIGRACAO_FALHOU]);

    assert.equal(JSON.stringify(projeto), snapshotOriginal);
});
