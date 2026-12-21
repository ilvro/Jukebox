import test from 'node:test';
import assert from 'node:assert/strict';

import { criarGeradorIdSequencial, criarMarcador, criarProjeto } from '../studio/projeto.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { compilarPlano } from '../studio/plano-audio.mjs';
import { sha256Hex } from '../studio/instrumentos/derivados.mjs';
import { criarEnvelopeInstrumentos, lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';
import { planejarImportacaoStems } from '../studio/instrumentos/comparacao.mjs';
import { criarBancoComTimbresReferencia, criarBancoLocal } from '../studio/instrumentos/bancos.js';
import { criarSintetizador } from '../studio/instrumentos/sintese.js';
import { quantizarEHashear } from '../studio/instrumentos/timbres-referencia.mjs';
import { CODIGOS_TROCA, medirNivel, opcoesEscutaComparacao, planejarTroca, sugerirGanhoMonitoracao, verificarOrcamentoTroca } from '../studio/instrumentos/troca.mjs';
import { CODIGOS_TROCA_ADAPTADOR, criarTrocaInstrumento } from '../studio/instrumentos/troca.js';

const SR = 48000;
const opcoes = () => ({ gerarId: criarGeradorIdSequencial('x'), agora: () => '2026-12-13T00:00:00.000Z' });
const stem = (chave, papel, extra = {}) => ({ chave, hash: `h-${chave}`, nome: `${chave}.wav`, mimeType: 'audio/wav', originalSampleRate: SR, channels: 2, originalFrames: 96000, papel, ...extra });
const nota = (id, pitch, startFrame, durationFrames = 6000) => ({ id, pitch, startFrame, durationFrames, velocity: 100, channel: 0, origin: 'manual' });

/** Projeto com piano/baixo/bateria sincronizados (piano deslocado 600) e uma partitura "melodia". */
function cenario({ notas = [nota('n1', 60, 0), nota('n2', 64, 12000), nota('n3', 67, 24000)], revisao = 1 } = {}) {
    const base = criarProjeto({ id: 'prj', markers: [criarMarcador({ id: 'm', frame: 0 })] }, opcoes());
    const imp = planejarImportacaoStems(base, {
        referencia: 'bateria',
        stems: [stem('piano', 'piano', { deslocamento: { frames: 600 } }), stem('baixo', 'baixo'), stem('bateria', 'percussao')],
    }, opcoes());
    assert.equal(imp.ok, true, JSON.stringify(imp.erro));
    const projeto = imp.documento;
    const dados = lerExtensaoInstrumentos(projeto).dados;
    dados.scores.push({ id: 'par', revision: revisao, sampleRate: SR, origin: 'manual', notes: notas, controls: [] });
    projeto.extensions.instrumentos = criarEnvelopeInstrumentos(dados);
    assert.equal(validarProjeto(projeto).valido, true);
    const fontePiano = projeto.sources.find((f) => f.hash === 'h-piano');
    const grupo = dados.groups[0];
    return { projeto, grupo, fontePiano, alvo: { grupoId: grupo.id, sourceId: fontePiano.id } };
}

/** Sessão mínima com histórico (desfazer/refazer pelos comandos inversos). */
function sessaoFalsa(inicial) {
    const e = { documento: inicial, pilha: [] };
    return {
        e,
        executar(comando) {
            const r = aplicarComando(e.documento, comando);
            if (!r.ok) return r;
            e.pilha.push({ direta: r.direta, inversa: r.inversa });
            e.documento = r.documento;
            return r;
        },
        desfazer() { const p = e.pilha.pop(); e.documento = aplicarComando(e.documento, p.inversa).documento; e.refazer = p; },
        refazer() { e.documento = aplicarComando(e.documento, e.refazer.direta).documento; },
    };
}

function montar(cen, { banco, midias } = {}) {
    const bk = banco ?? criarBancoComTimbresReferencia();
    const sint = criarSintetizador({ banco: bk.banco, ceder: async () => {} });
    const sessao = sessaoFalsa(cen.projeto);
    const registradas = [];
    const registroMidias = midias ?? {
        async registrarMidia(entrada) { const hash = sha256Hex(entrada.bytes); registradas.push({ hash, nome: entrada.nome, mimeType: entrada.mimeType, bytes: entrada.bytes.length }); return { entrada: { hash, tamanhoBytes: entrada.bytes.length }, deduplicada: false }; },
    };
    const troca = criarTrocaInstrumento({ sintetizador: sint, registroMidias, sessao, obterProjeto: () => sessao.e.documento, gerarId: criarGeradorIdSequencial('y') });
    return { ...bk, sint, sessao, troca, registradas };
}

const planoDe = (doc, extra = {}) => compilarPlano(doc, { inicioFrame: 0, fimFrame: 200000, modo: 'escuta', ...extra });
const fontesTocando = (plano) => new Set(plano.eventos.map((e) => e.sourceId));

test('substituir: piano trocado por caixa de música sem duplicar a melodia; baixo e bateria continuam', async () => {
    const cen = cenario();
    const m = montar(cen);
    const r = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash: m.bankHashes['caixa-de-musica-teste'], alvo: cen.alvo, instrumentoNome: 'Caixa de música de teste' });
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    const doc = m.sessao.e.documento;
    assert.equal(validarProjeto(doc).valido, true);

    for (const modo of ['escuta', 'publicacao']) {
        const plano = planoDe(doc, { modo });
        assert.equal(plano.ok, true);
        assert.equal(plano.bloqueado, false);
        const tocando = fontesTocando(plano);
        assert.equal(tocando.has(cen.fontePiano.id), false, `${modo}: o piano original não toca`);
        assert.equal(tocando.has(r.fonteId), true, `${modo}: a pista nova toca`);
        assert.equal(plano.eventos.filter((e) => e.sourceId === r.fonteId).length, 1, 'uma só melodia');
        assert.equal(tocando.size, 3); // baixo, bateria, nova
        assert.ok(plano.omitidos.some((o) => o.motivo === 'mudo'));
    }
    // original intacto no documento: fonte, clipe e pista do piano continuam lá; só o mudo mudou
    const pistaPiano = doc.tracks.find((p) => cen.projeto.clips.find((c) => c.sourceId === cen.fontePiano.id).trackId === p.id);
    assert.equal(pistaPiano.muted, true);
    assert.deepEqual(r.silenciadas, [pistaPiano.id]);
    assert.ok(doc.sources.some((f) => f.id === cen.fontePiano.id));
    assert.deepEqual(doc.clips.filter((c) => c.sourceId === cen.fontePiano.id), cen.projeto.clips.filter((c) => c.sourceId === cen.fontePiano.id));
});

test('dobrar: nada é silenciado, original e nova pista tocam juntos', async () => {
    const cen = cenario();
    const m = montar(cen);
    const r = await m.troca.trocar({ modo: 'dobrar', scoreId: 'par', bankHash: m.bankHashes['cordas-teste'], alvo: cen.alvo });
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    assert.deepEqual(r.silenciadas, []);
    const doc = m.sessao.e.documento;
    assert.ok(doc.tracks.every((p) => p.muted === false));
    const tocando = fontesTocando(planoDe(doc));
    assert.equal(tocando.has(cen.fontePiano.id), true);
    assert.equal(tocando.has(r.fonteId), true);
    assert.equal(tocando.size, 4);
});

test('modo explícito: sem modo válido a troca é recusada', () => {
    const cen = cenario();
    const m = montar(cen);
    const plano = m.sint.planejar(lerExtensaoInstrumentos(cen.projeto).dados.scores[0], m.bankHashes['piano-teste']).plano;
    const base = { scoreId: 'par', plano, saida: { hash: 'h', channels: 1, frames: plano.lengthFrames }, alvo: cen.alvo };
    assert.equal(planejarTroca(cen.projeto, { ...base, modo: undefined }).erro.codigo, CODIGOS_TROCA.MODO_INVALIDO);
    assert.equal(planejarTroca(cen.projeto, { ...base, modo: 'misturar' }).erro.codigo, CODIGOS_TROCA.MODO_INVALIDO);
});

// Banco de impulso: mede o alinhamento exato com latência declarada.
function bancoImpulso({ latencySeconds, gain = 1 }) {
    const pcm = new Float32Array(2400);
    pcm[0] = 1;
    const q = quantizarEHashear(pcm);
    const descritor = {
        format: 'sampler-wav-v1', name: 'impulso',
        zones: [{ id: 'z', pitchRange: [0, 127], velocityRange: [1, 127], rootPitch: 60, sampleHash: q.hash, sampleRate: SR, sampleFrames: 2400, sampleBytes: q.bytes, gain }],
        envelope: { attackSeconds: 0, decaySeconds: 0, sustainLevel: 1, releaseSeconds: 0 },
        capabilities: { minPitch: 0, maxPitch: 127, maxPolyphony: 8, pedal: false, latencySeconds, maxTailSeconds: 1, maxBytes: q.bytes },
    };
    const banco = criarBancoLocal();
    const reg = banco.registrar(descritor, new Map([[q.hash, { sampleRate: SR, frames: 2400, canais: [q.quantizado] }]]));
    return { banco, bankHashes: { impulso: reg.bankHash } };
}

test('sincronismo: o ataque da nota soa em ancoragem + startFrame; a latência é compensada e o resultado é reversível', async () => {
    const cen = cenario({ notas: [nota('n1', 60, 1000), nota('n2', 60, 20000)] });
    const m = montar(cen, { banco: bancoImpulso({ latencySeconds: 0.01 }) });
    const antes = structuredClone(cen.projeto);
    const r = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash: m.bankHashes.impulso, alvo: cen.alvo });
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    assert.equal(r.ancoragemFrame, 600); // quadro 0 da fonte do piano na linha do projeto (offset do membro)

    const doc = m.sessao.e.documento;
    const clipe = doc.clips.find((c) => c.id === r.clipeId);
    assert.equal(clipe.startFrame, 600);
    assert.equal(clipe.sourceOffsetFrame, 480); // latência medida do plano (0,01 s)
    const render = await m.sint.renderizar({ partitura: lerExtensaoInstrumentos(doc).dados.scores[0], bankHash: m.bankHashes.impulso });
    assert.equal(render.doCache, true);
    assert.equal(clipe.durationFrames, render.lengthFrames - 480);
    const impulsos = [];
    render.canais[0].forEach((v, i) => { if (v !== 0) impulsos.push(i); });
    assert.deepEqual(impulsos, [1000 + 480, 20000 + 480]);

    const plano = planoDe(doc);
    const ev = plano.eventos.find((e) => e.clipId === clipe.id);
    // quadro do projeto em que cada impulso soa = início do evento + (índice no WAV - offset na fonte)
    const soa = impulsos.map((i) => ev.inicioFrame + (i - ev.offsetFonteFrame));
    assert.deepEqual(soa, [600 + 1000, 600 + 20000]);

    // desfazer: documento idêntico ao original (fonte, pista, clipe, mudo, receita); refazer volta ao resultado
    const resultado = structuredClone(doc);
    m.sessao.desfazer();
    assert.deepEqual(m.sessao.e.documento, antes);
    assert.deepEqual(planoDe(m.sessao.e.documento), planoDe(antes));
    m.sessao.refazer();
    assert.deepEqual(m.sessao.e.documento, resultado);
});

test('receita e saída: instrumento por hash, latência/cauda do plano, hash do WAV registrado como saída e fonte', async () => {
    const cen = cenario();
    const m = montar(cen);
    const notasAntes = structuredClone(lerExtensaoInstrumentos(cen.projeto).dados.scores);
    const r = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash: m.bankHashes['piano-teste'], alvo: cen.alvo, instrumentoNome: 'Piano de teste', parametros: { v: 1 } });
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    const doc = m.sessao.e.documento;
    const dados = lerExtensaoInstrumentos(doc).dados;
    assert.equal(dados.recipes.length, 1);
    const rec = dados.recipes[0];
    assert.equal(rec.id, r.receitaId);
    assert.deepEqual(rec.instrument, { bankHash: m.bankHashes['piano-teste'], name: 'Piano de teste' });
    assert.equal(rec.scoreId, 'par');
    assert.equal(rec.scoreRevision, 1);
    assert.deepEqual(rec.parameters, { v: 1 });
    const prev = m.sint.planejar(dados.scores[0], m.bankHashes['piano-teste']).plano;
    assert.equal(rec.latencyFrames, prev.latencyFrames);
    assert.equal(rec.tailFrames, prev.tailFrames);
    assert.deepEqual(rec.outputHashes, [r.hashSaida]);
    assert.equal(m.registradas.length, 1);
    assert.equal(m.registradas[0].hash, r.hashSaida);
    assert.equal(m.registradas[0].mimeType, 'audio/wav');
    const fonte = doc.sources.find((f) => f.id === r.fonteId);
    assert.equal(fonte.hash, r.hashSaida);
    assert.equal(fonte.originalFrames, prev.lengthFrames);
    assert.equal(fonte.originalSampleRate, SR);
    assert.deepEqual(dados.scores, notasAntes, 'partitura e notas intactas');
    // a pista nova fica no grupo do Studio do alvo
    const pistaNova = doc.tracks.find((p) => p.id === r.pistaId);
    assert.equal(pistaNova.parentGroupId, cen.grupo.studioGroupId);
    // o grupo sincronizado não ganhou membros
    assert.equal(dados.groups[0].members.length, 3);

    // trocar de novo com a mesma receita: reaproveita receita, fonte e não duplica a saída
    const antesSegunda = m.sessao.e.documento;
    const r2 = await m.troca.trocar({ modo: 'dobrar', scoreId: 'par', bankHash: m.bankHashes['piano-teste'], alvo: cen.alvo, instrumentoNome: 'Piano de teste', parametros: { v: 1 } });
    assert.equal(r2.ok, true, JSON.stringify(r2.erro));
    assert.equal(r2.renderDoCache, true);
    const d2 = lerExtensaoInstrumentos(m.sessao.e.documento).dados;
    assert.equal(d2.recipes.length, 1);
    assert.deepEqual(d2.recipes[0].outputHashes, [r.hashSaida]);
    assert.equal(r2.fonteId, r.fonteId);
    assert.equal(m.sessao.e.documento.sources.length, antesSegunda.sources.length);
    // outro parâmetro cria outra receita (cache e saída próprios)
    const r3 = await m.troca.trocar({ modo: 'dobrar', scoreId: 'par', bankHash: m.bankHashes['piano-teste'], alvo: cen.alvo, parametros: { v: 2 } });
    assert.equal(lerExtensaoInstrumentos(m.sessao.e.documento).dados.recipes.length, 2);
    assert.notEqual(r3.receitaId, r.receitaId);
});

test('alvo: pista avulsa, pista compartilhada bloqueada, ancoragem explícita e erros', async () => {
    const cen = cenario();
    const m = montar(cen);
    const trackId = cen.projeto.clips.find((c) => c.sourceId === cen.fontePiano.id).trackId;
    const r = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash: m.bankHashes['piano-teste'], alvo: { trackId }, ancoragemFrame: 1234 });
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    assert.equal(m.sessao.e.documento.clips.find((c) => c.id === r.clipeId).startFrame, 1234);
    assert.deepEqual(r.silenciadas, [trackId]);

    // pista com clipe de outra fonte: substituir calaria outro instrumento
    const compartilhada = structuredClone(cen.projeto);
    const clipeBaixo = compartilhada.clips.find((c) => c.sourceId !== cen.fontePiano.id);
    clipeBaixo.trackId = trackId;
    const plano = m.sint.planejar(lerExtensaoInstrumentos(compartilhada).dados.scores[0], m.bankHashes['piano-teste']).plano;
    const pedido = { modo: 'substituir', scoreId: 'par', plano, saida: { hash: 'h-novo', channels: 1, frames: plano.lengthFrames }, alvo: cen.alvo };
    assert.equal(planejarTroca(compartilhada, pedido).erro.codigo, CODIGOS_TROCA.ALVO_COMPARTILHADO);
    assert.equal(planejarTroca(cen.projeto, { ...pedido, alvo: { trackId: 'nao-existe' } }).erro.codigo, CODIGOS_TROCA.ALVO_INEXISTENTE);
    assert.equal(planejarTroca(cen.projeto, { ...pedido, alvo: { grupoId: 'g', sourceId: 'x' } }).erro.codigo, CODIGOS_TROCA.ALVO_INEXISTENTE);
    assert.equal(planejarTroca(cen.projeto, { ...pedido, ancoragemFrame: -1 }).erro.codigo, CODIGOS_TROCA.ANCORAGEM_INVALIDA);
    assert.equal(planejarTroca(cen.projeto, { ...pedido, scoreId: 'x' }).erro.codigo, CODIGOS_TROCA.PARTITURA_INEXISTENTE);
    assert.equal(planejarTroca(cen.projeto, { ...pedido, saida: { ...pedido.saida, frames: 5 } }).erro.codigo, CODIGOS_TROCA.SAIDA_INCONSISTENTE);
    assert.equal(planejarTroca(cen.projeto, { ...pedido, plano: { ...plano, scoreRevision: 9 } }).erro.codigo, CODIGOS_TROCA.PLANO_DESATUALIZADO);
});

test('falhas não alteram o projeto: banco ausente, nota fora da extensão, clipping e orçamento', async () => {
    const cen = cenario();
    const m = montar(cen);
    const antes = structuredClone(cen.projeto);
    const ausente = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash: 'e'.repeat(64), alvo: cen.alvo });
    assert.equal(ausente.ok, false);
    assert.equal(ausente.erro.codigo, 'BANCO_AUSENTE');
    const dentro = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash: m.bankHashes['piano-teste'], alvo: cen.alvo });
    assert.equal(dentro.ok, true); // controle: 60..67 cabem no piano

    const cen2 = cenario({ notas: [nota('grave', 40, 0)] });
    const m2 = montar(cen2);
    const grave = await m2.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash: m2.bankHashes['caixa-de-musica-teste'], alvo: cen2.alvo });
    assert.equal(grave.ok, false);
    assert.equal(grave.erro.erros[0].codigo, 'NOTA_FORA_DA_EXTENSAO');
    assert.deepEqual(m2.sessao.e.documento, cen2.projeto);
    assert.equal(m2.sessao.e.pilha.length, 0);

    const cen3 = cenario({ notas: [nota('forte', 60, 0)] });
    const m3 = montar(cen3, { banco: bancoImpulso({ latencySeconds: 0, gain: 4 }) });
    const clip = await m3.troca.trocar({ modo: 'dobrar', scoreId: 'par', bankHash: m3.bankHashes.impulso, alvo: cen3.alvo });
    assert.equal(clip.ok, false);
    assert.equal(clip.erro.codigo, CODIGOS_TROCA_ADAPTADOR.CLIPPING_NAO_CONFIRMADO);
    assert.equal(m3.sessao.e.pilha.length, 0);
    assert.equal(m3.registradas.length, 0);
    const confirmado = await m3.troca.trocar({ modo: 'dobrar', scoreId: 'par', bankHash: m3.bankHashes.impulso, alvo: cen3.alvo, confirmarClipping: true });
    assert.equal(confirmado.ok, true);

    assert.equal(verificarOrcamentoTroca({ lengthFrames: 8_000_000 }, 1).erro.codigo, CODIGOS_TROCA.ORCAMENTO_EXCEDIDO); // WAV > 15 MiB
    assert.equal(verificarOrcamentoTroca({ lengthFrames: 48000 }, 1).ok, true);
    assert.equal(verificarOrcamentoTroca({ lengthFrames: 48000 }, 1, { limiteBytesTrabalho: 1000 }).ok, false);
    assert.deepEqual(cen.projeto, antes);
});

test('mídia não registrada (limite ST03) interrompe sem tocar o documento', async () => {
    const cen = cenario();
    const m = montar(cen, { midias: { async registrarMidia() { return { entrada: { hash: null, tamanhoBytes: 1 }, deduplicada: false }; } } });
    const r = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash: m.bankHashes['piano-teste'], alvo: cen.alvo });
    assert.equal(r.erro.codigo, CODIGOS_TROCA_ADAPTADOR.MIDIA_NAO_REGISTRADA);
    assert.deepEqual(m.sessao.e.documento, cen.projeto);
});

test('comparação: monitoração privada original/resultado e ganho sugerido sem alterar o documento', async () => {
    const cen = cenario();
    const m = montar(cen);
    const r = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash: m.bankHashes['piano-teste'], alvo: cen.alvo });
    const doc = m.sessao.e.documento;
    const copia = structuredClone(doc);
    const original = planoDe(doc, opcoesEscutaComparacao(r, 'original'));
    // em `substituir` o original já está mudo no documento; a vista "original" silencia só a nova e o plano fica sem melodia
    assert.equal(fontesTocando(original).has(r.fonteId), false);
    const resultado = planoDe(doc, opcoesEscutaComparacao(r, 'resultado'));
    assert.equal(fontesTocando(resultado).has(r.fonteId), true);
    assert.deepEqual(opcoesEscutaComparacao(r, 'ambos'), { mudoPrivado: [], solo: [] });
    assert.deepEqual(doc, copia);

    const a = medirNivel([Float32Array.of(0.5, -0.5)]);
    const b = medirNivel([Float32Array.of(0.25, -0.25)]);
    assert.deepEqual([a.pico, a.rms], [0.5, 0.5]);
    const g = sugerirGanhoMonitoracao(a.rms, b.rms);
    assert.ok(Math.abs(g.ganho - 2) < 1e-12 && Math.abs(g.db - 6.0206) < 1e-3 && !g.limitado);
    assert.equal(sugerirGanhoMonitoracao(1, 1e-9).limitado, true);
    assert.deepEqual(sugerirGanhoMonitoracao(0, 1), { ganho: 1, db: 0, limitado: false });
});
