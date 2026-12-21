import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { criarEnvelopeExtensao } from '../studio/projeto.mjs';
import { dadosExemplo, nota, projetoExemplo } from './instrumentos-exemplos.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import {
    CODIGOS_INSTRUMENTOS,
    criarDadosVazios,
    criarEnvelopeInstrumentos,
    lerDocumentoProtegidoInstrumentos,
    lerExtensaoInstrumentos,
    validarDadosInstrumentos,
    validarDocumentoInstrumentos,
} from '../studio/instrumentos/documento.mjs';
import {
    calcularChaves,
    calcularInvalidacao,
    construirGrafoDerivados,
    dependentesDe,
    detectarCiclo,
    receitasDesatualizadas,
    reconciliarRevisoes,
    serializarCanonico,
    sha256Hex,
} from '../studio/instrumentos/derivados.mjs';

const codigos = (problemas) => problemas.map((p) => p.codigo);

test('envelope vazio usa criarEnvelopeExtensao e o documento continua válido para o Studio', () => {
    const envelope = criarEnvelopeInstrumentos();
    assert.deepEqual(envelope, criarEnvelopeExtensao(1, { groups: [], takes: [], scores: [], recipes: [] }));
    const projeto = projetoExemplo(criarDadosVazios());
    assert.equal(validarProjeto(projeto).valido, true);
    assert.equal(lerExtensaoInstrumentos(projeto).estado, 'suportada');
});

test('round-trip JSON conserva e valida o documento', () => {
    const projeto = projetoExemplo(dadosExemplo());
    const volta = JSON.parse(JSON.stringify(projeto));
    assert.deepEqual(volta, projeto);
    const leitura = lerExtensaoInstrumentos(volta);
    assert.equal(leitura.estado, 'suportada', JSON.stringify(leitura.problemas));
    assert.deepEqual(leitura.dados, dadosExemplo());
    assert.equal(validarProjeto(volta).valido, true);
    // leitura não aliasa o documento
    leitura.dados.scores[0].notes[0].pitch = 1;
    assert.equal(volta.extensions.instrumentos.data.scores[0].notes[0].pitch, 60);
});

test('ausente é distinto de inválido', () => {
    const sem = projetoExemplo();
    assert.deepEqual(lerExtensaoInstrumentos(sem), { estado: 'ausente' });
    assert.deepEqual(validarDocumentoInstrumentos(sem), { estado: 'ausente', valido: true, problemas: [] });
    assert.deepEqual(lerExtensaoInstrumentos({ id: 'x' }), { estado: 'ausente' });

    const ruim = projetoExemplo();
    ruim.extensions.instrumentos = { data: {} };
    const r = lerExtensaoInstrumentos(ruim);
    assert.equal(r.estado, 'invalida');
    assert.equal(r.problemas[0].caminho, 'extensions.instrumentos.schemaVersion');
    assert.equal(lerExtensaoInstrumentos(null).estado, 'invalida');
});

test('valida notas com caminho completo', () => {
    const dados = dadosExemplo();
    dados.scores[0].notes[1].pitch = 128;
    dados.scores[0].notes[0].velocity = 0;
    dados.scores[0].notes[0].channel = 16;
    dados.scores[0].notes[0].confidence = 2;
    dados.scores[0].notes[1].durationFrames = 0;
    dados.scores[0].notes[1].startFrame = 1.5;
    const problemas = validarDadosInstrumentos(dados);
    const por = Object.fromEntries(problemas.map((p) => [p.caminho, p.codigo]));
    const b = 'extensions.instrumentos.data.scores[0].notes';
    assert.equal(por[`${b}[1].pitch`], CODIGOS_INSTRUMENTOS.ALTURA_INVALIDA);
    assert.equal(por[`${b}[0].velocity`], CODIGOS_INSTRUMENTOS.VELOCIDADE_INVALIDA);
    assert.equal(por[`${b}[0].channel`], CODIGOS_INSTRUMENTOS.CANAL_INVALIDO);
    assert.equal(por[`${b}[0].confidence`], CODIGOS_INSTRUMENTOS.CONFIANCA_INVALIDA);
    assert.equal(por[`${b}[1].durationFrames`], CODIGOS_INSTRUMENTOS.DURACAO_INVALIDA);
    assert.equal(por[`${b}[1].startFrame`], CODIGOS_INSTRUMENTOS.QUADRO_INVALIDO);
});

test('caminho de nota em partitura de índice 2 e ausência de confiança é válida', () => {
    const dados = dadosExemplo();
    dados.scores.push({ id: 'par-3', revision: 1, sampleRate: 48000, notes: [nota('a'), nota('b'), nota('c'), nota('d'), nota('e'), nota('f', { pitch: -1 })], controls: [] });
    const problemas = validarDadosInstrumentos(dados);
    assert.deepEqual(problemas.map((p) => p.caminho), ['extensions.instrumentos.data.scores[2].notes[5].pitch']);
    assert.equal('confidence' in dadosExemplo().scores[0].notes[1], false);
});

test('intervalo da tomada: start < end, inteiros seguros', () => {
    const dados = dadosExemplo();
    dados.takes[0].startFrame = 100;
    dados.takes[0].endFrame = 100;
    assert.deepEqual(validarDadosInstrumentos(dados).map((p) => [p.codigo, p.caminho]), [[CODIGOS_INSTRUMENTOS.INTERVALO_INVALIDO, 'extensions.instrumentos.data.takes[0].endFrame']]);
    dados.takes[0].endFrame = Number.MAX_SAFE_INTEGER + 2;
    assert.ok(codigos(validarDadosInstrumentos(dados)).includes(CODIGOS_INSTRUMENTOS.QUADRO_INVALIDO));
    const d2 = dadosExemplo();
    d2.takes[0].origin = 'inventada';
    d2.takes[0].evaluation = 'talvez';
    assert.deepEqual(codigos(validarDadosInstrumentos(d2)).sort(), ['AVALIACAO_INVALIDA', 'ORIGEM_INVALIDA']);
});

test('avaliação é independente da origem', () => {
    const dados = dadosExemplo();
    dados.takes[0].origin = 'manual';
    dados.takes[0].evaluation = 'rejeitada';
    assert.deepEqual(validarDadosInstrumentos(dados), []);
});

test('referências inválidas são localizadas', () => {
    const dados = dadosExemplo();
    dados.takes[0].sourceId = 'src-x';
    dados.scores[0].sourceTakeId = 'tom-9';
    dados.recipes[0].scoreId = 'par-9';
    dados.recipes[1].scoreRevision = 5;
    dados.groups[0].members[1].sourceId = 'src-y';
    const contexto = { fontes: [{ id: 'src-a', hash: 'hash-a' }, { id: 'src-b', hash: 'hash-b' }], sampleRate: 48000 };
    const por = Object.fromEntries(validarDadosInstrumentos(dados, contexto).map((p) => [p.caminho, p.codigo]));
    const b = 'extensions.instrumentos.data';
    assert.equal(por[`${b}.takes[0].sourceId`], CODIGOS_INSTRUMENTOS.REFERENCIA_FONTE_INEXISTENTE);
    assert.equal(por[`${b}.scores[0].sourceTakeId`], CODIGOS_INSTRUMENTOS.REFERENCIA_TOMADA_INEXISTENTE);
    assert.equal(por[`${b}.recipes[0].scoreId`], CODIGOS_INSTRUMENTOS.REFERENCIA_PARTITURA_INEXISTENTE);
    assert.equal(por[`${b}.recipes[1].scoreRevision`], CODIGOS_INSTRUMENTOS.REVISAO_INEXISTENTE);
    assert.equal(por[`${b}.groups[0].members[1].sourceId`], CODIGOS_INSTRUMENTOS.REFERENCIA_FONTE_INEXISTENTE);
});

test('hash da fonte e taxa do projeto são conferidos quando o contexto existe', () => {
    const projeto = projetoExemplo(dadosExemplo());
    projeto.sources[0].hash = 'outro';
    assert.deepEqual(lerExtensaoInstrumentos(projeto).problemas.map((p) => p.codigo), [CODIGOS_INSTRUMENTOS.HASH_DIVERGENTE]);
    const d = dadosExemplo();
    d.scores[0].sampleRate = 44100;
    assert.deepEqual(codigos(validarDadosInstrumentos(d, { sampleRate: 48000 })), [CODIGOS_INSTRUMENTOS.TAXA_DIVERGENTE]);
    assert.deepEqual(validarDadosInstrumentos(d), []);
});

test('grupo: deslocamento com sinal, origem entre os membros', () => {
    const d = dadosExemplo();
    d.groups[0].members[0].offsetFrames = 0.5;
    d.groups[0].originSourceId = 'src-z';
    d.groups[0].lengthFrames = 0;
    assert.deepEqual(codigos(validarDadosInstrumentos(d)).sort(), ['DURACAO_INVALIDA', 'QUADRO_INVALIDO', 'REFERENCIA_FONTE_INEXISTENTE']);
});

test('ids duplicados e coleções malformadas', () => {
    const d = dadosExemplo();
    d.scores[1].id = 'par-1';
    d.recipes = 'x';
    const r = validarDadosInstrumentos(d);
    assert.ok(r.some((p) => p.codigo === 'ID_DUPLICADO' && p.caminho === 'extensions.instrumentos.data.scores[1].id'));
    assert.ok(r.some((p) => p.codigo === 'COLECAO_INVALIDA' && p.caminho === 'extensions.instrumentos.data.recipes'));
});

test('midiOrigin conserva bytes em base64 e dados opacos; base64 inválido é recusado', () => {
    const d = dadosExemplo();
    d.scores[0].midiOrigin.bytesBase64 = 'não é base64!';
    assert.deepEqual(validarDadosInstrumentos(d).map((p) => p.caminho), ['extensions.instrumentos.data.scores[0].midiOrigin.bytesBase64']);
});

test('chaves de job, progresso, seleção e blob são recusadas', () => {
    const d = dadosExemplo();
    d.takes[0].jobId = 'j1';
    d.scores[0].selecao = [1];
    d.recipes[0].parameters.progress = 0.5;
    d.scores[1].midiOrigin = { bytesBase64: 'TVRoZA==', url: 'blob:http://x/1' };
    const r = validarDadosInstrumentos(d);
    assert.equal(r.filter((p) => p.codigo === 'CHAVE_PROIBIDA').length, 4);
});

test('ciclo de dependências é detectado e localizado', () => {
    const d = dadosExemplo();
    d.scores[0].derivedFromScoreId = 'par-2'; // par-2 já deriva de par-1
    const r = validarDadosInstrumentos(d);
    assert.equal(r.length, 1);
    assert.equal(r[0].codigo, CODIGOS_INSTRUMENTOS.CICLO_DERIVADOS);
    assert.match(r[0].caminho, /^extensions\.instrumentos\.data\.scores\[\d\]$/);
    assert.match(r[0].mensagem, /partitura:par-1 -> partitura:par-2 -> partitura:par-1|partitura:par-2 -> partitura:par-1 -> partitura:par-2/);

    const g = new Map([['a', ['b']], ['b', ['c']], ['c', ['a']], ['d', ['a']]]);
    assert.deepEqual(detectarCiclo(g), ['a', 'b', 'c', 'a']);
    assert.equal(detectarCiclo(new Map([['a', ['b']], ['b', []]])), null);
    assert.deepEqual(detectarCiclo(new Map([['a', ['a']]])), ['a', 'a']);

    const s = dadosExemplo();
    s.recipes[0].supersedes = 'rec-2';
    s.recipes[1].supersedes = 'rec-1';
    assert.equal(codigos(validarDadosInstrumentos(s)).includes('CICLO_DERIVADOS'), true);
});

test('grafo: partitura -> tomada, receita -> partitura, saída de áudio -> receita', () => {
    const g = construirGrafoDerivados(dadosExemplo());
    assert.deepEqual(g.get('tomada:tom-1'), ['fonte:src-a']);
    assert.deepEqual(g.get('partitura:par-2'), ['tomada:tom-1', 'partitura:par-1']);
    assert.deepEqual(g.get('receita:rec-1'), ['partitura:par-2']);
    assert.deepEqual(g.get('audio:aud-1'), ['receita:rec-1']);
    assert.deepEqual([...dependentesDe(g, 'partitura:par-2')].sort(), ['audio:aud-1', 'receita:rec-1']);
    assert.deepEqual([...dependentesDe(g, 'tomada:tom-1')].sort(), ['audio:aud-1', 'partitura:par-1', 'partitura:par-2', 'receita:rec-1', 'receita:rec-2']);
});

test('schemaVersion futura é preservada como opaca e somente leitura', () => {
    const futuro = projetoExemplo();
    futuro.extensions.instrumentos = { schemaVersion: 2, data: { novo: { campo: [1, 2] }, groups: 'formato novo' } };
    const copia = structuredClone(futuro);
    const r = lerExtensaoInstrumentos(futuro);
    assert.equal(r.estado, 'futura');
    assert.equal(r.somenteLeitura, true);
    assert.deepEqual(r.envelope, copia.extensions.instrumentos);
    assert.deepEqual(futuro, copia);
    assert.equal(validarDocumentoInstrumentos(futuro).valido, true);

    const prot = lerDocumentoProtegidoInstrumentos(JSON.stringify(futuro));
    assert.equal(prot.leitura.classificacao, 'suportada');
    assert.equal(prot.instrumentos.estado, 'futura');
    assert.equal(prot.somenteLeitura, true);
    assert.equal(prot.podeEditarInstrumentos, false);
});

test('leitura protegida: projeto suportado edita; projeto futuro é somente leitura; campos desconhecidos permanecem', () => {
    const projeto = projetoExemplo(dadosExemplo());
    projeto.extensions.instrumentos.data.scores[0].campoNovo = { x: 1 };
    projeto.extensions.outra = { schemaVersion: 3, data: 'opaco' };
    const ok = lerDocumentoProtegidoInstrumentos(JSON.stringify(projeto));
    assert.equal(ok.podeEditarInstrumentos, true);
    assert.deepEqual(ok.leitura.documento.extensions.outra, projeto.extensions.outra);
    assert.deepEqual(ok.instrumentos.dados.scores[0].campoNovo, { x: 1 });

    const projetoFuturo = { ...projeto, schemaVersion: 9 };
    const f = lerDocumentoProtegidoInstrumentos(JSON.stringify(projetoFuturo));
    assert.equal(f.leitura.classificacao, 'futura');
    assert.equal(f.somenteLeitura, true);
    assert.equal(f.podeEditarInstrumentos, false);
    assert.equal(f.instrumentos.estado, 'suportada');

    const lixo = lerDocumentoProtegidoInstrumentos('{nao json');
    assert.equal(lixo.instrumentos, null);
    assert.equal(lixo.somenteLeitura, true);
});

test('sha256Hex confere com node:crypto e serialização canônica ignora a ordem das chaves', () => {
    for (const texto of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'ação ♪ '.repeat(100)]) {
        assert.equal(sha256Hex(texto), createHash('sha256').update(texto).digest('hex'), texto.slice(0, 10));
    }
    assert.equal(serializarCanonico({ b: 1, a: [1, { d: 1, c: undefined }] }), serializarCanonico({ a: [1, { d: 1 }], b: 1 }));
    assert.throws(() => serializarCanonico({ a: NaN }), TypeError);
});

test('chaves: editar nota invalida só a partitura e as receitas dela', () => {
    const antes = dadosExemplo();
    const depois = dadosExemplo();
    depois.scores[1].notes[0].pitch = 62; // par-2 (manual)
    const inv = calcularInvalidacao(antes, depois);
    assert.deepEqual(inv, { tomadas: [], partituras: ['par-2'], receitas: ['rec-1'] });
    // chaves de tudo o mais permanecem idênticas
    assert.equal(calcularChaves(antes).receitas.get('rec-2'), calcularChaves(depois).receitas.get('rec-2'));
});

test('chaves: trocar timbre reutiliza tomada e partitura; só a receita muda', () => {
    const antes = dadosExemplo();
    const depois = dadosExemplo();
    depois.recipes[0].instrument.bankHash = 'banco-2';
    assert.deepEqual(calcularInvalidacao(antes, depois), { tomadas: [], partituras: [], receitas: ['rec-1'] });
    const d2 = dadosExemplo();
    d2.recipes[0].tailFrames += 1;
    assert.deepEqual(calcularInvalidacao(antes, d2).receitas, ['rec-1']);
    const d3 = dadosExemplo();
    d3.recipes[0].outputHashes.push('aud-2'); // saída registrada não é insumo
    d3.takes[0].evaluation = 'aceita'; // avaliação também não
    assert.deepEqual(calcularInvalidacao(antes, d3), { tomadas: [], partituras: [], receitas: [] });
});

test('chaves: mudar a tomada invalida as partituras e receitas que dela dependem', () => {
    const depois = dadosExemplo();
    depois.takes[0].parameters.limiar = 0.6;
    assert.deepEqual(calcularInvalidacao(dadosExemplo(), depois), { tomadas: ['tom-1'], partituras: ['par-1', 'par-2'], receitas: ['rec-1', 'rec-2'] });
});

test('revisões incrementam só onde o conteúdo muda', () => {
    const antes = dadosExemplo();
    const depois = dadosExemplo();
    depois.scores[1].notes.push(nota('n9', { origin: 'manual' }));
    const r = reconciliarRevisoes(antes, depois);
    assert.deepEqual(r.scores.map((p) => p.revision), [1, 2]);
    assert.deepEqual(depois.scores.map((p) => p.revision), [1, 1], 'não muta');
    assert.deepEqual(reconciliarRevisoes(antes, dadosExemplo()), antes);
    // receita fica desatualizada até apontar a nova revisão
    assert.deepEqual(receitasDesatualizadas(r), ['rec-1']);
    // não-regressão: revisão adiantada pelo chamador é mantida
    depois.scores[1].revision = 5;
    assert.equal(reconciliarRevisoes(antes, depois).scores[1].revision, 5);
});
