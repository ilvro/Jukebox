import test from 'node:test';
import assert from 'node:assert/strict';

import { criarGeradorIdSequencial, criarMarcador, criarProjeto } from '../studio/projeto.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { compilarPlano } from '../studio/plano-audio.mjs';
import { criarRenderizador } from '../studio/renderizador.js';
import { criarArmazenamentoMemoria, criarRepositorioStudio, STORES_STUDIO } from '../studio/repositorio.js';
import { CODIGOS_PUBLICACAO, criarServicoPublicacoes, lerCabecalhoWav } from '../studio/publicacao.js';
import { sha256Hex } from '../studio/instrumentos/derivados.mjs';
import { criarEnvelopeInstrumentos, lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';
import { planejarImportacaoStems } from '../studio/instrumentos/comparacao.mjs';
import { editarNotas } from '../studio/instrumentos/revisoes.mjs';
import { criarBancoLocal } from '../studio/instrumentos/bancos.js';
import { criarSintetizador } from '../studio/instrumentos/sintese.js';
import { quantizarEHashear, gerarTimbreReferencia } from '../studio/instrumentos/timbres-referencia.mjs';
import { CODIGOS_TROCA, diagnosticarRecuperacao, planejarReligacao } from '../studio/instrumentos/troca.mjs';
import { CODIGOS_TROCA_ADAPTADOR, criarTrocaInstrumento } from '../studio/instrumentos/troca.js';

const SR = 48000;
const opcoes = () => ({ gerarId: criarGeradorIdSequencial('x'), agora: () => '2026-12-13T00:00:00.000Z' });
const stem = (chave, papel, extra = {}) => ({ chave, hash: `h-${chave}`, nome: `${chave}.wav`, mimeType: 'audio/wav', originalSampleRate: SR, channels: 2, originalFrames: 96000, papel, ...extra });
const nota = (id, pitch, startFrame, durationFrames = 6000) => ({ id, pitch, startFrame, durationFrames, velocity: 100, channel: 0, origin: 'manual' });

function cenario(notas = [nota('n1', 60, 1000), nota('n2', 60, 20000)]) {
    const base = criarProjeto({ id: 'prj', markers: [criarMarcador({ id: 'm', frame: 0 })] }, opcoes());
    const imp = planejarImportacaoStems(base, { referencia: 'bateria', stems: [stem('piano', 'piano', { deslocamento: { frames: 600 } }), stem('baixo', 'baixo'), stem('bateria', 'percussao')] }, opcoes());
    assert.equal(imp.ok, true);
    const projeto = imp.documento;
    const dados = lerExtensaoInstrumentos(projeto).dados;
    dados.scores.push({ id: 'par', revision: 1, sampleRate: SR, origin: 'manual', notes: notas, controls: [] });
    projeto.extensions.instrumentos = criarEnvelopeInstrumentos(dados);
    const fontePiano = projeto.sources.find((f) => f.hash === 'h-piano');
    return { projeto, fontePiano, alvo: { grupoId: dados.groups[0].id, sourceId: fontePiano.id } };
}

/** Banco de um impulso (um quadro) com a latência pedida: o alinhamento é mensurável no WAV e na mixagem. */
function registrarImpulso(banco, { latencySeconds, nome }) {
    const pcm = new Float32Array(2400);
    pcm[0] = 1;
    const q = quantizarEHashear(pcm);
    const descritor = {
        format: 'sampler-wav-v1', name: nome,
        zones: [{ id: 'z', pitchRange: [0, 127], velocityRange: [1, 127], rootPitch: 60, sampleHash: q.hash, sampleRate: SR, sampleFrames: 2400, sampleBytes: q.bytes, gain: 1 }],
        envelope: { attackSeconds: 0, decaySeconds: 0, sustainLevel: 1, releaseSeconds: 0 },
        capabilities: { minPitch: 0, maxPitch: 127, maxPolyphony: 8, pedal: false, latencySeconds, maxTailSeconds: 1, maxBytes: q.bytes },
    };
    return banco.registrar(descritor, new Map([[q.hash, { sampleRate: SR, frames: 2400, canais: [q.quantizado] }]])).bankHash;
}

/** "Armazenamento de mídia" que sobrevive ao reinício: hash -> bytes do WAV. */
function criarMidiasFalsas({ falhar = null } = {}) {
    const bytesPorHash = new Map();
    return {
        bytesPorHash,
        falhar,
        async registrarMidia(entrada) {
            if (this.falhar) throw this.falhar;
            const hash = sha256Hex(entrada.bytes);
            bytesPorHash.set(hash, entrada.bytes);
            return { entrada: { hash, tamanhoBytes: entrada.bytes.length }, deduplicada: false };
        },
    };
}

function sessaoFalsa(inicial) {
    const e = { documento: inicial, pilha: [], refazer: null };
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
        refazerUltimo() { e.documento = aplicarComando(e.documento, e.refazer.direta).documento; },
    };
}

function montarTroca(cen, { banco, midias = criarMidiasFalsas(), sintetizador } = {}) {
    const sint = sintetizador ?? criarSintetizador({ banco, ceder: async () => {} });
    const sessao = sessaoFalsa(cen.projeto);
    const troca = criarTrocaInstrumento({ sintetizador: sint, registroMidias: midias, sessao, obterProjeto: () => sessao.e.documento, gerarId: criarGeradorIdSequencial('y') });
    return { sint, sessao, troca, midias };
}

/** WAV PCM16 -> canais float (decodificação mínima do que o próprio Studio grava). */
function decodificarWav16(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const canaisN = v.getUint16(22, true);
    const frames = v.getUint32(40, true) / (2 * canaisN);
    const canais = Array.from({ length: canaisN }, () => new Float32Array(frames));
    for (let f = 0; f < frames; f++) for (let c = 0; c < canaisN; c++) canais[c][f] = v.getInt16(44 + (f * canaisN + c) * 2, true) / 32768;
    return { canais, sampleRate: v.getUint32(24, true), frames };
}

/** Contexto offline falso que realmente mistura (ganho 1, sem pan): grava quem tocou e produz saída. */
function criarOfflineFalso(registro) {
    return (canais, frames, sampleRate) => {
        const fontes = [];
        const ctx = {
            destination: { tipo: 'destino', connect() {}, disconnect() {} },
            createBuffer: (n, f, sr) => { const b = { dados: Array.from({ length: n }, () => new Float32Array(f)), copyToChannel(arr, i) { this.dados[i].set(arr); }, getChannelData(i) { return this.dados[i]; }, length: f, sampleRate: sr }; registro.buffers.push(b); return b; },
            createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }),
            createStereoPanner: () => ({ pan: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }),
            createBufferSource: () => { const s = { buffer: null, connect() {}, disconnect() {}, start(when, offset, dur) { fontes.push({ s: this, buffer: s.buffer, when, offset, dur }); }, stop() {} }; return s; },
            async startRendering() {
                const saida = Array.from({ length: canais }, () => new Float32Array(frames));
                for (const { buffer, when, offset, dur } of fontes) {
                    const ini = Math.round(when * sampleRate);
                    const off = Math.round(offset * sampleRate);
                    const n = Math.round(dur * sampleRate);
                    for (let i = 0; i < n && ini + i < frames; i++) for (let c = 0; c < canais; c++) saida[c][ini + i] += buffer.dados[Math.min(c, buffer.dados.length - 1)][off + i] ?? 0;
                }
                registro.fontesTocadas.push(...fontes.map((f) => f.buffer));
                return { getChannelData: (c) => saida[c] };
            },
        };
        return ctx;
    };
}

const planoPublicacao = (doc, fim = 100000) => compilarPlano(doc, { inicioFrame: 0, fimFrame: fim, modo: 'publicacao' });

test('reiniciar sem banco: o render de publicação usa o WAV sintetizado registrado, nunca o banco', async () => {
    const cen = cenario();
    const banco = criarBancoLocal();
    const bankHash = registrarImpulso(banco, { latencySeconds: 0.01, nome: 'impulso' });
    const m = montarTroca(cen, { banco });
    const r = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash, alvo: cen.alvo, instrumentoNome: 'Impulso' });
    assert.equal(r.ok, true, JSON.stringify(r.erro));

    // "Reinício": só o documento serializado e a mídia por hash sobrevivem. Banco novo e vazio, sem sintetizador.
    const reaberto = JSON.parse(JSON.stringify(m.sessao.e.documento));
    const bancoVazio = criarBancoLocal();
    assert.equal(bancoVazio.listar().length, 0);
    assert.equal(validarProjeto(reaberto).valido, true);

    const pedidos = [];
    const registro = { buffers: [], fontesTocadas: [] };
    const fontesPcm = {
        limiteBytes: 128 * 1024 * 1024,
        obterPcm(fonte) {
            pedidos.push(fonte.id);
            const bytes = m.midias.bytesPorHash.get(fonte.hash);
            if (bytes) { const w = decodificarWav16(bytes); return { canais: w.canais, sampleRate: w.sampleRate, convertedFrames: w.frames }; }
            return { canais: [new Float32Array(96000), new Float32Array(96000)], sampleRate: SR, convertedFrames: 96000 }; // stems originais (silêncio)
        },
        pinar: () => true,
        despinar: () => {},
    };
    const renderizador = criarRenderizador({ criarContextoOffline: criarOfflineFalso(registro), fontesPcm });
    const render = await renderizador.renderizar({ projeto: reaberto, inicioFrame: 0, fimFrame: 60000 });
    assert.equal(render.ok, true, JSON.stringify(render));
    assert.equal(pedidos.includes(cen.fontePiano.id), false, 'o piano original (mudo) não é carregado');
    assert.equal(pedidos.includes(r.fonteId), true, 'a fonte sintetizada é carregada como mídia comum');
    // o áudio que tocou é o WAV registrado: impulsos em ancoragem (600) + startFrame das notas
    const picos = [];
    render.canais[0].forEach((v, i) => { if (Math.abs(v) > 0.1) picos.push(i); });
    assert.deepEqual(picos, [600 + 1000, 600 + 20000]);
    assert.ok(registro.fontesTocadas.some((b) => b.dados[0].some((v) => v !== 0)));

    // publicar pelo serviço existente e tocar de novo a partir do repositório (outro "processo")
    const armazenamento = criarArmazenamentoMemoria();
    const servico = criarServicoPublicacoes({ repositorio: criarRepositorioStudio({ armazenamento }), gerarId: () => 'pub-1', criarUrl: () => 'blob:x', revogarUrl: () => {} });
    const pub = await servico.publicar({ render, projectId: reaberto.id, projectRevision: reaberto.revision, nome: 'Tema', destino: 'cena', publicacaoId: 'pub-tema' });
    assert.equal(pub.ok, true, JSON.stringify(pub));
    const volta = await servico.resolver({ publicacaoId: 'pub-tema', comUrl: false });
    assert.equal(volta.ok, true);
    const wav = new Uint8Array(await volta.blob.arrayBuffer());
    assert.deepEqual(lerCabecalhoWav(wav), { ok: true, canais: 2, sampleRate: SR, quadros: 60000 });
    assert.equal(decodificarWav16(wav).canais[0][600 + 1000] > 0.5, true);
});

test('efeitos: a saída sintetizada é seca; um efeito da pista nova entra uma única vez na publicação', async () => {
    const cen = cenario();
    const banco = criarBancoLocal();
    const bankHash = registrarImpulso(banco, { latencySeconds: 0, nome: 'impulso' });
    const m = montarTroca(cen, { banco });
    const r = await m.troca.trocar({ modo: 'dobrar', scoreId: 'par', bankHash, alvo: cen.alvo });
    const seco = planoPublicacao(m.sessao.e.documento);
    assert.deepEqual(seco.pistas.find((p) => p.id === r.pistaId).efeitos, []);
    const fonteAntes = m.sessao.e.documento.sources.find((f) => f.id === r.fonteId);

    const comEfeito = aplicarComando(m.sessao.e.documento, { tipo: 'efeito-adicionar', pistaId: r.pistaId, efeito: { tipo: 'lowpass' } });
    assert.equal(comEfeito.ok, true, JSON.stringify(comEfeito.erro));
    const plano = planoPublicacao(comEfeito.documento);
    assert.equal(plano.pistas.find((p) => p.id === r.pistaId).efeitos.length, 1);
    assert.equal(plano.pistas.filter((p) => p.efeitos.length > 0).length, 1, 'só a pista com efeito tem cadeia');
    // o efeito vive na pista, nunca no áudio registrado: a fonte e a saída da receita seguem idênticas
    const dep = comEfeito.documento.sources.find((f) => f.id === r.fonteId);
    assert.deepEqual(dep, fonteAntes);
    assert.deepEqual(lerExtensaoInstrumentos(comEfeito.documento).dados.recipes[0].outputHashes, [r.hashSaida]);
});

test('sem banco: diagnóstico mantém notas editáveis e áudio tocando; religar fica disponível', async () => {
    const cen = cenario();
    const banco = criarBancoLocal();
    const bankHash = registrarImpulso(banco, { latencySeconds: 0.01, nome: 'impulso' });
    const m = montarTroca(cen, { banco });
    const r = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash, alvo: cen.alvo });
    const reaberto = JSON.parse(JSON.stringify(m.sessao.e.documento));

    const sem = diagnosticarRecuperacao(reaberto, { bancos: [] });
    assert.equal(sem.notasEditaveis, true);
    assert.equal(sem.semBanco.length, 1);
    assert.equal(sem.semBanco[0].bankHash, bankHash);
    assert.equal(sem.semBanco[0].desatualizada, false);
    assert.deepEqual(sem.semBanco[0].fontes, [{ id: r.fonteId, hash: r.hashSaida, disponivel: true }]);
    assert.deepEqual(sem.semBanco[0].clipes, [r.clipeId]);
    assert.deepEqual(sem.semBanco[0].acao, { tipo: 'religar', receitaId: r.receitaId });
    assert.deepEqual(diagnosticarRecuperacao(reaberto, { bancos: [bankHash] }).semBanco, []);

    // tocar: o plano de escuta e o de publicação seguem sem erro nem bloqueio
    for (const modo of ['escuta', 'publicacao']) {
        const p = compilarPlano(reaberto, { inicioFrame: 0, fimFrame: 100000, modo });
        assert.equal(p.ok && !p.bloqueado, true);
        assert.ok(p.eventos.some((e) => e.sourceId === r.fonteId));
    }

    // notas continuam editáveis sem banco: a revisão sobe e o diagnóstico passa a marcar a receita como desatualizada
    const editado = editarNotas(reaberto, 'par', { adicionar: [nota('n3', 60, 30000)] }, opcoes());
    assert.equal(editado.ok, true, JSON.stringify(editado.erro));
    const dados = lerExtensaoInstrumentos(editado.documento).dados;
    assert.equal(dados.scores[0].revision, 2);
    assert.equal(dados.scores[0].notes.length, 3);
    assert.equal(dados.recipes[0].scoreRevision, 1, 'a receita preserva a revisão que usou');
    assert.equal(diagnosticarRecuperacao(editado.documento, { bancos: [] }).semBanco[0].desatualizada, true);
    // comando de edição pelo caminho do histórico também funciona sem banco
    const viaComando = aplicarComando(reaberto, editado.direta);
    assert.equal(viaComando.ok, true);
    // o áudio publicado continua intacto no documento editado
    assert.ok(planoPublicacao(editado.documento).eventos.some((e) => e.sourceId === r.fonteId));
});

test('religar com o banco de volta: nova receita (supersedes), fonte nova, clipes trocados, versão anterior mantida e reversível', async () => {
    const cen = cenario();
    const banco = criarBancoLocal();
    const bankHash = registrarImpulso(banco, { latencySeconds: 0.01, nome: 'impulso' });
    const m = montarTroca(cen, { banco });
    const r = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash, alvo: cen.alvo });

    // sem mudança: nada a religar e nenhuma entrada de histórico
    const profundidade = m.sessao.e.pilha.length;
    const igual = await m.troca.religar({ receitaId: r.receitaId });
    assert.equal(igual.ok && igual.semMudanca, true);
    assert.equal(m.sessao.e.pilha.length, profundidade);

    // notas editadas sem banco; depois o banco volta e a receita é religada à revisão nova
    const editado = editarNotas(m.sessao.e.documento, 'par', { adicionar: [nota('n3', 60, 30000)] }, opcoes());
    m.sessao.e.documento = editado.documento;
    const antes = structuredClone(m.sessao.e.documento);
    const l = await m.troca.religar({ receitaId: r.receitaId });
    assert.equal(l.ok, true, JSON.stringify(l.erro));
    assert.equal(l.semMudanca, false);
    const doc = m.sessao.e.documento;
    const dados = lerExtensaoInstrumentos(doc).dados;
    assert.equal(dados.recipes.length, 2);
    const nova = dados.recipes.find((x) => x.id === l.receitaId);
    const velha = dados.recipes.find((x) => x.id === r.receitaId);
    assert.equal(nova.supersedes, r.receitaId);
    assert.equal(nova.scoreRevision, 2);
    assert.deepEqual(nova.outputHashes, [l.hashSaida]);
    assert.deepEqual(velha.outputHashes, [r.hashSaida], 'a versão anterior mantém a saída');
    assert.ok(doc.sources.some((f) => f.id === r.fonteId), 'a fonte anterior continua no projeto');
    const clipe = doc.clips.find((c) => c.id === r.clipeId);
    assert.equal(clipe.sourceId, l.fonteId);
    assert.equal(clipe.startFrame, 600);
    assert.equal(clipe.sourceOffsetFrame, 480);
    assert.equal(validarProjeto(doc).valido, true);
    assert.equal(diagnosticarRecuperacao(doc, { bancos: [bankHash] }).semBanco.length, 0);

    // reversível: desfazer devolve o documento anterior; refazer volta ao religado
    const religado = structuredClone(doc);
    m.sessao.desfazer();
    assert.deepEqual(m.sessao.e.documento, antes);
    m.sessao.refazerUltimo();
    assert.deepEqual(m.sessao.e.documento, religado);
});

test('religar com outro banco escolhido explicitamente: nova receita, latência remapeada, sincronismo preservado', async () => {
    const cen = cenario();
    const banco = criarBancoLocal();
    const bankA = registrarImpulso(banco, { latencySeconds: 0.01, nome: 'A' });
    const bankB = registrarImpulso(banco, { latencySeconds: 0, nome: 'B' });
    const m = montarTroca(cen, { banco });
    const r = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash: bankA, alvo: cen.alvo });
    assert.equal(m.sessao.e.documento.clips.find((c) => c.id === r.clipeId).sourceOffsetFrame, 480);

    const l = await m.troca.religar({ receitaId: r.receitaId, bankHash: bankB });
    assert.equal(l.ok, true, JSON.stringify(l.erro));
    const doc = m.sessao.e.documento;
    const nova = lerExtensaoInstrumentos(doc).dados.recipes.find((x) => x.id === l.receitaId);
    assert.equal(nova.instrument.bankHash, bankB);
    assert.equal(nova.latencyFrames, 0);
    const clipe = doc.clips.find((c) => c.id === r.clipeId);
    assert.equal(clipe.sourceOffsetFrame, 0);
    // o ataque continua em ancoragem + startFrame (mesmo sem a latência de A)
    const wav = decodificarWav16(m.midias.bytesPorHash.get(l.hashSaida));
    const ev = planoPublicacao(doc).eventos.find((e) => e.clipId === clipe.id);
    const soa = [];
    wav.canais[0].forEach((v, i) => { if (v > 0.1) soa.push(ev.inicioFrame + (i - ev.offsetFonteFrame)); });
    assert.deepEqual(soa, [600 + 1000, 600 + 20000]);
    // banco ausente: religar recusa explicitamente, sem tocar o documento
    const copia = structuredClone(doc);
    const ausente = await m.troca.religar({ receitaId: l.receitaId, bankHash: 'e'.repeat(64) });
    assert.equal(ausente.ok, false);
    assert.equal(ausente.erro.codigo, 'BANCO_AUSENTE');
    assert.deepEqual(m.sessao.e.documento, copia);
});

test('planejarReligacao: erros de receita, plano desatualizado e clipes', async () => {
    const cen = cenario();
    const banco = criarBancoLocal();
    const bankHash = registrarImpulso(banco, { latencySeconds: 0, nome: 'A' });
    const m = montarTroca(cen, { banco });
    const r = await m.troca.trocar({ modo: 'dobrar', scoreId: 'par', bankHash, alvo: cen.alvo });
    const doc = m.sessao.e.documento;
    const partitura = lerExtensaoInstrumentos(doc).dados.scores[0];
    const plano = m.sint.planejar(partitura, bankHash).plano;
    const saida = { hash: 'h-novo', channels: 1, frames: plano.lengthFrames };
    assert.equal(planejarReligacao(doc, { receitaId: 'x', plano, saida }).erro.codigo, CODIGOS_TROCA.RECEITA_INEXISTENTE);
    assert.equal(planejarReligacao(doc, { receitaId: r.receitaId, plano: { ...plano, scoreRevision: 9 }, saida }).erro.codigo, CODIGOS_TROCA.PLANO_DESATUALIZADO);
    assert.equal(planejarReligacao(doc, { receitaId: r.receitaId, plano, saida: { ...saida, frames: 3 } }).erro.codigo, CODIGOS_TROCA.SAIDA_INCONSISTENTE);
    assert.equal(planejarReligacao(doc, { receitaId: r.receitaId, plano, saida, clipeIds: ['nao-toca'] }).erro.codigo, CODIGOS_TROCA.ALVO_INEXISTENTE);
    assert.equal(planejarReligacao(cen.projeto, { receitaId: r.receitaId, plano, saida }).erro.codigo, CODIGOS_TROCA.RECEITA_INEXISTENTE);
});

test('falha de quota, de render ou de publicação não substitui a versão anterior', async () => {
    const cen = cenario();
    const banco = criarBancoLocal();
    const bankA = registrarImpulso(banco, { latencySeconds: 0, nome: 'A' });
    const bankB = registrarImpulso(banco, { latencySeconds: 0.005, nome: 'B' });
    const m = montarTroca(cen, { banco });
    const r = await m.troca.trocar({ modo: 'substituir', scoreId: 'par', bankHash: bankA, alvo: cen.alvo });
    const intacto = structuredClone(m.sessao.e.documento);
    const historico = m.sessao.e.pilha.length;

    // 1) quota ao registrar a mídia sintetizada
    const quota = Object.assign(new Error('cheio'), { name: 'QuotaExceededError' });
    m.midias.falhar = quota;
    const q = await m.troca.religar({ receitaId: r.receitaId, bankHash: bankB });
    assert.equal(q.ok, false);
    assert.equal(q.erro.codigo, CODIGOS_TROCA_ADAPTADOR.QUOTA_EXCEDIDA);
    const qt = await m.troca.trocar({ modo: 'dobrar', scoreId: 'par', bankHash: bankB, alvo: cen.alvo });
    assert.equal(qt.erro.codigo, CODIGOS_TROCA_ADAPTADOR.QUOTA_EXCEDIDA);
    m.midias.falhar = null;

    // 2) falha no render (exceção inesperada) e cancelamento
    const quebrado = montarTroca(cen, { banco, sintetizador: { planejar: (...a) => m.sint.planejar(...a), renderizar: async () => { throw new Error('explodiu'); } } });
    quebrado.sessao.e.documento = structuredClone(intacto);
    const f = await quebrado.troca.religar({ receitaId: r.receitaId, bankHash: bankB });
    assert.equal(f.erro.codigo, CODIGOS_TROCA_ADAPTADOR.RENDER_FALHOU);
    assert.deepEqual(quebrado.sessao.e.documento, intacto);
    const ac = new AbortController();
    ac.abort();
    const c = await m.troca.religar({ receitaId: r.receitaId, bankHash: bankB, signal: ac.signal });
    assert.equal(c.ok, false);

    assert.deepEqual(m.sessao.e.documento, intacto);
    assert.equal(m.sessao.e.pilha.length, historico, 'nenhuma entrada de histórico nova');

    // 3) publicação: quota ao gravar a nova versão mantém a anterior resolvível
    let estourar = false;
    const armazenamento = criarArmazenamentoMemoria({
        aoExecutarOperacao: ({ store, operacao }) => {
            if (estourar && store === STORES_STUDIO.PUBLICATIONS && operacao === 'put') throw Object.assign(new Error('cheio'), { name: 'QuotaExceededError' });
        },
    });
    const servico = criarServicoPublicacoes({ repositorio: criarRepositorioStudio({ armazenamento }), gerarId: () => 'pub-z', criarUrl: () => 'blob:x', revogarUrl: () => {} });
    const registro = { buffers: [], fontesTocadas: [] };
    const fontesPcm = {
        limiteBytes: 128 * 1024 * 1024,
        obterPcm(fonte) {
            const bytes = m.midias.bytesPorHash.get(fonte.hash);
            if (bytes) { const w = decodificarWav16(bytes); return { canais: w.canais, sampleRate: w.sampleRate, convertedFrames: w.frames }; }
            return { canais: [new Float32Array(96000), new Float32Array(96000)], sampleRate: SR, convertedFrames: 96000 };
        },
        pinar: () => true, despinar: () => {},
    };
    const renderizador = criarRenderizador({ criarContextoOffline: criarOfflineFalso(registro), fontesPcm });
    const render = await renderizador.renderizar({ projeto: intacto, inicioFrame: 0, fimFrame: 30000 });
    const v1 = await servico.publicar({ render, projectId: 'prj', projectRevision: 1, nome: 'Tema', destino: 'faixa', publicacaoId: 'pub-tema' });
    assert.equal(v1.ok, true);
    estourar = true;
    const v2 = await servico.publicar({ render, projectId: 'prj', projectRevision: 2, nome: 'Tema', destino: 'faixa', publicacaoId: 'pub-tema' });
    assert.equal(v2.ok, false);
    assert.equal(v2.codigo, CODIGOS_PUBLICACAO.QUOTA_EXCEDIDA);
    const versoes = await servico.listarVersoes({ publicacaoId: 'pub-tema' });
    assert.equal(versoes.length, 1);
    const res = await servico.resolver({ publicacaoId: 'pub-tema', comUrl: false });
    assert.equal(res.ok && res.manifesto.hash, v1.manifesto.hash);
    assert.deepEqual(m.sessao.e.documento, intacto);
});

test('timbres de referência: o banco só é necessário para sintetizar, não para reabrir (hash do descritor identifica)', async () => {
    const t = gerarTimbreReferencia('piano-teste');
    const banco = criarBancoLocal();
    const reg = banco.registrar(t.descritor, t.amostras);
    const cen = cenario([nota('a', 60, 0), nota('b', 64, 12000)]);
    const m = montarTroca(cen, { banco });
    const r = await m.troca.trocar({ modo: 'dobrar', scoreId: 'par', bankHash: reg.bankHash, alvo: cen.alvo, instrumentoNome: 'Piano de teste' });
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    const reaberto = JSON.parse(JSON.stringify(m.sessao.e.documento));
    const novoBanco = criarBancoLocal();
    assert.equal(novoBanco.tem(reg.bankHash), false);
    const d = diagnosticarRecuperacao(reaberto, { bancos: novoBanco.listar() });
    assert.equal(d.semBanco[0].bankHash, reg.bankHash);
    // recuperar: registrar o mesmo banco de novo (mesmo hash) e religar não muda nada nem consome histórico
    novoBanco.registrar(t.descritor, t.amostras);
    const m2 = montarTroca({ projeto: reaberto }, { banco: novoBanco, midias: m.midias });
    const l = await m2.troca.religar({ receitaId: r.receitaId });
    assert.equal(l.ok && l.semMudanca, true);
    assert.equal(m2.sessao.e.pilha.length, 0);
});
