import test from 'node:test';
import assert from 'node:assert/strict';

import { carregarDocumentoProtegido, criarClipe, criarFonte, criarGeradorIdSequencial, criarGrupo, criarMarcador, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import { CODIGOS_COMANDO, aplicarComando } from '../studio/comandos.mjs';
import { criarHistorico } from '../studio/historico.mjs';
import { lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';
import { somarGrupoAlinhado } from '../studio/instrumentos/alinhamento.mjs';
import {
    CODIGOS_COMPARACAO,
    aceitarComoSincronizado,
    planejarAceitacao,
    planejarDeslocamentoMembro,
    planejarImportacaoStems,
    planejarRemocaoMembro,
} from '../studio/instrumentos/comparacao.mjs';

const opcoes = () => ({ gerarId: criarGeradorIdSequencial('p'), agora: () => '2026-12-13T00:00:00.000Z' });
const projetoVazio = () => criarProjeto({ id: 'prj', markers: [criarMarcador({ id: 'm1', frame: 2400 })] }, opcoes());

const stem = (chave, papel, extra = {}) => ({ chave, hash: `h-${chave}`, nome: `${chave}.wav`, mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 96000, papel, ...extra });
const pedido = () => ({
    referencia: 'bateria',
    nome: 'Cena',
    stems: [
        stem('piano', 'piano', { originalSampleRate: 44100, originalFrames: 88200, deslocamento: { frames: 480 } }),
        stem('baixo', 'baixo', { deslocamento: { frames: -120 } }),
        stem('bateria', 'percussao'),
        stem('amb', 'ambiente', { deslocamento: { marcadorId: 'm1' } }),
    ],
});

function importar(projeto = projetoVazio()) {
    const r = planejarImportacaoStems(projeto, pedido(), opcoes());
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    assert.equal(validarProjeto(r.documento).valido, true);
    return r;
}
const dados = (doc) => lerExtensaoInstrumentos(doc).dados;

test('importar stems monta fontes, grupo do Studio, pistas, clipes e grupo sincronizado em um lote', () => {
    const base = projetoVazio();
    const copia = structuredClone(base);
    const r = importar(base);
    assert.deepEqual(base, copia, 'não muta');
    const d = r.documento;
    assert.equal(d.sources.length, 4);
    assert.equal(d.groups.length, 1);
    assert.equal(d.tracks.length, 4);
    assert.ok(d.tracks.every((p) => p.parentGroupId === d.groups[0].id));
    const g = dados(d).groups[0];
    assert.equal(g.studioGroupId, d.groups[0].id);
    assert.equal(g.originSourceId, d.sources[2].id);
    // offsets normalizados: baixo (-120) é o mais cedo -> 0; piano 480 -> 600; bateria 0 -> 120; ambiente 2400 -> 2520
    assert.deepEqual(g.members.map((m) => [m.role, m.offsetFrames]), [['piano', 600], ['baixo', 0], ['percussao', 120], ['ambiente', 2520]]);
    assert.equal(g.members[0].variantKey.includes('h-piano'), true);
    // clipes no startFrame alinhado e comprimento do piano convertido de 44,1 kHz
    assert.deepEqual(d.clips.map((c) => c.startFrame), [600, 0, 120, 2520]);
    assert.equal(d.clips[0].durationFrames, 96000);
    assert.equal(g.lengthFrames, 2520 + 96000);
    assert.equal(r.comando.tipo, 'lote');
});

test('reutiliza fonte com o mesmo hash e respeita inicioFrame e erros de pedido', () => {
    const base = projetoVazio();
    base.sources.push(criarFonte({ id: 'src-existente', hash: 'h-baixo', name: 'b.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 2, originalFrames: 96000 }));
    const r = planejarImportacaoStems(base, { ...pedido(), inicioFrame: 1000 }, opcoes());
    assert.equal(r.ok, true);
    assert.equal(r.documento.sources.length, 4);
    assert.equal(r.documento.clips[1].sourceId, 'src-existente');
    assert.equal(r.documento.clips[1].startFrame, 1000);
    const ruim = (alt) => planejarImportacaoStems(projetoVazio(), { ...pedido(), ...alt }, opcoes());
    assert.equal(ruim({ referencia: 'x' }).erro.codigo, CODIGOS_COMPARACAO.PARAMETRO_INVALIDO);
    assert.equal(ruim({ stems: [] }).ok, false);
    assert.equal(ruim({ stems: [stem('a', ' ')], referencia: 'a' }).ok, false);
    assert.equal(ruim({ stems: [stem('a', 'x', { deslocamento: { marcadorId: 'nao' } })], referencia: 'a' }).erro.codigo, CODIGOS_COMPARACAO.MARCADOR_INEXISTENTE);
    assert.equal(ruim({ stems: [stem('a', 'x'), stem('b', 'y', { hash: 'h-a' })], referencia: 'a' }).ok, false);
});

test('salvar (JSON) e reabrir conserva grupo, pistas, clipes e offsets', () => {
    const r = importar();
    const lido = carregarDocumentoProtegido(JSON.stringify(r.documento));
    assert.equal(lido.classificacao, 'suportada');
    assert.deepEqual(lido.documento, r.documento);
    const ext = lerExtensaoInstrumentos(lido.documento);
    assert.equal(ext.estado, 'suportada');
    assert.deepEqual(ext.dados.groups[0].members.map((m) => m.offsetFrames), [600, 0, 120, 2520]);
    assert.equal(lido.documento.tracks.length, 4);
    assert.equal(lido.documento.clips.length, 4);
});

test('soma PCM do grupo importado coincide com o esperado', () => {
    const r = importar();
    const g = dados(r.documento).groups[0];
    const pcm = new Map(g.members.map((m, i) => [m.sourceId, [Float32Array.from({ length: m.lengthFrames }, (_, k) => (i + 1) * 0.1)]]));
    const soma = somarGrupoAlinhado(g, pcm);
    assert.equal(soma.ok, true, JSON.stringify(soma.erro));
    assert.ok(Math.abs(soma.canais[0][0] - 0.2) <= 1e-6); // só o baixo
    assert.ok(Math.abs(soma.canais[0][1000] - (0.1 + 0.2 + 0.3)) <= 1e-6);
});

test('desfazer e refazer pelo histórico restauram pistas e extensão numa única entrada', () => {
    const base = projetoVazio();
    const r = importar(base);
    const h = criarHistorico({ documento: base });
    const a = h.executar(base, r.comando, { rotulo: 'importar stems' });
    assert.equal(a.ok, true);
    assert.deepEqual(a.documento, r.documento);
    assert.equal(h.tamanho().desfazer, 1);
    const d = h.desfazer(a.documento);
    assert.deepEqual(d.documento, base);
    assert.equal('instrumentos' in d.documento.extensions, false);
    assert.deepEqual(h.refazer(d.documento).documento, r.documento);
});

test('remover o piano mantém baixo e percussão com os mesmos offsets; desfazer restaura tudo', () => {
    const importado = importar();
    const doc = importado.documento;
    const g = dados(doc).groups[0];
    const piano = g.members[0].sourceId;
    const r = planejarRemocaoMembro(doc, g.id, piano);
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    const d = r.documento;
    assert.equal(validarProjeto(d).valido, true);
    assert.equal(d.tracks.length, 3);
    assert.equal(d.clips.length, 3);
    assert.equal(d.sources.some((f) => f.id === piano), false, 'fonte órfã sai junto');
    const novo = dados(d).groups[0];
    assert.deepEqual(novo.members.map((m) => [m.role, m.offsetFrames]), [['baixo', 0], ['percussao', 120], ['ambiente', 2520]]);
    assert.deepEqual(d.clips.map((c) => c.startFrame), [0, 120, 2520]);
    assert.equal(novo.lengthFrames, g.lengthFrames);
    assert.deepEqual(validarProjeto(d).problemas, []);
    // soma continua válida (grupo consistente sem renormalizar)
    const pcm = new Map(novo.members.map((m) => [m.sourceId, [new Float32Array(m.lengthFrames)]]));
    assert.equal(somarGrupoAlinhado(novo, pcm).ok, true);

    const h = criarHistorico({ documento: doc });
    const a = h.executar(doc, r.comando, { rotulo: 'remover piano' });
    assert.deepEqual(a.documento, d);
    assert.deepEqual(h.desfazer(a.documento).documento, doc);
    assert.deepEqual(h.refazer(doc).documento, d);

    // manterFonte conserva a mídia; remover a origem exige nova origem; último membro recusado
    assert.equal(planejarRemocaoMembro(doc, g.id, piano, { manterFonte: true }).documento.sources.length, 4);
    assert.equal(planejarRemocaoMembro(doc, g.id, g.originSourceId).erro.codigo, CODIGOS_COMPARACAO.ORIGEM_REMOVIDA);
    const semOrigem = planejarRemocaoMembro(doc, g.id, g.originSourceId, { novaOrigem: g.members[1].sourceId });
    assert.equal(semOrigem.ok, true);
    assert.equal(dados(semOrigem.documento).groups[0].originSourceId, g.members[1].sourceId);
    assert.equal(planejarRemocaoMembro(doc, g.id, 'nao').erro.codigo, CODIGOS_COMPARACAO.MEMBRO_INEXISTENTE);
    let atual = doc;
    for (const m of g.members.slice(1)) atual = planejarRemocaoMembro(atual, g.id, m.sourceId, { novaOrigem: g.members[0].sourceId }).documento ?? atual;
    assert.equal(planejarRemocaoMembro(atual, g.id, g.members[0].sourceId).erro.codigo, CODIGOS_COMPARACAO.ULTIMO_MEMBRO);
});

test('fonte referenciada por outro clipe ou tomada permanece ao remover o membro', () => {
    const doc = importar().documento;
    const g = dados(doc).groups[0];
    const piano = g.members[0].sourceId;
    const comOutroClipe = structuredClone(doc);
    comOutroClipe.tracks.push(criarPista({ id: 'avulsa' }));
    comOutroClipe.clips.push(criarClipe({ id: 'extra', trackId: 'avulsa', sourceId: piano, startFrame: 0, durationFrames: 100 }));
    const r = planejarRemocaoMembro(comOutroClipe, g.id, piano);
    assert.equal(r.ok, true);
    assert.equal(r.documento.sources.some((f) => f.id === piano), true);
    assert.equal(r.documento.clips.some((c) => c.id === 'extra'), true);
});

test('deslocar membro move clipes e offsets no mesmo lote, com desfazer exato', () => {
    const doc = importar().documento;
    const g = dados(doc).groups[0];
    const baixo = g.members[1].sourceId; // offset 0, o mais cedo
    const r = planejarDeslocamentoMembro(doc, g.id, baixo, -50);
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    const n = dados(r.documento).groups[0];
    // baixo continua o mais cedo (0); os demais avançam 50 pela normalização
    assert.deepEqual(n.members.map((m) => m.offsetFrames), [650, 0, 170, 2570]);
    assert.deepEqual(r.documento.clips.map((c) => c.startFrame), [650, 0, 170, 2570]);
    assert.equal(n.lengthFrames, g.lengthFrames + 50);
    const h = criarHistorico({ documento: doc });
    const a = h.executar(doc, r.comando);
    assert.deepEqual(h.desfazer(a.documento).documento, doc);
    const mais = planejarDeslocamentoMembro(doc, g.id, baixo, 30);
    assert.deepEqual(mais.documento.clips.map((c) => c.startFrame), [570, 0, 90, 2490]);
    assert.equal(planejarDeslocamentoMembro(doc, g.id, 'x', 1).erro.codigo, CODIGOS_COMPARACAO.MEMBRO_INEXISTENTE);
    assert.equal(planejarDeslocamentoMembro(doc, g.id, baixo, 0.5).ok, false);
});

test('aceitação recusa deriva acima de 1 quadro e falta de medição; aceita dentro da tolerância e cai ao deslocar', () => {
    const doc = importar().documento;
    const g = dados(doc).groups[0];
    const outros = g.members.filter((m) => m.sourceId !== g.originSourceId).map((m) => m.sourceId);
    const medir = (d) => Object.fromEntries(outros.map((id, i) => [id, { atrasoInicio: 10, atrasoFim: 10 + (i === 0 ? d : 0) }]));
    const ruim = planejarAceitacao(doc, g.id, medir(2));
    assert.equal(ruim.ok, false);
    assert.equal(ruim.erro.codigo, CODIGOS_COMPARACAO.DERIVA_EXCEDE);
    assert.equal(aceitarComoSincronizado(g, medir(-2)).erro.codigo, CODIGOS_COMPARACAO.DERIVA_EXCEDE);
    assert.equal(aceitarComoSincronizado(g, {}).erro.codigo, CODIGOS_COMPARACAO.SEM_MEDICAO);
    assert.equal(aceitarComoSincronizado(g, { ...medir(0), [outros[0]]: { atrasoInicio: 3, atrasoFim: null } }).erro.codigo, CODIGOS_COMPARACAO.SEM_MEDICAO);
    assert.equal(aceitarComoSincronizado(g, medir(2), { tolerancia: 2 }).ok, true);

    const ok = planejarAceitacao(doc, g.id, medir(1));
    assert.equal(ok.ok, true, JSON.stringify(ok.erro));
    const aceito = dados(ok.documento).groups[0];
    assert.equal(aceito.acceptance.toleranceFrames, 1);
    assert.equal(aceito.acceptance.driftFrames[outros[0]], 1);
    assert.equal(g.originSourceId in aceito.acceptance.driftFrames, false);
    // sobrevive a salvar/reabrir; deslocar invalida a aceitação
    assert.equal(dados(JSON.parse(JSON.stringify(ok.documento))).groups[0].acceptance.toleranceFrames, 1);
    const movido = planejarDeslocamentoMembro(ok.documento, g.id, outros[0], 5);
    assert.equal('acceptance' in dados(movido.documento).groups[0], false);
});

test('comandos estruturais: inversa exata, recusas e uso dentro de lote', () => {
    const base = criarProjeto({
        id: 'x',
        sources: [criarFonte({ id: 's1', hash: 'a', name: 'a', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 1, originalFrames: 1000 })],
        groups: [criarGrupo({ id: 'g1' })],
        tracks: [criarPista({ id: 't1', parentGroupId: 'g1' }), criarPista({ id: 't2' })],
        clips: [criarClipe({ id: 'c1', trackId: 't1', sourceId: 's1', startFrame: 0, durationFrames: 100 }), criarClipe({ id: 'c2', trackId: 't2', sourceId: 's1', startFrame: 0, durationFrames: 100 })],
    }, opcoes());

    // remover pista exige remover seus clipes; remover fonte/grupo referenciados é recusado
    for (const comando of [{ pistas: ['t1'] }, { fontes: ['s1'] }, { grupos: ['g1'] }, { clipes: ['c1'], fontes: ['s1'] }]) {
        const r = aplicarComando(base, { tipo: 'remover-estrutura', ...comando });
        assert.equal(r.ok, false, JSON.stringify(comando));
        assert.equal(r.erro.codigo, CODIGOS_COMANDO.REFERENCIA_PENDENTE);
    }
    assert.equal(aplicarComando(base, { tipo: 'remover-estrutura', pistas: ['nao'] }).erro.codigo, CODIGOS_COMANDO.ESTRUTURA_INEXISTENTE);
    assert.equal(aplicarComando(base, { tipo: 'inserir-estrutura', pistas: [criarPista({ id: 't1' })] }).erro.codigo, CODIGOS_COMANDO.ID_EXISTENTE);

    // remover pista + clipes no meio das listas e desfazer com posição exata
    const rem = aplicarComando(base, { tipo: 'remover-estrutura', clipes: ['c1'], pistas: ['t1'], grupos: ['g1'] });
    assert.equal(rem.ok, true, JSON.stringify(rem.erro));
    assert.deepEqual(rem.documento.tracks.map((p) => p.id), ['t2']);
    const volta = aplicarComando(rem.documento, rem.inversa);
    assert.deepEqual(volta.documento, base);
    assert.deepEqual(aplicarComando(volta.documento, rem.direta).documento, rem.documento);

    // inserir no meio (indices) e fonte órfã removida
    const ins = aplicarComando(base, { tipo: 'inserir-estrutura', pistas: [criarPista({ id: 't0' })], indices: { pistas: [1] } });
    assert.deepEqual(ins.documento.tracks.map((p) => p.id), ['t1', 't0', 't2']);
    assert.deepEqual(aplicarComando(ins.documento, ins.inversa).documento, base);

    // dentro de lote junto com a extensão: já coberto pelos testes de importação; aqui lote misto estrutura + mover
    const lote = aplicarComando(base, { tipo: 'lote', comandos: [{ tipo: 'inserir-estrutura', pistas: [criarPista({ id: 't9' })], clipes: [criarClipe({ id: 'c9', trackId: 't9', sourceId: 's1', startFrame: 5, durationFrames: 10 })] }, { tipo: 'mover', clipeId: 'c1', startFrame: 50 }] });
    assert.equal(lote.ok, true, JSON.stringify(lote.erro));
    assert.deepEqual(aplicarComando(lote.documento, lote.inversa).documento, base);
    // resultado inválido (clipe de pista inexistente) é recusado pela validação do projeto
    assert.equal(aplicarComando(base, { tipo: 'inserir-estrutura', clipes: [criarClipe({ id: 'cx', trackId: 'nada', sourceId: 's1', startFrame: 0, durationFrames: 1 })] }).ok, false);
});
