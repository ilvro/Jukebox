import test from 'node:test';
import assert from 'node:assert/strict';

import {
    CODIGOS_ADAPTATIVA as C, criarDadosAdaptativaVazios, criarEnvelopeAdaptativa, validarManifestoRuntime,
} from '../adaptativa/documento.mjs';
import { lerExtensaoAdaptativa, podePublicar, validarComposicao } from '../adaptativa/validacao.mjs';
import { criarProjeto } from '../studio/projeto.mjs';
import { dadosCasaVazia, manifestoCasaVazia, projetoCasaVazia } from './fixtures/adaptativa-casa-vazia.mjs';

const codigos = (/** @type {{codigo: string}[]} */ ps) => ps.map((p) => p.codigo);
const ctx = () => ({ projeto: projetoCasaVazia() });

test('cena de referência é válida e publicável, sem mutar os dados', () => {
    const dados = dadosCasaVazia();
    const copia = structuredClone(dados);
    const r = validarComposicao(dados, ctx());
    assert.deepEqual(r, { estruturais: [], publicacao: [] });
    assert.equal(podePublicar(r), true);
    assert.deepEqual(dados, copia);
    const lida = lerExtensaoAdaptativa(projetoCasaVazia());
    assert.equal(lida.estado, 'valida');
});

test('projeto antigo sem extensão é ausente, não erro', () => {
    assert.deepEqual(lerExtensaoAdaptativa(criarProjeto({ id: 'x' })), { estado: 'ausente' });
    assert.deepEqual(lerExtensaoAdaptativa({ extensions: {} }), { estado: 'ausente' });
});

test('formato futuro é protegido e preserva os dados intactos', () => {
    const data = { qualquer: { coisa: [1, 2, NaN === 1] }, id: 7 };
    const doc = { extensions: { adaptativa: { schemaVersion: 2, data } } };
    const r = lerExtensaoAdaptativa(doc);
    assert.equal(r.estado, 'futura');
    assert.equal(r.somenteLeitura, true);
    assert.deepEqual(r.envelope, { schemaVersion: 2, data });
});

test('envelope malformado é inválido', () => {
    assert.equal(lerExtensaoAdaptativa({ extensions: { adaptativa: { data: {} } } }).estado, 'invalida');
    assert.equal(lerExtensaoAdaptativa({ extensions: { adaptativa: { schemaVersion: 1 } } }).estado, 'invalida');
});

test('rascunho vazio é salvável mas não publicável', () => {
    const dados = criarDadosAdaptativaVazios({ id: 'novo' });
    const doc = criarProjeto({ extensions: { adaptativa: criarEnvelopeAdaptativa(dados) } });
    const r = lerExtensaoAdaptativa(doc);
    assert.equal(r.estado, 'valida');
    const cod = codigos(r.avisosPublicacao);
    for (const c of [C.SEM_CAMADAS, C.SEM_ESTADOS, C.ESTADO_INICIAL_AUSENTE, C.LOOP_AUSENTE]) assert.ok(cod.includes(c), c);
    assert.equal(podePublicar(validarComposicao(dados)), false);
});

test('estado inicial ausente só bloqueia a publicação', () => {
    const d = dadosCasaVazia();
    d.initialStateId = null;
    const r = validarComposicao(d, ctx());
    assert.deepEqual(r.estruturais, []);
    assert.deepEqual(codigos(r.publicacao), [C.ESTADO_INICIAL_AUSENTE]);
});

test('camada sem fonte é rascunho; fonte inexistente é estrutural', () => {
    const d = dadosCasaVazia();
    d.layers[0].sourceId = null;
    assert.deepEqual(codigos(validarComposicao(d, ctx()).publicacao), [C.CAMADA_SEM_FONTE]);
    d.layers[0].sourceId = 'nao-existe';
    const r = validarComposicao(d, ctx());
    assert.equal(r.estruturais[0].codigo, C.REFERENCIA_FONTE_INEXISTENTE);
    assert.equal(r.estruturais[0].caminho, 'extensions.adaptativa.data.layers[0].sourceId');
});

test('NaN, Infinity e BPM inválido são estruturais com caminho', () => {
    const d = dadosCasaVazia();
    d.states[2].gains.cordas = NaN;
    d.states[1].gains.caixa = Infinity;
    d.grid.bpm = 0;
    const r = validarComposicao(d, ctx());
    const por = Object.fromEntries(r.estruturais.map((p) => [p.caminho, p.codigo]));
    assert.equal(por['extensions.adaptativa.data.states[2].gains.cordas'], C.GANHO_INVALIDO);
    assert.equal(por['extensions.adaptativa.data.states[1].gains.caixa'], C.GANHO_INVALIDO);
    assert.equal(por['extensions.adaptativa.data.grid.bpm'], C.GRADE_INVALIDA);
    d.grid.bpm = 90.5;
    d.states[2].gains.cordas = 1;
    d.states[1].gains.caixa = 1;
    assert.deepEqual(validarComposicao(d, ctx()).estruturais, []);
    d.grid.bpm = Infinity;
    assert.equal(validarComposicao(d, ctx()).estruturais[0].caminho, 'extensions.adaptativa.data.grid.bpm');
});

test('ganho acima do máximo e camada inexistente em gains são estruturais', () => {
    const d = dadosCasaVazia();
    d.states[0].gains.ambiente = 4.5;
    d.states[0].gains.fantasma = 1;
    const cod = codigos(validarComposicao(d, ctx()).estruturais);
    assert.deepEqual(cod.sort(), [C.GANHO_INVALIDO, C.REFERENCIA_CAMADA_INEXISTENTE].sort());
});

test('IDs vazios e duplicados são estruturais', () => {
    const d = dadosCasaVazia();
    d.states[1].id = d.states[0].id;
    d.layers[0].id = '';
    const cod = codigos(validarComposicao(d).estruturais);
    assert.ok(cod.includes(C.ID_DUPLICADO));
    assert.ok(cod.includes(C.ID_INVALIDO));
});

test('destinos de transição inexistentes e combinações proibidas', () => {
    const d = dadosCasaVazia();
    d.transitions[0].to = 'sumiu';
    d.transitions[1].markerId = 'nada';
    d.transitions.push({ id: 't3', from: null, to: null, boundary: 'now', markerId: 'ponte', durationFrames: 1, durationPulses: 1, curve: 'linear', priority: 0 });
    d.exit = { stateId: 'outro' };
    const r = validarComposicao(d, ctx());
    const por = r.estruturais.map((p) => `${p.caminho.replace('extensions.adaptativa.data.', '')}:${p.codigo}`);
    assert.ok(por.includes(`transitions[0].to:${C.REFERENCIA_ESTADO_INEXISTENTE}`));
    assert.ok(por.includes(`transitions[1].markerId:${C.REFERENCIA_MARCADOR_INEXISTENTE}`));
    assert.ok(por.includes(`transitions[2].markerId:${C.COMBINACAO_INVALIDA}`));
    assert.ok(por.includes(`transitions[2].durationFrames:${C.COMBINACAO_INVALIDA}`));
    assert.ok(por.includes(`exit.stateId:${C.REFERENCIA_ESTADO_INEXISTENTE}`));
    assert.equal(lerExtensaoAdaptativa({ extensions: { adaptativa: criarEnvelopeAdaptativa(d) } }).estado, 'invalida');
});

test('intervalos invertidos e exclusiveGroupId são estruturais', () => {
    const d = dadosCasaVazia();
    d.loop = { startFrame: 10, endFrame: 10 };
    d.layers[0].mode = 'exclusive';
    d.layers[1].exclusiveGroupId = 'g';
    const cod = codigos(validarComposicao(d, ctx()).estruturais);
    assert.deepEqual(cod.sort(), [C.INTERVALO_INVALIDO, C.COMBINACAO_INVALIDA, C.COMBINACAO_INVALIDA].sort());
});

test('grupo IN03 inexistente é estrutural quando o projeto tem instrumentos válidos', () => {
    const d = dadosCasaVazia();
    d.groupId = 'g1';
    const projeto = projetoCasaVazia(d);
    assert.deepEqual(validarComposicao(d, { projeto }).estruturais, [], 'sem extensão de instrumentos não há como checar');
    projeto.extensions.instrumentos = { schemaVersion: 1, data: { groups: [], takes: [], scores: [], recipes: [] } };
    assert.equal(validarComposicao(d, { projeto }).estruturais[0].codigo, C.REFERENCIA_GRUPO_INEXISTENTE);
});

test('chaves proibidas são recusadas, exceto dentro de advancedRules opaco', () => {
    const d = dadosCasaVazia();
    d.viewState = { zoom: 2 };
    d.states[0].soloLayerId = 'caixa';
    const r = validarComposicao(d, ctx());
    assert.deepEqual(r.estruturais.map((p) => p.codigo), [C.CHAVE_PROIBIDA, C.CHAVE_PROIBIDA]);
    delete d.viewState;
    delete d.states[0].soloLayerId;
    d.advancedRules = { viewState: 1, qualquer: [true, null, 'x'] };
    assert.deepEqual(validarComposicao(d, ctx()).estruturais, []);
    d.advancedRules = { x: NaN };
    assert.equal(validarComposicao(d, ctx()).estruturais[0].codigo, C.REGRAS_AVANCADAS_INVALIDAS);
});

test('fronteiras de grade sem grade bloqueiam só a publicação', () => {
    const d = dadosCasaVazia();
    d.grid = null;
    const r = validarComposicao(d, ctx());
    assert.deepEqual(r.estruturais, []);
    assert.deepEqual(codigos(r.publicacao), [C.GRADE_AUSENTE, C.GRADE_AUSENTE]);
});

test('marcador fora do loop sem fallback avisa; com fallback cycle não', () => {
    const d = dadosCasaVazia();
    d.markers[0].frame = 800000;
    d.transitions[1].markerFallback = 'error';
    assert.deepEqual(codigos(validarComposicao(d, ctx()).publicacao), [C.MARCADOR_FORA_DO_LOOP]);
    delete d.transitions[1].markerFallback;
    assert.deepEqual(codigos(validarComposicao(d, ctx()).publicacao), [C.MARCADOR_FORA_DO_LOOP]);
    d.transitions[1].markerFallback = 'cycle';
    assert.deepEqual(validarComposicao(d, ctx()).publicacao, []);
});

test('loop além da duração conhecida das fontes bloqueia a publicação', () => {
    const d = dadosCasaVazia();
    d.loop.endFrame = 800000;
    const r = validarComposicao(d, ctx());
    assert.equal(r.publicacao.length, 4);
    assert.ok(r.publicacao.every((p) => p.codigo === C.LOOP_FORA_DAS_FONTES));
    assert.deepEqual(validarComposicao(d).publicacao, [], 'sem projeto no contexto, a duração é desconhecida');
});

test('camadas exclusivas do mesmo grupo com ganho > 0 se sobrepõem', () => {
    const d = dadosCasaVazia();
    for (const i of [1, 2]) Object.assign(d.layers[i], { mode: 'exclusive', exclusiveGroupId: 'versoes' });
    // tensão soa caixa e cordas juntas
    let r = validarComposicao(d, ctx());
    assert.deepEqual(r.estruturais, []);
    assert.deepEqual(r.publicacao.map((p) => [p.codigo, p.caminho]), [[C.EXCLUSIVAS_SOBREPOSTAS, 'extensions.adaptativa.data.states[1].gains']]);
    delete d.states[1].gains.cordas;
    r = validarComposicao(d, ctx());
    assert.deepEqual(r.publicacao, []);
});

test('soma dos picos acima de 1 bloqueia a publicação sem normalizar', () => {
    const d = dadosCasaVazia();
    const copia = structuredClone(d);
    const picos = { ambiente: 0.4, caixa: 0.3, cordas: 0.5, bateria: 0.2 };
    const r = validarComposicao(d, { ...ctx(), picosPorCamada: picos });
    const exc = r.publicacao.filter((p) => p.codigo === C.PICO_SOMA_EXCEDE);
    // exploração: 0.4 + 0.708*0.3 = 0.61 (ok); tensão: 0.4*.708 + .3*.501 + .5*.708 = 0.79 (ok); combate: 0.4*.501+.5+.2*.708=0.84 (ok)
    assert.deepEqual(exc, []);
    picos.ambiente = 1;
    const r2 = validarComposicao(d, { ...ctx(), picosPorCamada: picos });
    assert.deepEqual(r2.publicacao.map((p) => p.caminho), ['extensions.adaptativa.data.states[0]', 'extensions.adaptativa.data.states[1]', 'extensions.adaptativa.data.states[2]']);
    assert.deepEqual(d, copia);
});

test('manifesto runtime válido da cena de referência', () => {
    assert.deepEqual(validarManifestoRuntime(manifestoCasaVazia()), []);
});

test('manifesto com formatVersion 2 é recusado como formato futuro', () => {
    const m = { ...manifestoCasaVazia(), formatVersion: 2 };
    assert.deepEqual(codigos(validarManifestoRuntime(m)), [C.FORMATO_FUTURO]);
});

test('manifesto corrompido continua inválido mesmo com reserva válida', () => {
    const m = manifestoCasaVazia();
    assert.notEqual(m.fallback, null);
    delete m.channels[1].hash;
    m.channels[2].frames = 1000;
    m.loop = { startFrame: 0, endFrame: 900000 };
    const cod = codigos(validarManifestoRuntime(m));
    assert.ok(cod.includes(C.HASH_AUSENTE));
    assert.ok(cod.includes(C.QUADROS_INCOERENTES));
    assert.ok(validarManifestoRuntime(null).length > 0);
});
