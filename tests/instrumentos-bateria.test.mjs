import test from 'node:test';
import assert from 'node:assert/strict';

import { criarGeradorIdSequencial, criarMarcador, criarProjeto } from '../studio/projeto.mjs';
import { validarProjeto } from '../studio/validacao.mjs';
import { aplicarComando } from '../studio/comandos.mjs';
import { criarEnvelopeInstrumentos, lerExtensaoInstrumentos, validarDadosInstrumentos } from '../studio/instrumentos/documento.mjs';
import { planejarImportacaoStems } from '../studio/instrumentos/comparacao.mjs';
import {
    CODIGOS_BATERIA,
    MAPA_GM_BATERIA,
    MODOS_KIT,
    PECAS_KIT,
    compararKitEmContexto,
    converterAtaquesParaPartitura,
    detectarAtaquesBateria,
    planejarTrocaKitBateria,
    revisarAtaquesBateria,
} from '../studio/instrumentos/bateria.mjs';

const SR = 48000;
const opcoes = (prefixo = 'b') => ({ gerarId: criarGeradorIdSequencial(prefixo), agora: () => '2026-12-13T00:00:00.000Z' });

/** PRNG determinístico para ruído de caixa/chimbal nas fixtures. */
function criarPrng(semente = 1337) {
    let s = semente >>> 0;
    return () => {
        s = (Math.imul(1664525, s) + 1013904223) >>> 0;
        return (s / 0x100000000) * 2 - 1;
    };
}

/** Adiciona um bumbo sintético (senoide grave 65 Hz com decaimento rápido). */
function adicionarBumbo(buf, inicio, amp = 0.85, duracaoMs = 80) {
    const n = Math.round((duracaoMs / 1000) * SR);
    for (let i = 0; i < n && inicio + i < buf.length; i++) {
        const t = i / SR;
        const env = Math.exp(-t / 0.025);
        buf[inicio + i] += amp * env * Math.sin(2 * Math.PI * 65 * t + 0.5);
    }
}

/** Adiciona uma caixa sintética (corpo 210 Hz + ruído de banda média). */
function adicionarCaixa(buf, inicio, amp = 0.7, duracaoMs = 70, rng = criarPrng(42)) {
    const n = Math.round((duracaoMs / 1000) * SR);
    let lp = 0;
    for (let i = 0; i < n && inicio + i < buf.length; i++) {
        const t = i / SR;
        const env = Math.exp(-t / 0.02);
        const ruido = rng();
        lp = lp + 0.25 * (ruido - lp);
        const sinal = 0.55 * Math.sin(2 * Math.PI * 210 * t + 0.4) + 0.45 * lp;
        buf[inicio + i] += amp * env * sinal;
    }
}

/** Adiciona um chimbal sintético (ruído passa-alta curto). */
function adicionarChimbal(buf, inicio, amp = 0.5, duracaoMs = 35, rng = criarPrng(99)) {
    const n = Math.round((duracaoMs / 1000) * SR);
    let prev = 0;
    for (let i = 0; i < n && inicio + i < buf.length; i++) {
        const t = i / SR;
        const env = Math.exp(-t / 0.008);
        const x = rng();
        const hp = (x - prev) * 0.5;
        prev = x;
        buf[inicio + i] += amp * env * hp;
    }
}

/**
 * Monta fixture sintética de bateria com:
 * - bumbo forte em 4800 (100 ms)
 * - duplicata próxima do bumbo em 5520 (115 ms -> +15 ms, dentro da tolerância de 25 ms)
 * - caixa forte em 14400 (300 ms)
 * - batida fraca (ghost note) em 24000 (500 ms, ~ -28 dB)
 * - chimbal em 33600 (700 ms)
 */
function criarFixtureBateria() {
    const buf = new Float32Array(SR); // 1 segundo
    const rng = criarPrng(2026);
    const esperado = {
        bumbo: 4800,
        duplicata: 5520, // +15 ms
        caixa: 14400,
        fraca: 24000,
        chimbal: 33600,
    };
    adicionarBumbo(buf, esperado.bumbo, 0.88, 70);
    adicionarBumbo(buf, esperado.duplicata, 0.52, 45);
    adicionarCaixa(buf, esperado.caixa, 0.78, 70, rng);
    adicionarCaixa(buf, esperado.fraca, 0.04, 55, rng); // ~ -28 dBFS (< -24 dB)
    adicionarChimbal(buf, esperado.chimbal, 0.65, 35, rng);
    return { canais: [buf], esperado };
}

function criarPlanoSinteseFalso(partitura, { bankHash = 'bank-kit-1', latencyFrames = 128, tailFrames = 2400 } = {}) {
    const ultimoFim = partitura.notes.reduce((m, n) => Math.max(m, n.startFrame + n.durationFrames), 0);
    const lengthFrames = latencyFrames + Math.max(4800, ultimoFim) + tailFrames;
    return {
        scoreId: partitura.id,
        scoreRevision: partitura.revision,
        descriptorHash: bankHash,
        sampleRate: partitura.sampleRate,
        latencyFrames,
        tailFrames,
        lengthFrames,
        voices: partitura.notes.map((n) => ({
            noteId: n.id,
            startFrame: latencyFrames + n.startFrame,
            durationFrames: n.durationFrames,
            pitch: n.pitch,
            velocity: n.velocity,
        })),
    };
}

function criarProjetoBateriaComStems(partitura) {
    const base = criarProjeto({ id: 'prj-bat', markers: [criarMarcador({ id: 'm0', frame: 0 })] }, opcoes());
    const stem = (chave, papel) => ({
        chave,
        hash: `h-${chave}`,
        nome: `${chave}.wav`,
        mimeType: 'audio/wav',
        originalSampleRate: SR,
        channels: 2,
        originalFrames: 96000,
        papel,
    });
    const imp = planejarImportacaoStems(base, {
        referencia: 'bumbo',
        stems: [
            stem('bumbo', 'percussao'),
            stem('caixa', 'percussao'),
            stem('chimbal', 'percussao'),
            stem('baixo', 'baixo'),
        ],
    }, opcoes());
    assert.equal(imp.ok, true, JSON.stringify(imp.erro));
    const projeto = imp.documento;
    const dados = lerExtensaoInstrumentos(projeto).dados;
    dados.scores.push(partitura);
    projeto.extensions.instrumentos = criarEnvelopeInstrumentos(dados);
    assert.equal(validarProjeto(projeto).valido, true);
    const grupo = dados.groups[0];
    const fonteDe = (chave) => projeto.sources.find((f) => f.hash === `h-${chave}`);
    const pistaDe = (chave) => {
        const f = fonteDe(chave);
        const clipe = projeto.clips.find((c) => c.sourceId === f.id);
        return projeto.tracks.find((t) => t.id === clipe.trackId);
    };
    return { projeto, grupo, fonteDe, pistaDe };
}

test('IN16a: constantes de kit e mapa GM de bateria são congelados e completos', () => {
    assert.deepEqual(PECAS_KIT, ['bumbo', 'caixa', 'chimbal', 'prato-ataque', 'prato-conducao', 'tom', 'indefinida']);
    assert.equal(Object.isFrozen(PECAS_KIT), true);
    assert.deepEqual(MAPA_GM_BATERIA, {
        bumbo: 36,
        caixa: 38,
        chimbal: 42,
        'prato-ataque': 49,
        'prato-conducao': 51,
        tom: 45,
    });
    assert.equal(Object.isFrozen(MAPA_GM_BATERIA), true);
    assert.deepEqual(MODOS_KIT, ['substituicao', 'reforco']);
});

test('IN16a: detecta ataques, batidas fracas e duplicatas próximas sem descarte silencioso e sem confiar em altura', () => {
    const { canais, esperado } = criarFixtureBateria();
    const res = detectarAtaquesBateria({
        canais,
        sampleRate: SR,
        sensibilidade: 0.6,
        toleranciaDuplicacaoMs: 25,
        limiarFracoDb: -24,
    });

    assert.deepEqual(res.parametrosReceita, {
        sensibilidade: 0.6,
        toleranciaDuplicacaoMs: 25,
        limiarFracoDb: -24,
    });
    assert.equal(res.resumo.total, 5, `esperava 5 ataques (incluindo fraca e duplicata), veio ${res.eventos.length}: ${JSON.stringify(res.eventos.map((e) => ({ f: e.frame, p: e.pecaSugerida, fraca: e.fraca, dup: e.duplicataSuspeita })))}`);
    assert.equal(res.resumo.fracas, 1);
    assert.equal(res.resumo.duplicatasSuspeitas, 1);

    // Regra explícita: nunca interpreta altura como identidade confiável.
    for (const ev of res.eventos) {
        assert.equal(ev.identidadePorAlturaConfiavel, false);
        assert.equal(ev.requerRevisao, true);
        assert.equal(PECAS_KIT.includes(ev.pecaSugerida), true);
        assert.ok(ev.velocity >= 1 && ev.velocity <= 127);
    }

    // Localização precisa em quadros (microtempo preservado dentro de margem estreita).
    const [evBumbo, evDup, evCaixa, evFraca, evChimbal] = res.eventos;
    assert.ok(Math.abs(evBumbo.frame - esperado.bumbo) <= 48, `bumbo em ${evBumbo.frame} vs ${esperado.bumbo}`);
    assert.equal(evBumbo.pecaSugerida, 'bumbo');
    assert.equal(evBumbo.duplicataSuspeita, false);

    assert.ok(Math.abs(evDup.frame - esperado.duplicata) <= 96, `duplicata em ${evDup.frame} vs ${esperado.duplicata}`);
    assert.equal(evDup.duplicataSuspeita, true);
    assert.equal(evDup.duplicataDeId, evBumbo.id);

    assert.ok(Math.abs(evCaixa.frame - esperado.caixa) <= 96);
    assert.equal(evCaixa.fraca, false);

    assert.ok(Math.abs(evFraca.frame - esperado.fraca) <= 96);
    assert.equal(evFraca.fraca, true, 'batida fraca deve permanecer listada e sinalizada');
    assert.ok(evFraca.velocity < evCaixa.velocity, 'dinâmica preservada: fraca tem velocity menor que caixa forte');

    assert.ok(Math.abs(evChimbal.frame - esperado.chimbal) <= 96);
    assert.equal(evChimbal.pecaSugerida, 'chimbal');
});

test('IN16a: revisão explícita de peças, duplicatas e microtempo não muta entrada e converte para Partitura GM (canal 9)', () => {
    const { canais } = criarFixtureBateria();
    const det = detectarAtaquesBateria({ canais, sampleRate: SR, sensibilidade: 0.6, toleranciaDuplicacaoMs: 25, limiarFracoDb: -24 });
    const snapshotOriginal = structuredClone(det.eventos);

    const [evBumbo, evDup, evCaixa, evFraca, evChimbal] = det.eventos;
    const rev = revisarAtaquesBateria(det.eventos, [
        { tipo: 'remover-duplicata', eventoId: evDup.id },
        { tipo: 'remapar-peca', eventoId: evCaixa.id, peca: 'caixa' },
        { tipo: 'confirmar-fraca', eventoId: evFraca.id },
        { tipo: 'remapar-peca', eventoId: evFraca.id, peca: 'caixa' },
        { tipo: 'ajustar-ataque', eventoId: evChimbal.id, frame: evChimbal.frame + 17, velocity: 92 },
    ]);

    // Entrada imutável.
    assert.deepEqual(det.eventos, snapshotOriginal);
    assert.equal(rev.eventos.length, 4);
    assert.equal(rev.descartadosExplicito.length, 1);
    assert.equal(rev.descartadosExplicito[0].id, evDup.id);
    assert.equal(rev.alteracoes.length, 5);

    const fracaRev = rev.eventos.find((e) => e.id === evFraca.id);
    assert.equal(fracaRev.fracaConfirmada, true);
    assert.equal(fracaRev.revisado, true);
    assert.equal(fracaRev.peca, 'caixa');

    const chimbalRev = rev.eventos.find((e) => e.id === evChimbal.id);
    assert.equal(chimbalRev.frame, evChimbal.frame + 17);
    assert.equal(chimbalRev.velocity, 92);

    const partitura = converterAtaquesParaPartitura({
        id: 'par-bateria',
        sampleRate: SR,
        eventos: rev.eventos,
        parametrosReceita: det.parametrosReceita,
    });

    assert.equal(partitura.id, 'par-bateria');
    assert.equal(partitura.sampleRate, SR);
    assert.equal(partitura.notes.length, 4);
    assert.ok(partitura.notes.every((n) => n.channel === 9), 'todas as notas de bateria devem estar no canal 9 GM');
    assert.equal(partitura.notes[0].pitch, MAPA_GM_BATERIA.bumbo);
    assert.equal(partitura.notes[0].startFrame, evBumbo.frame);
    assert.equal(partitura.notes[1].pitch, MAPA_GM_BATERIA.caixa);
    assert.equal(partitura.notes[2].pitch, MAPA_GM_BATERIA.caixa);
    assert.ok(partitura.notes[2].velocity < partitura.notes[1].velocity, 'dinâmica da batida fraca preservada na partitura');
    assert.equal(partitura.notes[3].pitch, MAPA_GM_BATERIA.chimbal);
    assert.equal(partitura.notes[3].startFrame, evChimbal.frame + 17);
    assert.equal(partitura.notes[3].velocity, 92);

    // Partitura gerada é 100% válida perante documento.mjs.
    const problemas = validarDadosInstrumentos({ groups: [], takes: [], scores: [partitura], recipes: [] }, { sampleRate: SR });
    assert.deepEqual(problemas, []);
});

test('IN16b: bloqueia substituicao sem acompanhamento limpo (SEM_ACOMPANHAMENTO_LIMPO) e oferece reforco identificado', () => {
    const { canais } = criarFixtureBateria();
    const det = detectarAtaquesBateria({ canais, sampleRate: SR });
    const partitura = converterAtaquesParaPartitura({
        id: 'par-kit',
        sampleRate: SR,
        eventos: det.eventos,
        parametrosReceita: det.parametrosReceita,
    });
    const cen = criarProjetoBateriaComStems(partitura);
    const plano = criarPlanoSinteseFalso(partitura);
    const fonteBumbo = cen.fonteDe('bumbo');

    const bloqueado = planejarTrocaKitBateria(cen.projeto, {
        alvo: { grupoId: cen.grupo.id, sourceId: fonteBumbo.id },
        scoreId: partitura.id,
        plano,
        saida: { hash: 'h-bumbo-novo', channels: 2, frames: plano.lengthFrames },
        pecaAlvo: 'bumbo',
        modoKit: 'substituicao',
        temAcompanhamentoSemPecaAntiga: false,
        parametrosBateria: { sensibilidade: 0.6, toleranciaDuplicacaoMs: 25 },
        instrumentoNome: 'Kit Rock',
    }, opcoes('k'));

    assert.equal(bloqueado.ok, false);
    assert.equal(bloqueado.erro.codigo, CODIGOS_BATERIA.SEM_ACOMPANHAMENTO_LIMPO);
    assert.equal(bloqueado.erro.modoSugerido, 'reforco');

    // Com modo 'reforco', aceita sem silenciar a pista original e identifica o modo na receita e evidência.
    const reforco = planejarTrocaKitBateria(cen.projeto, {
        alvo: { grupoId: cen.grupo.id, sourceId: fonteBumbo.id },
        scoreId: partitura.id,
        plano,
        saida: { hash: 'h-bumbo-reforco', channels: 2, frames: plano.lengthFrames },
        pecaAlvo: 'bumbo',
        modoKit: 'reforco',
        temAcompanhamentoSemPecaAntiga: false,
        parametrosBateria: { sensibilidade: 0.6, toleranciaDuplicacaoMs: 25 },
        instrumentoNome: 'Kit Rock',
    }, opcoes('r'));

    assert.equal(reforco.ok, true, JSON.stringify(reforco.erro));
    assert.deepEqual(reforco.silenciadas, []);
    assert.equal(reforco.evidenciaModo.modoKit, 'reforco');
    assert.equal(reforco.evidenciaModo.removePecaOriginal, false);

    const pistaBumboOriginal = reforco.documento.tracks.find((t) => t.id === cen.pistaDe('bumbo').id);
    assert.equal(pistaBumboOriginal.muted, false, 'reforco nunca silencia a pista original');

    const dadosDepois = lerExtensaoInstrumentos(reforco.documento).dados;
    const receita = dadosDepois.recipes.find((r) => r.id === reforco.receitaId);
    assert.equal(receita.parameters.modoKit, 'reforco');
    assert.equal(receita.parameters.pecaAlvo, 'bumbo');
    assert.equal(receita.parameters.sensibilidade, 0.6);
    assert.equal(receita.parameters.toleranciaDuplicacaoMs, 25);
});

test('IN16b: troca/reforço por peça em projeto Studio com desfazer restaurando apenas a peça alterada', () => {
    const { canais } = criarFixtureBateria();
    const det = detectarAtaquesBateria({ canais, sampleRate: SR, sensibilidade: 0.55, toleranciaDuplicacaoMs: 20 });
    const partitura = converterAtaquesParaPartitura({
        id: 'par-kit-multi',
        sampleRate: SR,
        eventos: det.eventos,
        parametrosReceita: det.parametrosReceita,
    });
    const cen = criarProjetoBateriaComStems(partitura);
    const planoBumbo = criarPlanoSinteseFalso(partitura, { bankHash: 'bank-bumbo' });
    const planoCaixa = criarPlanoSinteseFalso(partitura, { bankHash: 'bank-caixa' });

    // 1) Substituição do bumbo com acompanhamento limpo: silencia apenas a pista do bumbo.
    const rBumbo = planejarTrocaKitBateria(cen.projeto, {
        alvo: { grupoId: cen.grupo.id, sourceId: cen.fonteDe('bumbo').id },
        scoreId: partitura.id,
        plano: planoBumbo,
        saida: { hash: 'h-bumbo-sub', channels: 2, frames: planoBumbo.lengthFrames },
        pecaAlvo: 'bumbo',
        modoKit: 'substituicao',
        temAcompanhamentoSemPecaAntiga: true,
        parametrosBateria: { sensibilidade: 0.55, toleranciaDuplicacaoMs: 20 },
        instrumentoNome: 'Bumbo Acústico',
    }, opcoes('sb'));

    assert.equal(rBumbo.ok, true, JSON.stringify(rBumbo.erro));
    assert.equal(validarProjeto(rBumbo.documento).valido, true);
    assert.deepEqual(rBumbo.silenciadas, [cen.pistaDe('bumbo').id]);
    assert.equal(rBumbo.documento.tracks.find((t) => t.id === cen.pistaDe('bumbo').id).muted, true);
    assert.equal(rBumbo.documento.tracks.find((t) => t.id === cen.pistaDe('caixa').id).muted, false);
    assert.equal(rBumbo.documento.tracks.find((t) => t.id === cen.pistaDe('chimbal').id).muted, false);

    // 2) Reforço da caixa sobre o documento já com bumbo trocado.
    const rCaixa = planejarTrocaKitBateria(rBumbo.documento, {
        alvo: { grupoId: cen.grupo.id, sourceId: cen.fonteDe('caixa').id },
        scoreId: partitura.id,
        plano: planoCaixa,
        saida: { hash: 'h-caixa-ref', channels: 2, frames: planoCaixa.lengthFrames },
        pecaAlvo: 'caixa',
        modoKit: 'reforco',
        temAcompanhamentoSemPecaAntiga: false,
        parametrosBateria: { sensibilidade: 0.55, toleranciaDuplicacaoMs: 20 },
        instrumentoNome: 'Caixa Estalo',
    }, opcoes('rc'));

    assert.equal(rCaixa.ok, true, JSON.stringify(rCaixa.erro));
    assert.equal(validarProjeto(rCaixa.documento).valido, true);
    assert.deepEqual(rCaixa.silenciadas, []);
    assert.equal(lerExtensaoInstrumentos(rCaixa.documento).dados.recipes.length, 2);

    // 3) Desfazer APENAS o lote da caixa conserva intacta a troca do bumbo e todos os demais ataques/peças.
    const desfeitoCaixa = aplicarComando(rCaixa.documento, rCaixa.inversa);
    assert.equal(desfeitoCaixa.ok, true, JSON.stringify(desfeitoCaixa.erro));
    assert.equal(validarProjeto(desfeitoCaixa.documento).valido, true);
    assert.equal(desfeitoCaixa.documento.tracks.some((t) => t.id === rCaixa.pistaId), false, 'pista da caixa removida ao desfazer');
    assert.equal(desfeitoCaixa.documento.tracks.some((t) => t.id === rBumbo.pistaId), true, 'pista do bumbo permanece intacta');
    assert.equal(desfeitoCaixa.documento.tracks.find((t) => t.id === cen.pistaDe('bumbo').id).muted, true, 'mudo do bumbo permanece');
    assert.equal(desfeitoCaixa.documento.tracks.find((t) => t.id === cen.pistaDe('caixa').id).muted, false);
    assert.equal(lerExtensaoInstrumentos(desfeitoCaixa.documento).dados.recipes.length, 1);
    assert.equal(lerExtensaoInstrumentos(desfeitoCaixa.documento).dados.recipes[0].id, rBumbo.receitaId);
    assert.deepEqual(
        lerExtensaoInstrumentos(desfeitoCaixa.documento).dados.scores[0].notes,
        partitura.notes,
        'demais ataques na partitura permanecem intactos',
    );

    // 4) Desfazer também o bumbo restaura o projeto original por completo.
    const desfeitoTudo = aplicarComando(desfeitoCaixa.documento, rBumbo.inversa);
    assert.equal(desfeitoTudo.ok, true, JSON.stringify(desfeitoTudo.erro));
    assert.equal(desfeitoTudo.documento.tracks.find((t) => t.id === cen.pistaDe('bumbo').id).muted, false);
    assert.equal(desfeitoTudo.documento.tracks.length, cen.projeto.tracks.length);
    assert.equal(lerExtensaoInstrumentos(desfeitoTudo.documento).dados.recipes.length, 0);
});

test('IN16b: compararKitEmContexto distingue evidencia de substituicao vs reforco sem mutar buffers originais', () => {
    const original = [new Float32Array([0.5, 0.2, -0.3, 0.1])];
    const acompanhamentoSemPeca = [new Float32Array([0.1, 0.1, -0.1, 0.0])];
    const novoBumbo = [new Float32Array([0.4, 0.0, 0.0, 0.0])];
    const novaCaixa = [new Float32Array([0.0, 0.3, 0.0, 0.0])];

    const origSnapshot = Array.from(original[0]);
    const acompSnapshot = Array.from(acompanhamentoSemPeca[0]);

    // Recusa substituição sem acompanhamento limpo.
    const recusado = compararKitEmContexto({
        original,
        novoPorPeca: { bumbo: novoBumbo },
        modoKit: 'substituicao',
        acompanhamentoSemPeca: null,
    });
    assert.equal(recusado.ok, false);
    assert.equal(recusado.erro.codigo, CODIGOS_BATERIA.SEM_ACOMPANHAMENTO_LIMPO);
    assert.equal(recusado.erro.modoSugerido, 'reforco');

    // Substituição com acompanhamento limpo: soma = acompanhamentoSemPeca + novo.
    const sub = compararKitEmContexto({
        original,
        novoPorPeca: { bumbo: novoBumbo, caixa: novaCaixa },
        modoKit: 'substituicao',
        acompanhamentoSemPeca,
    });
    assert.equal(sub.ok, true);
    assert.deepEqual(sub.evidenciaModo, {
        modoKit: 'substituicao',
        removePecaOriginal: true,
        usaAcompanhamentoLimpo: true,
    });
    assert.notEqual(sub.original[0], original[0], 'retorna cópia do original');
    assert.ok(Math.abs(sub.novo[0][0] - 0.4) < 1e-6);
    assert.ok(Math.abs(sub.novo[0][1] - 0.3) < 1e-6);
    assert.ok(Math.abs(sub.soma[0][0] - 0.5) < 1e-6); // 0.1 + 0.4
    assert.ok(Math.abs(sub.soma[0][1] - 0.4) < 1e-6); // 0.1 + 0.3

    // Reforço: soma = original + novo, removePecaOriginal: false.
    const ref = compararKitEmContexto({
        original,
        novoPorPeca: { bumbo: novoBumbo },
        modoKit: 'reforco',
    });
    assert.equal(ref.ok, true);
    assert.deepEqual(ref.evidenciaModo, {
        modoKit: 'reforco',
        removePecaOriginal: false,
        usaAcompanhamentoLimpo: false,
    });
    assert.ok(Math.abs(ref.soma[0][0] - 0.9) < 1e-6); // 0.5 + 0.4
    assert.ok(Math.abs(ref.soma[0][1] - 0.2) < 1e-6); // 0.2 + 0.0

    // Buffers de entrada não foram mutados.
    assert.deepEqual(Array.from(original[0]), origSnapshot);
    assert.deepEqual(Array.from(acompanhamentoSemPeca[0]), acompSnapshot);
});
