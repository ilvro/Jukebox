import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatarFalhasConformidade, verificarConformidadeDoAdaptador } from '../vendor/mesa-core/fluxos.js';
import { verificarAcessibilidadeDoEditor } from '../vendor/mesa-core/fluxos-ui.js';
import { CATALOGO_MUSICAL, resolverIntencao } from '../studio/fluxos/adaptador-musical.mjs';
import { instalarDomFalso } from './dom-falso.mjs';
import { estadoMa17, transicaoMa17 } from './fixtures/fluxos-ma17.mjs';

const percorrer = (doc) => {
  const r = resolverIntencao(doc, estadoMa17());
  return { estado: r.ok ? 'ok' : 'recusado', intencoes: r.ok && r.intencao ? [r.intencao] : [] };
};

test('conformidade do adaptador musical (MA17); sem adaptador simples, a ida e volta é pulada com motivo', () => {
  const r = verificarConformidadeDoAdaptador({
    catalogo: CATALOGO_MUSICAL,
    exemplos: [{ nome: 'MA17 exploração para combate', documento: transicaoMa17() }],
    percorrer,
  });
  assert.deepEqual(r.falhas, [], formatarFalhasConformidade(r.falhas));
  assert.equal(r.puladas.length, 1);
  assert.equal(r.puladas[0].eixo, 'edicao');
});

test('acessibilidade do editor com o catálogo musical', () => {
  const dom = instalarDomFalso();
  try {
    const falhas = verificarAcessibilidadeDoEditor(dom.novoContainer(), CATALOGO_MUSICAL, transicaoMa17());
    assert.deepEqual(falhas, [], formatarFalhasConformidade(falhas));
    assert.equal(dom.contador.vivos, 0);
  } finally {
    dom.restaurar();
  }
});

test('o exemplo MA17 resolve a intenção sem áudio e a suíte pega vazamento de intenção', () => {
  assert.deepEqual(resolverIntencao(transicaoMa17(), estadoMa17()).intencao, { destino: 'combate-intenso', quando: 'proximo-compasso' });
  const r = verificarConformidadeDoAdaptador({
    catalogo: CATALOGO_MUSICAL,
    exemplos: [{ nome: 'MA17', documento: transicaoMa17() }],
    percorrer: () => ({ estado: 'ok', intencoes: [{}] }),
  });
  assert.ok(r.falhas.length > 0);
});
