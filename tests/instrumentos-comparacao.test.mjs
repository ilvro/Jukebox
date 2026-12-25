import test from 'node:test';
import assert from 'node:assert/strict';

import { carregarDocumentoProtegido, criarClipe, criarFonte, criarGeradorIdSequencial, criarGrupo, criarMarcador, criarPista, criarProjeto } from '../studio/projeto.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import { CODIGOS_COMANDO, aplicarComando } from '../studio/comandos.mjs';
import { criarHistorico } from '../studio/historico.mjs';
import { lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';
import { compilarPlano } from '../studio/plano-audio.mjs';
import { somarGrupoAlinhado } from '../studio/instrumentos/alinhamento.mjs';
import {
    CODIGOS_COMPARACAO,
    aceitarComoSincronizado,
    planejarAceitacao,
    fatiaNaLinhaDoGrupo,
    isolarImpulsos,
    medirMembroNoGrupo,
    planejarDefinirOrigem,
    planejarDeslocamentoMembro,
    planejarImportacaoStems,
    planejarPapelMembro,
    planejarRemocaoMembro,
} from '../studio/instrumentos/comparacao.mjs';
import { criarRevisaoManual, editarNotas, incorporarAnalise } from '../studio/instrumentos/revisoes.mjs';
import {
    AVISO_CANCELAMENTO_QUALIDADE,
    CODIGOS_REVISAO_SEPARACAO,
    MODOS_FUNDO,
    diagnosticarDiferencasPorJanela,
    estimarGanhoEAtraso,
    montarComparacaoSeparacao,
    planejarAvaliacaoTomada,
    planejarReparoSeparacao,
} from '../studio/instrumentos/revisao-separacao.mjs';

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

test('origem e papel: planos de uma entrada; trocar de origem derruba a aceitação', () => {
    const doc = importar().documento;
    const g = dados(doc).groups[0];
    const outros = g.members.filter((m) => m.sourceId !== g.originSourceId);
    const ok = planejarAceitacao(doc, g.id, Object.fromEntries(outros.map((m) => [m.sourceId, { atrasoInicio: 0, atrasoFim: 0 }])));
    assert.equal(ok.ok, true);
    const nova = planejarDefinirOrigem(ok.documento, g.id, outros[0].sourceId);
    const g2 = dados(nova.documento).groups[0];
    assert.equal(g2.originSourceId, outros[0].sourceId);
    assert.equal('acceptance' in g2, false);
    assert.equal(planejarDefinirOrigem(doc, g.id, 'x').ok, false);
    const papel = planejarPapelMembro(doc, g.id, outros[0].sourceId, '  guitarra ');
    assert.equal(dados(papel.documento).groups[0].members.find((m) => m.sourceId === outros[0].sourceId).role, 'guitarra');
    assert.equal(planejarPapelMembro(doc, g.id, outros[0].sourceId, ' ').ok, false);
    const h = criarHistorico({ documento: doc });
    const a = h.executar(doc, papel.comando);
    assert.deepEqual(h.desfazer(a.documento).documento, doc);
});

test('medição de atraso do membro no início e no fim, a partir de PCM com cliques conhecidos', () => {
    const doc = importar().documento;
    const g = dados(doc).groups[0];
    const [piano, baixo, bateria] = g.members;
    const n = 96000;
    const clique = (pos, amp = 1) => { const x = new Float32Array(n); for (const p of pos) x[p] = amp; return x; };
    // referência = bateria (offset 120): cliques em 100 e n-200 da mídia; baixo (offset 0) com a mesma sincronia
    const ref = clique([100, n - 200]);
    const mem = new Float32Array(n);
    const atrasoIni = 3;
    const atrasoFim = 3; // sem deriva
    // grupo: baixo começa em 0, bateria em 120 -> clique da bateria em 220; no baixo deve estar em 220 + atraso => mídia 220 + atraso
    mem[220 + atrasoIni] = 1;
    mem[n - 200 + 120 + atrasoFim] = 1;
    const pcm = new Map([[bateria.sourceId, [ref]], [baixo.sourceId, [mem]], [piano.sourceId, [new Float32Array(n)]]]);
    const r = medirMembroNoGrupo(g, baixo.sourceId, pcm, { trechoFrames: 4800 });
    assert.equal(r.ok, true);
    assert.deepEqual([r.atrasoInicio, r.atrasoFim, r.deriva.derivaFrames, r.deriva.excede], [3, 3, 0, false]);
    // com deriva de 2 quadros no fim: excede e a aceitação é recusada
    const mem2 = new Float32Array(n);
    mem2[220 + 3] = 1;
    mem2[n - 200 + 120 + 5] = 1;
    pcm.set(baixo.sourceId, [mem2]);
    const r2 = medirMembroNoGrupo(g, baixo.sourceId, pcm, { trechoFrames: 4800 });
    assert.deepEqual([r2.atrasoInicio, r2.atrasoFim, r2.deriva.derivaFrames, r2.deriva.excede], [3, 5, 2, true]);
    const med = { [baixo.sourceId]: { atrasoInicio: r2.atrasoInicio, atrasoFim: r2.atrasoFim } };
    assert.equal(aceitarComoSincronizado(g, { ...med, [piano.sourceId]: { atrasoInicio: 0, atrasoFim: 0 }, [g.members[3].sourceId]: { atrasoInicio: 0, atrasoFim: 0 } }).erro.codigo, CODIGOS_COMPARACAO.DERIVA_EXCEDE);
    // sem PCM: erro; mídia silenciosa: atraso nulo (nunca inferido)
    assert.equal(medirMembroNoGrupo(g, baixo.sourceId, new Map()).ok, false);
    pcm.set(baixo.sourceId, [new Float32Array(n)]);
    assert.equal(medirMembroNoGrupo(g, baixo.sourceId, pcm, { trechoFrames: 4800 }).atrasoInicio, null);
});

test('auxiliares de medição: impulsos isolados e fatia na linha do tempo do grupo', () => {
    const x = Float32Array.from([0.1, 0.9, -1, 0.4, 0]);
    assert.deepEqual([...isolarImpulsos(x)], [0, 0.9, -1, 0, 0].map(Math.fround));
    assert.ok(isolarImpulsos(new Float32Array(4)).every((v) => v === 0));
    const g = { members: [{ sourceId: 'a', offsetFrames: 2, lengthFrames: 3, trimStartFrames: 1 }] };
    assert.deepEqual([...fatiaNaLinhaDoGrupo(g, 'a', Float32Array.from([9, 1, 2, 3, 4]), 0, 7)], [0, 0, 1, 2, 3, 0, 0]);
});

test('mudo privado entra só no plano da escuta e não altera o documento', () => {
    const doc = importar().documento;
    const copia = structuredClone(doc);
    const mudo = [doc.tracks[0].id];
    const escuta = compilarPlano(doc, { inicioFrame: 0, fimFrame: 1000, modo: 'escuta', mudoPrivado: mudo });
    assert.ok(escuta.omitidos.some((o) => o.trackId === mudo[0] && o.motivo === 'mudo'));
    assert.equal(escuta.eventos.some((e) => e.trackId === mudo[0]), false);
    const pub = compilarPlano(doc, { inicioFrame: 0, fimFrame: 1000, modo: 'publicacao', mudoPrivado: mudo });
    assert.equal(pub.omitidos.some((o) => o.trackId === mudo[0]), false);
    assert.deepEqual(doc, copia);
});

// ---------------------------------------------------------------------------
// IN08a e IN08b — Revisão de separação, comparação sincronizada e reparos
// ---------------------------------------------------------------------------

function senoide(tamanho, freqHz, amplitude, taxa = 48000) {
    const out = new Float32Array(tamanho);
    for (let i = 0; i < tamanho; i++) {
        out[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / taxa);
    }
    return out;
}

test('IN08a: fixture com vazamento e fixture com perda de fundo são localizadas por janela e no resíduo', () => {
    const n = 4096;
    const janela = 1024;
    const refAlvo = senoide(n, 440, 0.35);
    const refFundo = senoide(n, 110, 0.5);
    const original = Float32Array.from({ length: n }, (_, i) => refAlvo[i] + refFundo[i]);

    // Fixture 1: vazamento de 40% do fundo no alvo apenas na janela [1024, 2048)
    const alvoComVazamento = new Float32Array(refAlvo);
    for (let i = 1024; i < 2048; i++) alvoComVazamento[i] += 0.4 * refFundo[i];
    const diagVaz = diagnosticarDiferencasPorJanela({
        referenciaAlvo: refAlvo,
        referenciaFundo: refFundo,
        estimativaAlvo: alvoComVazamento,
        estimativaFundo: refFundo,
        tamanhoJanelaQuadros: janela,
    });
    assert.equal(diagVaz.ok, true);
    assert.deepEqual(diagVaz.vazamentos.map((j) => [j.startFrame, j.endFrame]), [[1024, 2048]]);
    assert.equal(diagVaz.perdasDeFundo.length, 0);

    const compVaz = montarComparacaoSeparacao({
        original,
        alvo: alvoComVazamento,
        demaisCanais: [refFundo],
        modoFundo: 'soma-canais',
    });
    assert.equal(compVaz.ok, true);
    // Resíduo é zero fora da janela [1024, 2048) e não nulo dentro dela
    let picoFora = 0;
    let picoDentro = 0;
    for (let i = 0; i < n; i++) {
        const v = Math.abs(compVaz.residuo[i]);
        if (i >= 1024 && i < 2048) picoDentro = Math.max(picoDentro, v);
        else picoFora = Math.max(picoFora, v);
    }
    assert.ok(picoFora < 1e-6);
    assert.ok(picoDentro > 0.15);

    // Fixture 2: perda de fundo (queda de ~6 dB) apenas na janela [2048, 3072)
    const fundoComPerda = new Float32Array(refFundo);
    for (let i = 2048; i < 3072; i++) fundoComPerda[i] *= 0.5;
    const diagPerda = diagnosticarDiferencasPorJanela({
        referenciaAlvo: refAlvo,
        referenciaFundo: refFundo,
        estimativaAlvo: refAlvo,
        estimativaFundo: fundoComPerda,
        tamanhoJanelaQuadros: janela,
    });
    assert.equal(diagPerda.ok, true);
    assert.equal(diagPerda.vazamentos.length, 0);
    assert.deepEqual(diagPerda.perdasDeFundo.map((j) => [j.startFrame, j.endFrame]), [[2048, 3072]]);
    assert.ok(diagPerda.perdasDeFundo[0].perdaFundoDb > 5.5);

    const compPerda = montarComparacaoSeparacao({
        original,
        alvo: refAlvo,
        demaisCanais: [fundoComPerda],
        modoFundo: 'soma-canais',
    });
    assert.equal(compPerda.ok, true);
    assert.ok(compPerda.metricas.rmsResiduo > 0.05);
});

test('IN08a: soma-canais vs subtracao-alinhada mede ganho/atraso, registra aviso e nunca muta buffers originais', () => {
    assert.deepEqual(MODOS_FUNDO, ['soma-canais', 'subtracao-alinhada']);
    const n = 2048;
    const alvoLimpo = new Float32Array(n);
    const fundoLimpo = new Float32Array(n);
    // Sinais estritamente ortogonais na janela [256, 1280): fundo (4 ciclos) e alvo (16 + 37 ciclos)
    for (let i = 0; i < n; i++) {
        fundoLimpo[i] = 0.2 * Math.sin((2 * Math.PI * 4 * i) / 1024);
    }
    for (let k = 0; k < 1024; k++) {
        alvoLimpo[256 + k] = 0.5 * Math.sin((2 * Math.PI * 16 * k) / 1024) + 0.35 * Math.sin((2 * Math.PI * 37 * k) / 1024);
    }
    const original = Float32Array.from({ length: n }, (_, i) => alvoLimpo[i] + fundoLimpo[i]);

    // Alvo estimado com ganho 0.5 e atraso de +7 quadros em relação à mistura
    const atrasoReal = 7;
    const ganhoEstimado = 0.5;
    const alvoAtrasado = new Float32Array(n);
    for (let i = atrasoReal; i < n; i++) alvoAtrasado[i] = ganhoEstimado * alvoLimpo[i - atrasoReal];

    const origBytesAntes = new Uint8Array(original.buffer.slice(0));
    const alvoBytesAntes = new Uint8Array(alvoAtrasado.buffer.slice(0));
    const fundoBytesAntes = new Uint8Array(fundoLimpo.buffer.slice(0));

    const est = estimarGanhoEAtraso(original, alvoAtrasado, { janelaAtrasoQuadros: 32 });
    assert.equal(est.atrasoQuadros, atrasoReal);
    assert.ok(Math.abs(est.ganho - (1 / ganhoEstimado)) < 1e-3);

    const modoSoma = montarComparacaoSeparacao({
        original,
        alvo: alvoLimpo,
        demaisCanais: [fundoLimpo],
        modoFundo: 'soma-canais',
        alvoRmsDbfs: -18,
    });
    assert.equal(modoSoma.ok, true);
    assert.equal(modoSoma.modoFundo, 'soma-canais');
    assert.equal(modoSoma.avisoQualidade, null);
    assert.equal(modoSoma.ganhoMedido, null);
    // Ganhos de monitoração deixam original, alvo, fundo e soma no mesmo RMS de referência
    const refRms = modoSoma.normalizacaoMonitoracao.alvoRmsReferencia;
    for (const faixa of ['original', 'alvo', 'fundo', 'soma']) {
        const info = modoSoma.normalizacaoMonitoracao[faixa];
        assert.ok(Math.abs(info.rms * info.ganhoLinear - refRms) < 1e-6);
    }

    const modoSub = montarComparacaoSeparacao({
        original,
        alvo: alvoAtrasado,
        modoFundo: 'subtracao-alinhada',
        janelaAtrasoQuadros: 32,
    });
    assert.equal(modoSub.ok, true);
    assert.equal(modoSub.modoFundo, 'subtracao-alinhada');
    assert.equal(modoSub.atrasoQuadros, atrasoReal);
    assert.ok(Math.abs(modoSub.ganhoMedido - (1 / ganhoEstimado)) < 1e-3);
    assert.equal(modoSub.avisoQualidade, AVISO_CANCELAMENTO_QUALIDADE);
    // Após subtração alinhada, o alvo foi cancelado e o fundo recuperado coincide com fundoLimpo
    assert.ok(Math.abs(modoSub.fundo[500] - fundoLimpo[500]) < 1e-3);

    // Bytes dos buffers originais permanecem intactos
    assert.deepEqual(new Uint8Array(original.buffer), origBytesAntes);
    assert.deepEqual(new Uint8Array(alvoAtrasado.buffer), alvoBytesAntes);
    assert.deepEqual(new Uint8Array(fundoLimpo.buffer), fundoBytesAntes);
    // Modo inválido é recusado
    assert.equal(montarComparacaoSeparacao({ original, alvo: alvoLimpo, modoFundo: 'invalido' }).erro.codigo, CODIGOS_REVISAO_SEPARACAO.MODO_FUNDO_INVALIDO);
});

function projetoComTomadaENotasCorrigidas() {
    const base = importar().documento;
    const g = dados(base).groups[0];
    const piano = g.members[0];
    const fontePiano = base.sources.find((f) => f.id === piano.sourceId);

    const analise = incorporarAnalise(base, {
        take: {
            id: 'tomada-inf-1',
            sourceId: fontePiano.id,
            sourceHash: fontePiano.hash,
            startFrame: 0,
            endFrame: 96000,
            sampleRate: 48000,
            protocolVersion: '1.0',
            tool: 'separador-teste',
            model: 'modelo-v1',
            parameters: { alvo: 'piano' },
            outputHashes: ['h-saida-inf'],
            origin: 'estimada',
        },
        score: {
            id: 'partitura-inf-1',
            notes: [{ id: 'n1', startFrame: 0, durationFrames: 4800, pitch: 60, velocity: 100, channel: 0 }],
        },
    }, opcoes());
    assert.equal(analise.ok, true);

    const revManual = criarRevisaoManual(analise.documento, 'partitura-inf-1', { id: 'partitura-man-1' });
    assert.equal(revManual.ok, true);
    const editada = editarNotas(revManual.documento, 'partitura-man-1', {
        atualizar: [{ id: 'n1', pitch: 64 }],
        adicionar: [{ id: 'n2', startFrame: 4800, durationFrames: 4800, pitch: 67, velocity: 95, channel: 0 }],
    });
    assert.equal(editada.ok, true);
    return editada.documento;
}

test('IN08b: reparos (atenuação parcial, região com fades, canal melhor) criam nova camada e tomada sem sobrescrever inferida nem notas', () => {
    const doc = projetoComTomadaENotasCorrigidas();
    const tomadaAntes = structuredClone(dados(doc).takes[0]);
    const scoresAntes = structuredClone(dados(doc).scores);
    const pistasAntes = doc.tracks.length;
    const gerador = criarGeradorIdSequencial('rep');

    // 1. Atenuação parcial + reparo por região com fades
    const rep1 = planejarReparoSeparacao(doc, {
        tomadaId: 'tomada-inf-1',
        nomeCamada: 'Piano reparado (região)',
        gerarId: gerador,
        operacoes: [
            { tipo: 'atenuacao-parcial', ganhoDb: -6 },
            { tipo: 'reparo-regiao', startFrame: 2400, endFrame: 12000, ganhoAlvo: 0.5, fadeInFrames: 480, fadeOutFrames: 960 },
        ],
    });
    assert.equal(rep1.ok, true, JSON.stringify(rep1.erro));
    assert.equal(validarProjeto(rep1.documento).valido, true);
    assert.equal(rep1.documento.tracks.length, pistasAntes + 1);
    assert.equal(rep1.pista.name, 'Piano reparado (região)');
    assert.equal(rep1.pista.parentGroupId, dados(doc).groups[0].studioGroupId);
    assert.equal(rep1.clipe.startFrame, 2400);
    assert.equal(rep1.clipe.durationFrames, 9600);
    assert.equal(rep1.clipe.fadeIn, 480);
    assert.equal(rep1.clipe.fadeOut, 960);

    const ext1 = dados(rep1.documento);
    assert.equal(ext1.takes.length, 2);
    assert.deepEqual(ext1.takes[0], tomadaAntes, 'tomada inferida bruta intacta');
    assert.deepEqual(ext1.scores, scoresAntes, 'partituras e notas corrigidas intactas');
    assert.equal(rep1.tomadaReparo.origin, 'manual');
    assert.equal(rep1.tomadaReparo.parameters.reparoDeTomadaId, 'tomada-inf-1');

    // 2. Importar canal melhor com nova fonte
    const rep2 = planejarReparoSeparacao(rep1.documento, {
        tomadaId: 'tomada-inf-1',
        nomeCamada: 'Piano canal melhor',
        gerarId: gerador,
        novaFonte: {
            id: 'src-canal-melhor',
            hash: 'h-canal-melhor',
            name: 'piano-limpo.wav',
            mimeType: 'audio/wav',
            originalSampleRate: 48000,
            channels: 2,
            originalFrames: 96000,
        },
        operacoes: [{ tipo: 'importar-canal-melhor', sourceId: 'src-canal-melhor', sourceHash: 'h-canal-melhor' }],
    });
    assert.equal(rep2.ok, true, JSON.stringify(rep2.erro));
    assert.equal(validarProjeto(rep2.documento).valido, true);
    assert.equal(rep2.tomadaReparo.sourceId, 'src-canal-melhor');
    assert.equal(rep2.tomadaReparo.sourceHash, 'h-canal-melhor');
    assert.equal(dados(rep2.documento).takes.length, 3);
    assert.deepEqual(dados(rep2.documento).takes[0], tomadaAntes);
    assert.deepEqual(dados(rep2.documento).scores, scoresAntes);

    // Desfazer pelo histórico restaura exatamente
    const h = criarHistorico({ documento: doc });
    const a1 = h.executar(doc, rep1.comando, { rotulo: 'reparo região' });
    assert.equal(a1.ok, true);
    assert.deepEqual(a1.documento, rep1.documento);
    assert.deepEqual(h.desfazer(a1.documento).documento, doc);
    assert.deepEqual(h.refazer(doc).documento, rep1.documento);

    // Erros de validação
    assert.equal(planejarReparoSeparacao(doc, { tomadaId: 'nao-existe', operacoes: [{ tipo: 'atenuacao-parcial', ganhoDb: -3 }] }).erro.codigo, CODIGOS_REVISAO_SEPARACAO.TOMADA_INEXISTENTE);
    assert.equal(planejarReparoSeparacao(doc, { tomadaId: 'tomada-inf-1', operacoes: [{ tipo: 'atenuacao-parcial', ganhoDb: 3 }] }).erro.codigo, CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA);
    assert.equal(planejarReparoSeparacao(doc, { tomadaId: 'tomada-inf-1', operacoes: [{ tipo: 'reparo-regiao', startFrame: 0, endFrame: 100, ganhoAlvo: 1, fadeInFrames: 80, fadeOutFrames: 50 }] }).erro.codigo, CODIGOS_REVISAO_SEPARACAO.OPERACAO_INVALIDA);
});

test('IN08b: aprovar e recusar tomada são locais ao projeto, conservam grupo/fontes/notas e desfazem exatamente', () => {
    const doc = projetoComTomadaENotasCorrigidas();
    const gruposAntes = structuredClone(dados(doc).groups);
    const scoresAntes = structuredClone(dados(doc).scores);
    const fontesAntes = structuredClone(doc.sources);
    const pistasAntes = structuredClone(doc.tracks);

    // Aprovar tomada específica no projeto (sem escopo global)
    const aprov = planejarAvaliacaoTomada(doc, {
        tomadaId: 'tomada-inf-1',
        avaliacao: 'aceita',
        motivo: 'Separacao aprovada neste trecho',
    });
    assert.equal(aprov.ok, true, JSON.stringify(aprov.erro));
    assert.equal(aprov.escopoGlobal, false);
    assert.equal(aprov.alteraCapacidadesGlobais, false);
    assert.equal(dados(aprov.documento).takes[0].evaluation, 'aceita');
    assert.equal(dados(aprov.documento).takes[0].parameters.escopoGlobal, false);
    assert.deepEqual(dados(aprov.documento).groups, gruposAntes);
    assert.deepEqual(dados(aprov.documento).scores, scoresAntes);

    // Recusar tomada conserva fontes, pistas, grupo e notas, sem marcar aprovação global
    const recusa = planejarAvaliacaoTomada(aprov.documento, {
        tomadaId: 'tomada-inf-1',
        avaliacao: 'rejeitada',
        motivo: 'Vazamento excessivo de baixo',
    });
    assert.equal(recusa.ok, true, JSON.stringify(recusa.erro));
    assert.equal(recusa.escopoGlobal, false);
    assert.equal(recusa.alteraCapacidadesGlobais, false);
    assert.equal(dados(recusa.documento).takes[0].evaluation, 'rejeitada');
    assert.deepEqual(recusa.documento.sources, fontesAntes);
    assert.deepEqual(recusa.documento.tracks, pistasAntes);
    assert.deepEqual(dados(recusa.documento).groups, gruposAntes);
    assert.deepEqual(dados(recusa.documento).scores, scoresAntes);

    // Histórico ST06: desfazer recusa e aprovação restaura grupo, pistas e avaliação exatamente
    const h = criarHistorico({ documento: doc });
    const s1 = h.executar(doc, aprov.comando, { rotulo: 'aceitar tomada' });
    assert.equal(s1.ok, true);
    const s2 = h.executar(s1.documento, recusa.comando, { rotulo: 'recusar tomada' });
    assert.equal(s2.ok, true);

    const volta1 = h.desfazer(s2.documento);
    assert.deepEqual(volta1.documento, aprov.documento);
    assert.equal(dados(volta1.documento).takes[0].evaluation, 'aceita');

    const volta0 = h.desfazer(volta1.documento);
    assert.deepEqual(volta0.documento, doc);
    assert.equal(dados(volta0.documento).takes[0].evaluation, 'pendente');

    // Avaliação inválida e tomada inexistente
    assert.equal(planejarAvaliacaoTomada(doc, { tomadaId: 'tomada-inf-1', avaliacao: 'pendente' }).erro.codigo, CODIGOS_REVISAO_SEPARACAO.AVALIACAO_INVALIDA);
    assert.equal(planejarAvaliacaoTomada(doc, { tomadaId: 'inexistente', avaliacao: 'aceita' }).erro.codigo, CODIGOS_REVISAO_SEPARACAO.TOMADA_INEXISTENTE);
});
