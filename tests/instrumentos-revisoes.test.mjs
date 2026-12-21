import test from 'node:test';
import assert from 'node:assert/strict';

import { criarGeradorIdSequencial } from '../studio/projeto.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import { lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';
import { calcularChaves, receitasDesatualizadas } from '../studio/instrumentos/derivados.mjs';
import {
    CODIGOS_REVISAO,
    aplicarComandoExtensaoInstrumentos,
    atualizarReceita,
    avaliarTomada,
    criarReceita,
    criarRevisaoManual,
    editarNotas,
    incorporarAnalise,
    listarIndisponibilidades,
    registrarSaidaReceita,
} from '../studio/instrumentos/revisoes.mjs';
import { aplicarComando, TIPOS_COMANDO } from '../studio/comandos.mjs';
import { criarHistorico } from '../studio/historico.mjs';
import { projetoExemplo } from './instrumentos-exemplos.mjs';

const gerar = () => ({ gerarId: criarGeradorIdSequencial('g') });

const analise = (extra = {}) => ({
    take: {
        sourceId: 'src-a', sourceHash: 'hash-a', startFrame: 0, endFrame: 96000, sampleRate: 48000, protocolVersion: '1',
        tool: 'basic-pitch', model: 'bp', weightsHash: 'w1', parameters: { limiar: 0.5 }, origin: 'estimada', ...extra.take,
    },
    score: { notes: [{ startFrame: 0, durationFrames: 4800, pitch: 60, velocity: 90, channel: 0, confidence: 0.9 }, { startFrame: 4800, durationFrames: 4800, pitch: 64, velocity: 80, channel: 0 }], ...extra.score },
});

function ok(r) {
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    assert.equal(lerExtensaoInstrumentos(r.documento).estado, 'suportada');
    assert.equal(validarProjeto(r.documento).valido, true);
    return r;
}

/** Projeto com análise, revisão manual editada e receita renderizada. */
function cenario() {
    let r = ok(incorporarAnalise(projetoExemplo(), analise(), gerar()));
    const { takeId, scoreId } = r;
    r = ok(criarRevisaoManual(r.documento, scoreId, gerar()));
    const manualId = r.scoreId;
    r = ok(editarNotas(r.documento, manualId, { atualizar: [{ id: r.documento.extensions.instrumentos.data.scores[1].notes[0].id, pitch: 62 }] }, gerar()));
    r = ok(criarReceita(r.documento, { scoreId: manualId, instrument: { bankHash: 'banco-1' }, tailFrames: 100 }, gerar()));
    const recipeId = r.recipeId;
    r = ok(registrarSaidaReceita(r.documento, recipeId, 'aud-1'));
    return { documento: r.documento, takeId, rawId: scoreId, manualId, recipeId };
}

const dadosDe = (doc) => lerExtensaoInstrumentos(doc).dados;

test('incorporar análise cria tomada e partitura inferida bruta em extensão ausente, sem mutar a entrada', () => {
    const projeto = projetoExemplo();
    const copia = structuredClone(projeto);
    const r = ok(incorporarAnalise(projeto, analise(), gerar()));
    assert.deepEqual(projeto, copia);
    const d = dadosDe(r.documento);
    assert.equal(d.takes.length, 1);
    assert.deepEqual([d.takes[0].evaluation, d.takes[0].origin, d.takes[0].outputHashes], ['pendente', 'estimada', []]);
    const p = d.scores[0];
    assert.deepEqual([p.origin, p.revision, p.sourceTakeId], ['inferida', 1, d.takes[0].id]);
    assert.ok(p.notes.every((n) => n.origin === 'inferida'));
    assert.equal('confidence' in p.notes[1], false);
});

test('reanalisar cria nova tomada e nova inferida; correções manuais permanecem intactas', () => {
    const c = cenario();
    const antes = dadosDe(c.documento);
    const r = ok(incorporarAnalise(c.documento, analise({ take: { parameters: { limiar: 0.3 } }, score: { notes: [{ startFrame: 0, durationFrames: 10, pitch: 40, velocity: 70, channel: 1 }] } }), gerar()));
    const depois = dadosDe(r.documento);
    assert.equal(depois.takes.length, 2);
    assert.equal(depois.scores.length, 3);
    assert.notEqual(r.takeId, c.takeId);
    assert.notEqual(r.scoreId, c.rawId);
    // tudo o que existia continua idêntico
    assert.deepEqual(depois.takes[0], antes.takes[0]);
    assert.deepEqual(depois.scores.slice(0, 2), antes.scores);
    assert.deepEqual(depois.recipes, antes.recipes);
    const manual = depois.scores.find((p) => p.id === c.manualId);
    assert.equal(manual.notes[0].pitch, 62);
    assert.equal(manual.notes[0].origin, 'manual');
    assert.equal(manual.revision, 2);
});

test('incorporar não sobrescreve tomada ou partitura com o mesmo id', () => {
    const c = cenario();
    const r = incorporarAnalise(c.documento, analise({ take: { id: c.takeId } }));
    assert.equal(r.ok, false);
    assert.equal(r.erro.codigo, CODIGOS_REVISAO.ID_EXISTENTE);
    const r2 = incorporarAnalise(c.documento, { ...analise(), score: { id: c.manualId, notes: [] } }, gerar());
    assert.equal(r2.ok, false);
    assert.equal(r2.erro.codigo, CODIGOS_REVISAO.ID_EXISTENTE);
});

test('cancelar (não incorporar) não muda nada; resultado inválido não deixa efeito parcial', () => {
    const c = cenario();
    const copia = structuredClone(c.documento);
    // cancelamento: nenhuma função é chamada
    assert.deepEqual(c.documento, copia);
    // hash divergente da fonte, referência a fonte inexistente e nota inválida são recusados por inteiro
    for (const ruim of [analise({ take: { sourceHash: 'outro' } }), analise({ take: { sourceId: 'src-x' } }), analise({ score: { notes: [{ startFrame: 0, durationFrames: 1, pitch: 200, velocity: 1, channel: 0 }] } })]) {
        const r = incorporarAnalise(c.documento, ruim, gerar());
        assert.equal(r.ok, false);
        assert.equal(r.erro.codigo, CODIGOS_REVISAO.RESULTADO_INVALIDO);
        assert.ok(r.erro.caminho.startsWith('extensions.instrumentos.data.'));
    }
    assert.deepEqual(c.documento, copia);
});

test('revisão manual tem identidade própria; bruta é imutável', () => {
    const c = cenario();
    const d = dadosDe(c.documento);
    const bruta = d.scores.find((p) => p.id === c.rawId);
    const manual = d.scores.find((p) => p.id === c.manualId);
    assert.notEqual(bruta.id, manual.id);
    assert.deepEqual([bruta.origin, manual.origin, manual.sourceTakeId, manual.derivedFromScoreId], ['inferida', 'manual', c.takeId, c.rawId]);
    assert.equal(bruta.notes[0].pitch, 60);
    assert.equal(bruta.revision, 1);
    const r = editarNotas(c.documento, c.rawId, { remover: [bruta.notes[0].id] });
    assert.equal(r.ok, false);
    assert.equal(r.erro.codigo, CODIGOS_REVISAO.PARTITURA_BRUTA_IMUTAVEL);
});

test('editar notas: revisão sobe só na partitura editada e a receita antiga fica desatualizada', () => {
    const c = cenario();
    const antes = dadosDe(c.documento);
    const r = ok(editarNotas(c.documento, c.manualId, { adicionar: [{ startFrame: 9600, durationFrames: 100, pitch: 70, velocity: 100, channel: 0 }], remover: [antes.scores[1].notes[1].id] }, gerar()));
    const depois = dadosDe(r.documento);
    assert.deepEqual(depois.scores.map((p) => p.revision), [1, antes.scores[1].revision + 1]);
    assert.deepEqual(depois.scores[0], antes.scores[0]);
    assert.equal(depois.scores[1].notes.at(-1).origin, 'manual');
    assert.deepEqual(receitasDesatualizadas(depois), [c.recipeId]);
    // editar sem mudar conteúdo não sobe revisão
    const igual = ok(editarNotas(c.documento, c.manualId, { atualizar: [{ id: antes.scores[1].notes[0].id, pitch: 62 }] }));
    assert.equal(dadosDe(igual.documento).scores[1].revision, antes.scores[1].revision);
    assert.equal(editarNotas(c.documento, c.manualId, { remover: ['nao-existe'] }).erro.codigo, CODIGOS_REVISAO.INEXISTENTE);
    assert.equal(editarNotas(c.documento, c.manualId, { atualizar: [{ id: antes.scores[1].notes[0].id, pitch: 999 }] }).erro.codigo, CODIGOS_REVISAO.RESULTADO_INVALIDO);
});

test('atualizar receita cria nova e preserva a antiga com sua saída publicada', () => {
    const c = cenario();
    const antes = dadosDe(c.documento);
    const r = ok(atualizarReceita(c.documento, c.recipeId, { instrument: { bankHash: 'banco-2' } }, gerar()));
    const d = dadosDe(r.documento);
    assert.equal(d.recipes.length, 2);
    assert.deepEqual(d.recipes[0], antes.recipes[0]);
    assert.deepEqual(d.recipes[0].outputHashes, ['aud-1']);
    assert.deepEqual([d.recipes[1].supersedes, d.recipes[1].outputHashes, d.recipes[1].instrument.bankHash], [c.recipeId, [], 'banco-2']);
    assert.equal(d.recipes[1].tailFrames, 100);
    // trocar timbre reutiliza partitura: chave da partitura igual
    assert.equal(calcularChaves(d).partituras.get(c.manualId), calcularChaves(antes).partituras.get(c.manualId));
    // registrar saída é só acrescentar
    const s = ok(registrarSaidaReceita(r.documento, d.recipes[1].id, 'aud-2'));
    assert.deepEqual(dadosDe(s.documento).recipes.map((x) => x.outputHashes), [['aud-1'], ['aud-2']]);
});

test('avaliar tomada muda só a avaliação', () => {
    const c = cenario();
    const r = ok(avaliarTomada(c.documento, c.takeId, 'aceita'));
    const a = dadosDe(c.documento);
    const b = dadosDe(r.documento);
    assert.equal(b.takes[0].evaluation, 'aceita');
    assert.deepEqual({ ...b.takes[0], evaluation: 'pendente' }, a.takes[0]);
    assert.deepEqual(b.scores, a.scores);
});

test('abrir sem banco/modelo conserva o documento e identifica as indisponibilidades', () => {
    const c = cenario();
    const copia = structuredClone(c.documento);
    const todas = listarIndisponibilidades(c.documento, {});
    assert.deepEqual(todas.map((i) => [i.tipo, i.hash]), [['ferramenta', 'basic-pitch'], ['modelo', 'w1'], ['banco', 'banco-1']]);
    assert.equal(todas[2].caminho, 'extensions.instrumentos.data.recipes[0].instrument.bankHash');
    assert.deepEqual(c.documento, copia);
    assert.deepEqual(listarIndisponibilidades(c.documento, { bancos: ['banco-1'], ferramentas: ['basic-pitch'], pesos: ['w1'] }), []);
    assert.deepEqual(listarIndisponibilidades(c.documento, { bancos: ['banco-1'] }).map((i) => i.tipo), ['ferramenta', 'modelo']);
    assert.deepEqual(listarIndisponibilidades(projetoExemplo()), []);
    // sem banco, as notas continuam editáveis
    assert.equal(editarNotas(c.documento, c.manualId, { remover: [dadosDe(c.documento).scores[1].notes[0].id] }).ok, true);
    // tomada manual não exige ferramenta
    const manual = ok(incorporarAnalise(projetoExemplo(), analise({ take: { origin: 'manual', tool: 'importacao-midi', model: undefined, weightsHash: undefined } }), gerar()));
    assert.deepEqual(listarIndisponibilidades(manual.documento, {}), []);
});

test('extensão futura ou inválida bloqueia operações sem alterar o documento', () => {
    const futuro = projetoExemplo();
    futuro.extensions.instrumentos = { schemaVersion: 2, data: { opaco: true } };
    const copia = structuredClone(futuro);
    const r = incorporarAnalise(futuro, analise(), gerar());
    assert.equal(r.erro.codigo, CODIGOS_REVISAO.SOMENTE_LEITURA);
    assert.deepEqual(futuro, copia);
    const ruim = projetoExemplo();
    ruim.extensions.instrumentos = { schemaVersion: 1, data: { groups: [], takes: [], scores: 'x', recipes: [] } };
    assert.equal(incorporarAnalise(ruim, analise(), gerar()).erro.codigo, CODIGOS_REVISAO.EXTENSAO_INVALIDA);
});

test('comandos direta/inversa desfazem e refazem exatamente', () => {
    const c = cenario();
    const passos = [
        (d) => incorporarAnalise(d, analise({ take: { parameters: { limiar: 0.2 } } }), gerar()),
        (d) => editarNotas(d, c.manualId, { remover: [dadosDe(d).scores[1].notes[1].id] }),
        (d) => atualizarReceita(d, c.recipeId, { tailFrames: 5 }, gerar()),
        (d) => avaliarTomada(d, c.takeId, 'rejeitada'),
    ];
    let doc = c.documento;
    const pilha = [];
    for (const passo of passos) {
        const r = ok(passo(doc));
        pilha.push({ antes: doc, depois: r.documento, direta: r.direta, inversa: r.inversa });
        doc = r.documento;
    }
    for (const p of pilha.reverse()) {
        const desfeito = aplicarComandoExtensaoInstrumentos(doc, p.inversa);
        assert.equal(desfeito.ok, true);
        assert.deepEqual(desfeito.documento, p.antes);
        doc = desfeito.documento;
    }
    for (const p of pilha.reverse()) {
        const refeito = aplicarComandoExtensaoInstrumentos(doc, p.direta);
        assert.deepEqual(refeito.documento, p.depois);
        doc = refeito.documento;
    }
    // inversa da primeira operação sobre extensão ausente remove a chave
    const primeiro = ok(incorporarAnalise(projetoExemplo(), analise(), gerar()));
    assert.equal(primeiro.inversa.envelope, null);
    const volta = aplicarComandoExtensaoInstrumentos(primeiro.documento, primeiro.inversa);
    assert.deepEqual(volta.documento, projetoExemplo());
    assert.equal('instrumentos' in volta.documento.extensions, false);
    assert.equal(aplicarComandoExtensaoInstrumentos(doc, { tipo: 'x' }).ok, false);
});

test('comandos são JSON puro (cabem no histórico) e a aplicação não muta o documento', () => {
    const c = cenario();
    const r = ok(avaliarTomada(c.documento, c.takeId, 'aceita'));
    assert.deepEqual(JSON.parse(JSON.stringify(r.inversa)), r.inversa);
    const copia = structuredClone(r.documento);
    aplicarComandoExtensaoInstrumentos(r.documento, r.inversa);
    assert.deepEqual(r.documento, copia);
});

test('comando de extensão passa por aplicarComando e histórico: desfazer e refazer exatos', () => {
    const base = projetoExemplo();
    const r1 = ok(incorporarAnalise(base, analise(), gerar()));
    const historico = criarHistorico({ documento: base });

    // primeira aplicação sobre extensão ausente
    const a = historico.executar(base, r1.direta, { rotulo: 'analisar' });
    assert.equal(a.ok, true, JSON.stringify(a.erro));
    assert.deepEqual(a.documento, r1.documento);
    assert.equal(a.inversa.tipo, TIPOS_COMANDO.EXTENSAO_INSTRUMENTOS);
    assert.deepEqual(a.criados, []);

    const r2 = ok(avaliarTomada(a.documento, dadosDe(a.documento).takes[0].id, 'aceita'));
    const b = historico.executar(a.documento, r2.direta, { rotulo: 'avaliar' });
    assert.deepEqual(b.documento, r2.documento);

    const d1 = historico.desfazer(b.documento);
    assert.deepEqual(d1.documento, a.documento);
    const d2 = historico.desfazer(d1.documento);
    assert.deepEqual(d2.documento, base);
    assert.equal('instrumentos' in d2.documento.extensions, false);
    const f1 = historico.refazer(d2.documento);
    assert.deepEqual(f1.documento, a.documento);
    const f2 = historico.refazer(f1.documento);
    assert.deepEqual(f2.documento, b.documento);
});

test('comando de extensão funciona dentro de lote e erros viram ErroComando', () => {
    const r1 = ok(incorporarAnalise(projetoExemplo(), analise(), gerar()));
    const lote = aplicarComando(projetoExemplo(), { tipo: 'lote', comandos: [r1.direta] });
    assert.equal(lote.ok, true);
    assert.deepEqual(lote.documento, r1.documento);
    assert.deepEqual(aplicarComando(lote.documento, lote.inversa).documento, projetoExemplo());

    const ruim = aplicarComando(projetoExemplo(), { tipo: 'extensao-instrumentos', envelope: { schemaVersion: 1, data: { groups: [], takes: [], scores: 'x', recipes: [] } } });
    assert.equal(ruim.ok, false);
    assert.equal(ruim.erro.codigo, CODIGOS_REVISAO.RESULTADO_INVALIDO);
    assert.match(ruim.erro.caminho, /envelope$/);
    // comando que não muda nada tem inversa vazia (patch) e não quebra
    const mesmo = aplicarComando(r1.documento, r1.direta);
    assert.equal(mesmo.ok, true);
});
