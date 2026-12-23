import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { instalarDomFalso } from './dom-falso.mjs';
import { abrirEditorAvancado, TEMA_JUKEBOX } from '../studio/fluxos/editor-avancado.mjs';
import { VERSAO_FORMATO_FLUXO, criarCatalogoBaseMinimo, lerDocumentoFluxo } from '../vendor/mesa-core/fluxos.js';

const carregar = () => import('../vendor/mesa-core/fluxos-ui.js');

function documento() {
  return {
    versao: VERSAO_FORMATO_FLUXO,
    catalogoApp: 'sfx',
    versaoCatalogo: 1,
    revisao: 1,
    idRegra: 'transicao-1',
    nos: [{ id: 'n1', tipo: 'comum.evento', parametros: {} }],
    conexoes: [],
    layout: { posicoes: { n1: { x: 10, y: 10 } } },
  };
}
const opcoes = () => ({ documento: documento(), catalogo: criarCatalogoBaseMinimo('sfx', 1), aoSalvar() {} });

test('abrir e fechar repetidamente não deixa listeners nem DOM e usa o tema do Jukebox', async () => {
  const dom = instalarDomFalso();
  try {
    const container = dom.novoContainer();
    for (let i = 0; i < 5; i++) {
      const aberto = abrirEditorAvancado(container, opcoes(), { carregar });
      await aberto.pronto;
      assert.equal(container.children.length, 1);
      assert.equal(container.children[0].estiloProps.size, 0, 'herda os tokens da plataforma do :root');
      assert.ok(container.children[0].classes.has('mf-tema-jukebox'));
      aberto.fechar();
      aberto.fechar();
      assert.equal(container.children.length, 0);
      assert.equal(dom.contador.vivos, 0);
    }
    // Reabrir no mesmo container fecha o anterior
    const a = abrirEditorAvancado(container, opcoes(), { carregar });
    await a.pronto;
    const b = abrirEditorAvancado(container, opcoes(), { carregar });
    await b.pronto;
    assert.equal(container.children.length, 1);
    b.fechar();
    assert.equal(dom.contador.vivos, 0);
    // Fechar antes do carregamento termina cancela a montagem
    const c = abrirEditorAvancado(container, opcoes(), { carregar });
    c.fechar();
    assert.equal(await c.pronto, null);
    assert.equal(container.children.length, 0);
    assert.equal(dom.contador.vivos, 0);
    // O tema do documento <html>/<body> não é tocado
    assert.equal(dom.documento.documentElement.estiloProps.size, 0);
  } finally {
    dom.restaurar();
  }
});

test('falha ao carregar a interface não deixa estado preso', async () => {
  const dom = instalarDomFalso();
  try {
    const container = dom.novoContainer();
    const aberto = abrirEditorAvancado(container, opcoes(), { carregar: () => Promise.reject(new Error('sem rede')) });
    await assert.rejects(aberto.pronto, /sem rede/);
    const outro = abrirEditorAvancado(container, opcoes(), { carregar });
    await outro.pronto;
    assert.equal(container.children.length, 1);
    outro.fechar();
  } finally {
    dom.restaurar();
  }
});

test('o carregador não toca no player, no transporte, no áudio nem no armazenamento', () => {
  const fonte = readFileSync(new URL('../studio/fluxos/editor-avancado.mjs', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(fonte, /player|transporte|reproducao|audio-context|AudioContext|localStorage|indexedDB|identidade/);
  // Só `import()` dinâmico e caminhos relativos: nada de CDN nem import estático do editor.
  assert.doesNotMatch(fonte, /^import\s/m);
  assert.doesNotMatch(fonte, /https?:\/\//);
  for (const alvo of ['../../vendor/mesa-core/fluxos-ui.js', '../../vendor/mesa-core/estilo-fluxos.css']) {
    assert.ok(existsSync(fileURLToPath(new URL(alvo, new URL('../studio/fluxos/editor-avancado.mjs', import.meta.url)))), alvo);
  }
  for (const f of ['player.js', 'studio/transporte.js', 'studio/reproducao.js', 'index.html']) {
    const dono = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(dono, /fluxos-ui|estilo-fluxos|editor-avancado/, f);
  }
});

test('o CSS do editor entra uma vez, por caminho relativo', async () => {
  const dom = instalarDomFalso();
  try {
    const filhos = [];
    dom.documento.head.appendChild = (n) => {
      filhos.push(n);
      setTimeout(() => n.dispatchEvent({ type: 'load' }), 0);
      return n;
    };
    dom.documento.getElementById = (id) => filhos.find((n) => n.id === id) ?? null;
    const container = dom.novoContainer();
    for (let i = 0; i < 3; i++) {
      const aberto = abrirEditorAvancado(container, opcoes());
      await aberto.pronto;
      aberto.fechar();
    }
    assert.equal(filhos.length, 1);
    assert.match(filhos[0].href, /vendor\/mesa-core\/estilo-fluxos\.css$/);
  } finally {
    dom.restaurar();
  }
});

test('sem o editor carregado, regra de versão futura é preservada em leitura protegida', () => {
  const futuro = { versao: VERSAO_FORMATO_FLUXO + 3, catalogoApp: 'sfx', nos: [{ id: 'x', tipo: 'ficha.novo', extra: { a: 1 } }], campoNovo: [1, 2] };
  const copia = structuredClone(futuro);
  const r = lerDocumentoFluxo(futuro);
  assert.equal(r.tipo, 'versao-futura');
  assert.deepEqual(r.bruto, copia);
  assert.deepEqual(futuro, copia, 'a leitura não altera a regra original');
  assert.equal(lerDocumentoFluxo(documento()).tipo, 'ok');
});

test('o módulo puro de fluxos não depende da interface', () => {
  for (const f of ['fluxos.js', 'fluxos/formato.js', 'fluxos/motor.js', 'fluxos/validacao.js']) {
    const fonte = readFileSync(new URL(`../vendor/mesa-core/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(fonte, /fluxos-ui|\bdocument\.|\bwindow\./, f);
  }
});
