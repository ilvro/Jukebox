import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VERSAO_FORMATO_FLUXO } from '../vendor/mesa-core/fluxos.js';
import { resolverIntencao } from '../studio/fluxos/adaptador-musical.mjs';

const con = (id, de, saida, para) => ({ id, origemNo: de, origemSaida: saida, destinoNo: para, destinoEntrada: 'entrada' });
const no = (id, tipo, parametros = {}) => ({ id, tipo, parametros });

function regra({ segundaTransicao = false } = {}) {
  return {
    versao: VERSAO_FORMATO_FLUXO, catalogoApp: 'jukebox', versaoCatalogo: 1, revisao: 1, idRegra: 'm1',
    nos: [
      no('e', 'musica.troca-de-estado', { estado: 'exploracao' }),
      no('i', 'musica.condicao-intensidade', { minimo: 0.6 }),
      no('t1', 'musica.escolher-transicao', { destino: 'combate-intenso', quando: 'proximo-compasso' }),
      no('t2', 'musica.escolher-transicao', { destino: 'combate-leve', quando: 'imediato' }),
      no('f', 'comum.fim'),
      ...(segundaTransicao ? [no('t3', 'musica.escolher-transicao', { destino: 'x' })] : []),
    ],
    conexoes: [
      con('1', 'e', 'proximo', 'i'), con('2', 'i', 'sim', 't1'), con('3', 'i', 'nao', 't2'),
      ...(segundaTransicao ? [con('4', 't1', 'proximo', 't3'), con('5', 't3', 'proximo', 'f')] : [con('4', 't1', 'proximo', 'f')]),
      con('6', 't2', 'proximo', 'f'),
    ],
    layout: { posicoes: {} },
  };
}

test('escolhe a transição pela intensidade e devolve só a intenção', () => {
  const alta = resolverIntencao(regra(), { estado: 'exploracao', intensidade: 0.8 });
  assert.deepEqual(alta, { ok: true, intencao: { destino: 'combate-intenso', quando: 'proximo-compasso' }, caminho: ['e', 'i', 't1', 'f'] });
  const baixa = resolverIntencao(regra(), { estado: 'exploracao', intensidade: 0.2 });
  assert.deepEqual(baixa.intencao, { destino: 'combate-leve', quando: 'imediato' });
});

test('não reproduz áudio: o módulo não importa player, Web Audio nem transporte', () => {
  const fonte = readFileSync(new URL('../studio/fluxos/adaptador-musical.mjs', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const imports = [...fonte.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(imports, ['../../vendor/mesa-core/fluxos.js']);
  assert.doesNotMatch(fonte, /AudioContext|document\.|window\.|setTimeout|\.play\(/);
  // Roda em Node puro (sem Web Audio): a resolução é só dado.
  assert.equal(typeof globalThis.AudioContext, 'undefined');
  assert.ok(resolverIntencao(regra(), { estado: 'exploracao', intensidade: 1 }).ok);
});

test('intensidade desconhecida e regra ambígua recusam sem intenção', () => {
  const r = resolverIntencao(regra(), { estado: 'exploracao' });
  assert.equal(r.ok, false);
  const amb = resolverIntencao(regra({ segundaTransicao: true }), { estado: 'exploracao', intensidade: 0.9 });
  assert.equal(amb.ok, false);
  assert.match(amb.motivos[0], /mais de uma transição/);
});

test('destino por marcador exige o marcador', () => {
  const d = regra();
  d.nos[2] = no('t1', 'musica.escolher-transicao', { destino: 'ponte', quando: 'marcador' });
  assert.equal(resolverIntencao(d, { estado: 'exploracao', intensidade: 1 }).ok, false);
  d.nos[2] = no('t1', 'musica.escolher-transicao', { destino: 'ponte', quando: 'marcador', marcador: 'm2' });
  assert.deepEqual(resolverIntencao(d, { estado: 'exploracao', intensidade: 1 }).intencao, { destino: 'ponte', quando: 'marcador', marcador: 'm2' });
});

test('rejeita tipos fora do catálogo, esperas e versão futura', () => {
  const est = { estado: 'exploracao', intensidade: 1 };
  const d = regra();
  assert.equal(resolverIntencao({ ...d, nos: [...d.nos, no('x', 'ficha.custo', { recurso: 'pd', quantidade: 1 })] }, est).ok, false);
  assert.equal(resolverIntencao({ ...d, nos: [...d.nos, no('w', 'comum.esperar')] }, est).ok, false);
  assert.equal(resolverIntencao({ ...d, versao: VERSAO_FORMATO_FLUXO + 1 }, est).ok, false);
});
