import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    acaoDoEstado, alterarAtalho, CHAVE_ATALHOS_ADAPTATIVA, decidirTeclaAdaptativa, gravarAtalhosSalvos, lerAtalhosSalvos, mapearAtalhos,
    modeloDoCartao, motivoTeclaRecusada,
} from '../adaptativa/controles.js';
import { criarPreparador } from '../adaptativa/preparo.js';
import { criarRuntimeAdaptativo } from '../adaptativa/runtime.js';
import { limparFontesDeSessaoParaTestes, pararFontesDeSessao } from '../mixing/fonte-sessao.mjs';
import { criarContextoFalso } from './fixtures/contexto-audio-falso.mjs';
import { dadosCasaVazia, QUADROS_CASA_VAZIA as QUADROS, TAXA_CASA_VAZIA as TAXA } from './fixtures/adaptativa-casa-vazia.mjs';

const estados = [{ id: 'calmo', name: 'Calmo' }, { id: 'tenso', name: 'Tenso' }, { id: 'combate', name: 'Combate' }];
const ctx = (extra = {}) => ({ studioAtivo: false, editavel: false, tocando: true, modo: /** @type {const} */ ('completo'), porTecla: mapearAtalhos({ estados }).porTecla, ...extra });

test('MA11b: letras padrão por estado e para as ações, sem números, barra nem Escape', () => {
    const { porTecla, porAcao } = mapearAtalhos({ estados });
    assert.deepEqual([...porAcao], [['estado:calmo', 'q'], ['estado:tenso', 'w'], ['estado:combate', 'e'], ['agora', 'a'], ['cancelar', 'x'], ['encerrar', 'z']]);
    for (const k of porTecla.keys()) assert.match(k, /^[a-z]$/);
    assert.equal(motivoTeclaRecusada('5'), 'Os números são dos atalhos de faixa.');
    assert.equal(motivoTeclaRecusada('/'), 'A barra abre a busca.');
    assert.equal(motivoTeclaRecusada('Escape'), 'O Escape fecha janelas e painéis.');
    assert.equal(motivoTeclaRecusada('é'), 'Use uma letra de A a Z.');
    assert.equal(motivoTeclaRecusada('K'), null);
    // mais de dez estados: os extras ganham letras livres, sem repetir
    const muitos = Array.from({ length: 14 }, (_, i) => ({ id: `s${i}`, name: `S${i}` }));
    const m = mapearAtalhos({ estados: muitos });
    assert.equal(m.porAcao.size, 17);
    assert.equal(new Set(m.porAcao.values()).size, 17);
});

test('MA11b: trocar atalho recusa tecla de outra ação e reservada; salvos valem por composição', () => {
    const r = alterarAtalho({ estados, salvos: {}, acao: acaoDoEstado('combate'), tecla: 'C' });
    assert.ok(r.ok);
    assert.equal(mapearAtalhos({ estados, salvos: r.salvos }).porTecla.get('c'), 'estado:combate');
    assert.equal(mapearAtalhos({ estados, salvos: r.salvos }).porTecla.has('e'), false, 'a letra antiga fica livre');
    const ocupada = alterarAtalho({ estados, salvos: r.salvos, acao: 'agora', tecla: 'w' });
    assert.deepEqual(ocupada, { ok: false, motivo: 'A tecla W já é de "Tenso".' });
    assert.equal(alterarAtalho({ estados, salvos: {}, acao: 'agora', tecla: '3' }).ok, false);
    // salvos ruins (número, duplicado) são ignorados em favor dos padrões
    const m = mapearAtalhos({ estados, salvos: { 'estado:calmo': '1', 'estado:tenso': 'q' } });
    assert.equal(m.porAcao.get('estado:tenso'), 'q');
    assert.notEqual(m.porAcao.get('estado:calmo'), 'q');
    const armazem = new Map();
    const storage = { getItem: (k) => armazem.get(k) ?? null, setItem: (k, v) => armazem.set(k, v) };
    assert.ok(gravarAtalhosSalvos(storage, 'curta', r.salvos));
    assert.deepEqual(lerAtalhosSalvos(storage, 'curta'), r.salvos);
    assert.deepEqual(lerAtalhosSalvos(storage, 'outra'), {});
    armazem.set(CHAVE_ATALHOS_ADAPTATIVA, '{quebrado');
    assert.deepEqual(lerAtalhosSalvos(storage, 'curta'), {});
});

test('MA11b: a tecla só vale na biblioteca, fora de campos, sem modificador e com a composição tocando', () => {
    assert.deepEqual(decidirTeclaAdaptativa({ key: 'w' }, ctx()), { acao: 'estado:tenso', recusa: null });
    assert.deepEqual(decidirTeclaAdaptativa({ key: 'W' }, ctx()), { acao: 'estado:tenso', recusa: null });
    assert.equal(decidirTeclaAdaptativa({ key: 'w' }, ctx({ studioAtivo: true })), null, 'Studio aberto: as teclas são dele');
    assert.equal(decidirTeclaAdaptativa({ key: 'w' }, ctx({ editavel: true })), null);
    assert.equal(decidirTeclaAdaptativa({ key: 'w', ctrlKey: true }, ctx()), null);
    assert.equal(decidirTeclaAdaptativa({ key: 'w', altKey: true }, ctx()), null);
    assert.equal(decidirTeclaAdaptativa({ key: 'k', ctrlKey: true }, ctx()), null, 'Ctrl+K é da busca');
    assert.equal(decidirTeclaAdaptativa({ key: 'w', repeat: true }, ctx()), null);
    assert.equal(decidirTeclaAdaptativa({ key: '1' }, ctx()), null, 'números seguem para as faixas e SFX');
    assert.equal(decidirTeclaAdaptativa({ key: 'm' }, ctx()), null, 'letra sem ação segue adiante');
    assert.equal(decidirTeclaAdaptativa({ key: 'w' }, ctx({ tocando: false })), null);
    const reserva = decidirTeclaAdaptativa({ key: 'w' }, ctx({ modo: 'reserva' }));
    assert.equal(reserva.acao, 'estado:tenso');
    assert.match(reserva.recusa, /Modo reserva/);
    assert.deepEqual(decidirTeclaAdaptativa({ key: 'z' }, ctx({ modo: 'reserva' })), { acao: 'encerrar', recusa: null });
});

test('MA11b: o cartão escreve estado, transição e pendência; modo reserva mostra a limitação e desativa a intensidade', () => {
    const porAcao = mapearAtalhos({ estados }).porAcao;
    const tocando = modeloDoCartao({
        nome: 'Taverna', modo: 'completo', estados, porAcao,
        execucao: { fase: 'transicionando', estavel: 'calmo', transicao: { de: 'calmo', para: 'tenso' }, pendente: { destino: 'combate', fronteira: { motivo: 'fallback-ciclo' }, segundosRestantes: 2.34 }, mensagem: null },
    });
    assert.equal(tocando.status, 'Em transição: Calmo → Tenso. Próximo: Combate, na volta do loop.');
    assert.equal(tocando.contagem, 'Troca em 2,3 s');
    assert.deepEqual(tocando.estados.map((s) => [s.id, s.tecla, s.atual, s.pendente, s.desativado]), [
        ['calmo', 'Q', false, false, false], ['tenso', 'W', true, false, false], ['combate', 'E', false, true, false],
    ]);
    assert.equal(tocando.acoes.agora.desativado, false);
    assert.equal(tocando.limitacao, null);

    const pausada = modeloDoCartao({ nome: 'T', modo: 'completo', estados, porAcao, execucao: { fase: 'pausado', estavel: 'calmo', transicao: null, pendente: null } });
    assert.equal(pausada.status, 'Tocando: Calmo. Pausada.');
    assert.equal(pausada.acoes.pausar.rotulo, 'Retomar');
    assert.equal(pausada.acoes.agora.desativado, true);

    const reserva = modeloDoCartao({ nome: 'T', modo: 'reserva', estados, porAcao, execucao: null });
    assert.match(reserva.limitacao, /a intensidade não muda/);
    assert.ok(reserva.estados.every((s) => s.desativado && !s.atual));
    assert.equal(reserva.acoes.encerrar.desativado, false);
    assert.equal(reserva.acoes.pausar.desativado, true);
});

test('MA11b: troca de cena e SFX durante o fade não reativam a composição anterior', async () => {
    limparFontesDeSessaoParaTestes();
    const c = criarContextoFalso();
    const esperas = [];
    const silencio = new Float32Array(QUADROS);
    const runtime = criarRuntimeAdaptativo({
        abrirSaida: () => ({ contexto: c, entrada: c.destination }),
        preparador: criarPreparador({ decodificar: async () => ({ canais: [silencio.slice()], sampleRate: TAXA }) }),
        agendarRepeticao: () => () => {}, esperar: () => new Promise((r) => esperas.push(r)),
    });
    const dados = dadosCasaVazia();
    dados.transitions = dados.transitions.filter((t) => t.id === 'padrao');
    await runtime.preparar({ dados, sampleRate: TAXA, canais: dados.layers.map((l) => ({ layerId: l.id, hash: `h-${l.id}`, sampleRate: TAXA, channelCount: 1, frames: QUADROS, bytesComprimidos: 1 })) });
    const ref = { publicacaoId: 'p', versao: 1, compositionId: 'casa-vazia', revision: 1, modo: /** @type {const} */ ('completo') };
    await runtime.iniciar({ referencia: ref, nome: 'Casa vazia' });
    assert.deepEqual(runtime.composicao()?.estados.map((s) => s.id), dados.states.map((s) => s.id));
    const fontesAntes = c.log.fontes.length;
    const fade = pararFontesDeSessao({ ms: 1000 });
    // no meio do fade: outra cena entra (também em fade) e um SFX toca, sem passar pela composição
    const troca = pararFontesDeSessao({ ms: 1000 });
    for (const r of esperas.splice(0)) r();
    await Promise.all([fade, troca]);
    assert.equal(runtime.tocando(), false);
    assert.equal(runtime.composicao(), null, 'o cartão some');
    assert.equal(c.log.fontes.length, fontesAntes, 'nenhuma fonte nova');
    assert.equal(runtime.pedirEstado('combate').codigo, 'NAO_INICIADA', 'a tecla de estado não ressuscita a composição');
    runtime.definirReserva({ referencia: { ...ref, modo: 'reserva' }, nome: 'Casa vazia' });
    assert.equal(runtime.modoAtual(), 'reserva');
    runtime.descartar();
});
