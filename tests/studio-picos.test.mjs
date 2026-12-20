// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    BLOCO_BASE_QUADROS,
    FATOR_NIVEL,
    agregarNivel,
    bytesDaPiramide,
    construirPiramide,
    contarBlocosPorNivel,
    criarChavePicos,
    escolherNivel,
    estimarBytesPiramide,
    estimarOrcamentoPicos,
    resumirColunas,
} from '../studio/picos.mjs';
import {
    ESTADO_PICOS,
    criarExecutorNoLugar,
    criarExecutorWorker,
    criarServicoPicos,
} from '../studio/picos.js';
import { criarRegistroMidias } from '../studio/midias.js';
import { criarDecodificadorStudio } from '../studio/decodificacao.js';
import { criarChaveDerivadoPcm } from '../studio/recursos.mjs';

function gerarWavPcm16(canais, sampleRate) {
    const numCanais = canais.length;
    const quadros = canais[0].length;
    const blockAlign = numCanais * 2;
    const dataBytes = quadros * blockAlign;
    const buffer = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);

    const escreverAscii = (offset, texto) => {
        for (let i = 0; i < texto.length; i += 1) bytes[offset + i] = texto.charCodeAt(i);
    };

    escreverAscii(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    escreverAscii(8, 'WAVE');
    escreverAscii(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM inteiro
    view.setUint16(22, numCanais, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    escreverAscii(36, 'data');
    view.setUint32(40, dataBytes, true);

    let offset = 44;
    for (let i = 0; i < quadros; i += 1) {
        for (let c = 0; c < numCanais; c += 1) {
            const clamped = Math.max(-1, Math.min(1, canais[c][i]));
            const inteiro = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
            view.setInt16(offset, inteiro, true);
            offset += 2;
        }
    }

    return bytes;
}

const esperar = async (condicao, tentativas = 400) => {
    for (let i = 0; i < tentativas; i += 1) {
        if (condicao()) return;
        await new Promise((r) => setTimeout(r, 2));
    }
    throw new Error('condição não atendida a tempo');
};

/** Pedido com metadados coerentes com um WAV mono de `quadros` quadros a 48 kHz. */
const pedidoDe = (hash, quadros, canais = 1) => ({
    hash, sampleRate: 48000, originalFrames: quadros, originalSampleRate: 48000, channels: canais, projectFrames: quadros,
});

async function registrarWav(registro, nome, canais) {
    const { entrada } = await registro.registrarMidia({ nome, mimeType: 'audio/wav', bytes: gerarWavPcm16(canais, 48000) });
    return entrada.hash;
}

test('impulso: o bloco certo guarda o pico e os níveis superiores o preservam', () => {
    const canal = new Float32Array(100_000);
    canal[70_000] = 1;
    const p = construirPiramide([canal]);
    const base = p.niveis[0];
    assert.equal(base.blocoQuadros, BLOCO_BASE_QUADROS);
    assert.equal(base.blocos, Math.ceil(100_000 / 256));
    const alvo = Math.floor(70_000 / 256);
    for (let b = 0; b < base.blocos; b += 1) {
        assert.equal(base.max[0][b], b === alvo ? 1 : 0);
        assert.equal(base.min[0][b], 0);
    }
    for (const nivel of p.niveis) {
        assert.equal(Math.max(...nivel.max[0]), 1);
    }
    assert.equal(p.niveis.at(-1)?.blocos, 1);
    assert.equal(p.niveis[1].blocoQuadros, 256 * FATOR_NIVEL);
});

test('silêncio resulta em zeros em todos os níveis e canais', () => {
    const p = construirPiramide([new Float32Array(5000), new Float32Array(5000)]);
    assert.equal(p.canais, 2);
    for (const nivel of p.niveis) {
        for (let c = 0; c < 2; c += 1) {
            assert.ok(nivel.min[c].every((v) => v === 0));
            assert.ok(nivel.max[c].every((v) => v === 0));
        }
    }
});

test('último bloco parcial é analisado sem ler além do fim e agregado corretamente', () => {
    const canal = new Float32Array(1000).fill(0.25);
    canal[999] = -0.5;
    const p = construirPiramide([canal]);
    assert.deepEqual(p.niveis.map((n) => n.blocos), [4, 1]);
    assert.equal(p.niveis[0].min[0][3], -0.5);
    assert.equal(p.niveis[0].max[0][3], 0.25);
    assert.equal(p.niveis[1].min[0][0], -0.5);
    assert.equal(p.niveis[1].max[0][0], 0.25);
    // Um quadro além de múltiplo de 256: bloco final com 1 quadro.
    const um = construirPiramide([Float32Array.from({ length: 257 }, (_, i) => (i === 256 ? -1 : 0))]);
    assert.equal(um.niveis[0].min[0][1], -1);
    assert.equal(um.niveis[0].max[0][1], -1);
    // Agregação isolada de grupo parcial (5 blocos -> 2).
    const nivel = agregarNivel({ blocoQuadros: 256, blocos: 5, min: [Float32Array.of(0, 0, 0, 0, -2)], max: [Float32Array.of(1, 0, 0, 0, 0)] });
    assert.equal(nivel.blocos, 2);
    assert.equal(nivel.min[0][1], -2);
});

test('amostras não finitas são ignoradas e fonte vazia não gera níveis', () => {
    const canal = Float32Array.of(NaN, Infinity, 0.5, -0.5);
    const p = construirPiramide([canal]);
    assert.equal(p.niveis[0].max[0][0], Infinity);
    assert.equal(p.niveis[0].min[0][0], -0.5);
    assert.deepEqual(construirPiramide([]).niveis, []);
    assert.deepEqual(construirPiramide([new Float32Array(0)]).niveis, []);
});

test('estimativa de bytes e contagem de blocos batem com a pirâmide real', () => {
    for (const quadros of [1, 255, 256, 257, 1000, 100_000, 1_048_577]) {
        const p = construirPiramide([new Float32Array(quadros), new Float32Array(quadros)]);
        assert.deepEqual(p.niveis.map((n) => n.blocos), contarBlocosPorNivel(quadros));
        assert.equal(bytesDaPiramide(p), estimarBytesPiramide(quadros, 2));
    }
    const chave = criarChavePicos({ hash: 'abc', sampleRate: 48000 });
    assert.match(chave, /^abc@48000@/);
    assert.notEqual(chave, criarChaveDerivadoPcm({ hash: 'abc', sampleRate: 48000 }));
    assert.notEqual(chave, criarChavePicos({ hash: 'abc', sampleRate: 44100 }));
});

test('resumirColunas cobre zooms diferentes a partir da mesma pirâmide e marca colunas sem dados', () => {
    const canal = new Float32Array(48000 * 10);
    canal[48000 * 5] = 0.8;
    const p = construirPiramide([canal]);
    assert.equal(escolherNivel(p, 1), 0);
    assert.equal(escolherNivel(p, 256), 0);
    assert.equal(escolherNivel(p, 1024), 1);
    assert.equal(escolherNivel(p, 1e9), p.niveis.length - 1);
    for (const qpp of [1, 64, 480, 4800, 48000]) {
        const colunas = Math.ceil(canal.length / qpp);
        const r = resumirColunas(p, 0, qpp, colunas);
        let maior = -Infinity;
        for (const v of r.max) if (v > maior) maior = v;
        assert.ok(Math.abs(maior - 0.8) < 1e-6, `qpp=${qpp}`);
    }
    // Antes do início e depois do fim: NaN.
    const r = resumirColunas(p, -1000, 100, 30);
    assert.ok(Number.isNaN(r.max[0]) && !Number.isNaN(r.max[29]));
    const fim = resumirColunas(p, canal.length - 100, 100, 5);
    assert.ok(!Number.isNaN(fim.max[0]) && Number.isNaN(fim.max[2]));
});

test('orçamento de picos recusa antes de alocar quando a cópia para worker não cabe', () => {
    const quadros = 48000 * 600 * 2;
    const comCopia = estimarOrcamentoPicos({ quadros, canais: 1, bytesCopia: quadros * 4, limiteBytesTrabalho: 128 * 1024 * 1024 });
    assert.equal(comCopia.admitido, false);
    const semCopia = estimarOrcamentoPicos({ quadros, canais: 1, limiteBytesTrabalho: 128 * 1024 * 1024 });
    assert.equal(semCopia.admitido, true);
    assert.equal(estimarOrcamentoPicos({ quadros: 0, canais: 1 }).admitido, false);
});

test('serviço analisa fonte visível com PCM real, libera o pin e muda o zoom sem reanalisar', async () => {
    const registro = criarRegistroMidias();
    const sinal = Float32Array.from({ length: 20_000 }, (_, i) => (i === 12_345 ? 0.9 : 0));
    const hash = await registrarWav(registro, 'a.wav', [sinal]);
    let execucoes = 0;
    const base = criarExecutorNoLugar();
    const servico = criarServicoPicos({
        registroMidias: registro,
        decodificador: criarDecodificadorStudio({ registroMidias: registro }),
        executor: { ...base, executar: (e) => { execucoes += 1; return base.executar(e); } },
    });
    const pedido = pedidoDe(hash, 20_000);
    assert.equal(servico.obterEstado(pedido).estado, ESTADO_PICOS.AUSENTE);
    servico.definirVisiveis([pedido]);
    await esperar(() => servico.obterEstado(pedido).estado === ESTADO_PICOS.PRONTO);
    const { piramide } = servico.obterEstado(pedido);
    assert.ok(piramide);
    assert.ok(Math.max(...resumirColunas(piramide, 0, 100, 200).max) > 0.89);
    assert.equal(registro.obterResumoCachePcm().bytesPinados, 0);

    // Pan/zoom: repetir o pedido e redesenhar em outros níveis não inicia trabalho.
    for (let i = 0; i < 20; i += 1) servico.definirVisiveis([pedido]);
    for (const qpp of [0.5, 3, 300, 5000]) resumirColunas(piramide, 0, qpp, 64);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(execucoes, 1);
    assert.equal(servico.obterEstatisticas().analisesConcluidas, 1);
    servico.destruir();
});

test('resultado atrasado de fonte que saiu da tela é descartado e não entra no cache', async () => {
    const registro = criarRegistroMidias();
    const hash = await registrarWav(registro, 'b.wav', [new Float32Array(2000).fill(0.1)]);
    /** @type {(() => void) | null} */
    let liberar = null;
    let sinalVisto = /** @type {AbortSignal | null} */ (null);
    const servico = criarServicoPicos({
        registroMidias: registro,
        decodificador: criarDecodificadorStudio({ registroMidias: registro }),
        executor: {
            nome: 'manual',
            copiaPcm: false,
            executar: ({ canais, signal }) => new Promise((resolver) => {
                sinalVisto = signal;
                // Ignora o aborto de propósito: o serviço precisa descartar mesmo assim.
                liberar = () => resolver({ piramide: construirPiramide(canais), bytesCopiados: 0, bytesTransferidos: 0, maiorPassoMs: 0 });
            }),
        },
    });
    const pedido = pedidoDe(hash, 2000);
    servico.definirVisiveis([pedido]);
    await esperar(() => liberar !== null);
    servico.definirVisiveis([]);
    assert.equal(sinalVisto?.aborted, true);
    liberar?.();
    await esperar(() => servico.obterEstatisticas().rodando === false);
    assert.equal(servico.obterEstado(pedido).estado, ESTADO_PICOS.AUSENTE);
    assert.equal(servico.obterEstado(pedido).piramide, null);
    assert.equal(servico.obterEstatisticas().analisesDescartadas, 1);
    assert.equal(servico.obterEstatisticas().emCache, 0);
    assert.equal(registro.obterResumoCachePcm().bytesPinados, 0);
    servico.destruir();
});

test('uma análise por vez, só do que está visível, com prioridade pela ordem do pedido', async () => {
    const registro = criarRegistroMidias();
    const hashes = [];
    for (let i = 0; i < 4; i += 1) hashes.push(await registrarWav(registro, `f${i}.wav`, [new Float32Array(1000).fill(0.1 * (i + 1))]));
    const ordem = [];
    let simultaneas = 0;
    let maxSimultaneas = 0;
    /** @type {Array<() => void>} */
    const liberacoes = [];
    const servico = criarServicoPicos({
        registroMidias: registro,
        decodificador: criarDecodificadorStudio({ registroMidias: registro }),
        executor: {
            nome: 'manual',
            copiaPcm: false,
            executar: ({ canais, signal }) => new Promise((resolver, rejeitar) => {
                simultaneas += 1;
                maxSimultaneas = Math.max(maxSimultaneas, simultaneas);
                ordem.push(canais[0][0].toFixed(1));
                signal.addEventListener('abort', () => { simultaneas -= 1; rejeitar(Object.assign(new Error('x'), { name: 'AbortError' })); });
                liberacoes.push(() => { simultaneas -= 1; resolver({ piramide: construirPiramide(canais), bytesCopiados: 0, bytesTransferidos: 0, maiorPassoMs: 0 }); });
            }),
        },
    });
    const [p0, p1, p2, p3] = hashes.map((h) => pedidoDe(h, 1000));
    servico.definirVisiveis([p0, p1, p2]);
    await esperar(() => liberacoes.length === 1);
    // O usuário rola: p0 sai da tela, p3 e p2 entram com p3 em primeiro; p1 saiu também.
    servico.definirVisiveis([p3, p2]);
    await esperar(() => liberacoes.length === 2);
    assert.deepEqual(ordem, ['0.1', '0.4']);
    assert.equal(servico.obterEstado(p1).estado, ESTADO_PICOS.AUSENTE);
    assert.equal(servico.obterEstado(p2).estado, ESTADO_PICOS.NA_FILA);
    liberacoes[1]();
    await esperar(() => liberacoes.length === 3);
    liberacoes[2]();
    await esperar(() => servico.obterEstado(p2).estado === ESTADO_PICOS.PRONTO);
    assert.deepEqual(ordem, ['0.1', '0.4', '0.3']);
    assert.equal(maxSimultaneas, 1);
    servico.destruir();
});

test('fonte de 10 min estéreo é recusada pelas guardas antes de ler blob, decodificar ou alocar', async () => {
    const registro = criarRegistroMidias();
    const hash = await registrarWav(registro, 'curta-mas-declarada-longa.wav', [new Float32Array(1000)]);
    let decodes = 0;
    let execucoes = 0;
    const servico = criarServicoPicos({
        registroMidias: registro,
        decodificador: criarDecodificadorStudio({
            registroMidias: registro,
            decodificarAudio: async () => { decodes += 1; throw new Error('não deveria decodificar'); },
        }),
        executor: { nome: 'x', copiaPcm: false, executar: async () => { execucoes += 1; throw new Error('não deveria executar'); } },
    });
    const quadros = 48000 * 600;
    const pedido = pedidoDe(hash, quadros, 2);
    servico.definirVisiveis([pedido]);
    await esperar(() => servico.obterEstado(pedido).estado === ESTADO_PICOS.BLOQUEADO);
    assert.match(servico.obterEstado(pedido).motivo ?? '', /excede|exced/i);
    assert.equal(decodes, 0);
    assert.equal(execucoes, 0);
    assert.equal(registro.obterResumoCachePcm().bytesUsados, 0);
    // Bloqueio é estável: reapresentar o pedido não repete nada.
    servico.definirVisiveis([pedido]);
    assert.equal(servico.obterEstatisticas().recusasPorOrcamento, 1);
    servico.destruir();
});

test('mídia ausente do registro vira indisponível sem fila nem decode', async () => {
    const registro = criarRegistroMidias();
    const servico = criarServicoPicos({
        registroMidias: registro,
        decodificador: criarDecodificadorStudio({ registroMidias: registro }),
    });
    const pedido = pedidoDe('hash-inexistente', 1000);
    servico.definirVisiveis([pedido]);
    assert.equal(servico.obterEstado(pedido).estado, ESTADO_PICOS.INDISPONIVEL);
    assert.equal(servico.obterEstatisticas().pendentes, 0);
    servico.destruir();
});

test('executor com worker copia o PCM, transfere só a cópia e contabiliza os bytes', async () => {
    const original = Float32Array.from({ length: 3000 }, (_, i) => (i === 2000 ? 1 : 0));
    let recebido = /** @type {any} */ (null);
    const trabalhadorFalso = {
        onmessage: null,
        onerror: null,
        terminate() {},
        postMessage(dados) {
            recebido = dados;
            const piramide = construirPiramide(dados.canais);
            queueMicrotask(() => this.onmessage?.({ data: { id: dados.id, piramide } }));
        },
    };
    const executor = criarExecutorWorker({ criarWorker: () => /** @type {any} */ (trabalhadorFalso) });
    const r = await executor.executar({ canais: [original], quadros: 3000, signal: new AbortController().signal });
    assert.notEqual(recebido.canais[0].buffer, original.buffer);
    assert.equal(original.byteLength, 12000);
    assert.equal(r.bytesCopiados, 12000);
    assert.ok(r.bytesTransferidos > r.bytesCopiados);
    assert.equal(Math.max(...r.piramide.niveis[0].max[0]), 1);

    const abort = new AbortController();
    abort.abort();
    await assert.rejects(() => executor.executar({ canais: [original], quadros: 3000, signal: abort.signal }), { name: 'AbortError' });
});
