import test from 'node:test';
import assert from 'node:assert/strict';
import { montarSubtitulo, montarAcoes, atenderAcao, atenderNavegacao } from '../casca-estado.mjs';

test('subtítulo com e sem cena ativa e contagem de faixas', () => {
    assert.equal(montarSubtitulo({ faixas: 1 }), '1 faixa');
    assert.equal(montarSubtitulo({ faixas: 12 }), '12 faixas');
    assert.equal(montarSubtitulo({ faixas: 12, tocando: 2 }), '12 faixas · 2 tocando');
    assert.equal(montarSubtitulo({ faixas: 12, tocando: 3, cenaAtiva: 'Taverna' }), 'Cena “Taverna” · 3 tocando');
    assert.equal(montarSubtitulo({ faixas: 12, cenaAtiva: 'Taverna' }), 'Cena “Taverna”');
    assert.equal(montarSubtitulo({ faixas: 12, studioAberto: true }), 'Studio');
    assert.equal(montarSubtitulo({ faixas: 12, tocando: 2, studioAberto: true }), 'Studio · 2 tocando');
});

test('as ações da casca e o estado de cada uma', () => {
    const base = montarAcoes();
    assert.deepEqual(base.map(a => a.id), ['gerenciar', 'player', 'cenas', 'atalhos', 'studio', 'ajustes']);
    assert.ok(base.every(a => a.tipo === 'normal'));
    assert.equal(base[1].rotulo, 'Tocando');
    const vivo = montarAcoes({ noPlayer: 2, tocando: 2, cenaAtiva: 'X', atalhosAbertos: true, menuAberto: true, studioAberto: true });
    assert.equal(vivo[1].rotulo, 'Tocando (2)');
    assert.deepEqual(vivo.map(a => a.tipo), ['destaque', 'destaque', 'destaque', 'destaque', 'destaque', 'normal']);
    assert.equal(montarAcoes({ playerAberto: true })[1].tipo, 'destaque');
    assert.equal(montarAcoes({ cenasAbertas: true })[2].tipo, 'destaque');
    assert.equal(montarAcoes({ studioAberto: true })[4].tipo, 'destaque');
});

test('atenderAcao despacha só ações conhecidas', () => {
    const chamadas = [];
    const comandos = {
        player: () => chamadas.push('player'),
        cenas: () => chamadas.push('cenas'),
        atalhos: () => chamadas.push('atalhos'),
        studio: () => chamadas.push('studio'),
        ajustes: () => chamadas.push('ajustes'),
        gerenciar: () => chamadas.push('gerenciar'),
    };
    for (const id of ['player', 'cenas', 'atalhos', 'studio', 'ajustes', 'gerenciar']) assert.equal(atenderAcao(id, comandos), true);
    assert.equal(atenderAcao('nada', comandos), false);
    assert.deepEqual(chamadas, ['player', 'cenas', 'atalhos', 'studio', 'ajustes', 'gerenciar']);
});

test('atenderNavegacao abre Cenas e toca; efeito toca; outras refs são ignoradas', () => {
    const log = [];
    let abertas = false;
    const pedidos = {
        cenasAbertas: () => abertas,
        abrirCenas: () => { abertas = true; log.push('abrir'); },
        pedidoDeCena: d => { log.push(`cena:${d.ref.id}`); return { ok: true }; },
        pedidoDeEfeito: d => { log.push(`efeito:${d.ref.id}`); return { ok: true }; },
    };
    assert.deepEqual(atenderNavegacao({ app: 'jukebox', tipo: 'cena-sonora', id: 'c1' }, pedidos), { ok: true });
    atenderNavegacao({ app: 'jukebox', tipo: 'cena-sonora', id: 'c2' }, pedidos);
    atenderNavegacao({ app: 'jukebox', tipo: 'efeito', id: 'chuva' }, pedidos);
    assert.equal(atenderNavegacao({ app: 'atlas', tipo: 'mapa', id: 'm' }, pedidos), null);
    assert.deepEqual(log, ['abrir', 'cena:c1', 'cena:c2', 'efeito:chuva']);
});
