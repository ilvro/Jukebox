// @ts-check
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
    CANDIDATOS_SEPARACAO,
    avaliarSeparacaoAlvo,
    decidirCapacidadesPorAlvo,
    decodificarWav,
    medirRecursos,
    raizDoRepositorio,
    validarDiretorioSaida,
} from '../scripts/avaliar-separadores.mjs';

/**
 * Monta um buffer WAV PCM16 ou IEEE Float32 em memória para testes unitários.
 * @param {{ sampleRate: number, canais: Float32Array[], formato: 'pcm16' | 'float32' }} opcoes
 * @returns {Uint8Array}
 */
function criarWavTeste({ sampleRate, canais, formato }) {
    const numChannels = canais.length;
    const quadros = canais[0].length;
    const audioFormat = formato === 'pcm16' ? 1 : 3;
    const bitsPerSample = formato === 'pcm16' ? 16 : 32;
    const bytesPorAmostra = bitsPerSample / 8;
    const dataSize = quadros * numChannels * bytesPorAmostra;
    const buf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buf);
    const bytes = new Uint8Array(buf);

    const escreverAscii = (/** @type {number} */ off, /** @type {string} */ txt) => {
        for (let i = 0; i < txt.length; i += 1) bytes[off + i] = txt.charCodeAt(i);
    };

    escreverAscii(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    escreverAscii(8, 'WAVE');
    escreverAscii(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, audioFormat, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * bytesPorAmostra, true);
    view.setUint16(32, numChannels * bytesPorAmostra, true);
    view.setUint16(34, bitsPerSample, true);
    escreverAscii(36, 'data');
    view.setUint32(40, dataSize, true);

    let pos = 44;
    for (let i = 0; i < quadros; i += 1) {
        for (let c = 0; c < numChannels; c += 1) {
            const v = canais[c][i];
            if (formato === 'pcm16') {
                const s = Math.max(-1, Math.min(1, v));
                view.setInt16(pos, Math.round(s * 32767), true);
                pos += 2;
            } else {
                view.setFloat32(pos, v, true);
                pos += 4;
            }
        }
    }
    return bytes;
}

describe('IN04a — Catálogo fixado de separadores', () => {
    it('inclui baseline 4 fontes, candidato especializado mantido e controle determinístico com licenças separadas', () => {
        const ids = CANDIDATOS_SEPARACAO.map((c) => c.id);
        assert.ok(ids.includes('htdemucs-4stems'));
        assert.ok(ids.includes('audio-separator-bs-roformer'));
        assert.ok(ids.includes('controle-identidade'));

        const demucs = CANDIDATOS_SEPARACAO.find((c) => c.id === 'htdemucs-4stems');
        assert.equal(demucs?.estadoRepo, 'arquivado');

        const roformer = CANDIDATOS_SEPARACAO.find((c) => c.id === 'audio-separator-bs-roformer');
        assert.equal(roformer?.estadoRepo, 'mantido');

        for (const c of CANDIDATOS_SEPARACAO) {
            assert.ok(c.versao.length > 0);
            assert.ok(c.hashPesos.length > 0);
            assert.ok(c.licencaCodigo.length > 0);
            assert.ok(c.licencaPesos.length > 0);
            assert.ok(c.redistribuicao.length > 0);
        }
    });
});

describe('IN04a — Leitor WAV PCM16 e Float32', () => {
    it('decodifica WAV PCM16 estéreo corretamente', () => {
        const l = new Float32Array([0, 0.5, -0.5, 0.25]);
        const r = new Float32Array([0.25, -0.25, 0.5, 0]);
        const wav = criarWavTeste({ sampleRate: 48000, canais: [l, r], formato: 'pcm16' });
        const dec = decodificarWav(wav);

        assert.equal(dec.sampleRate, 48000);
        assert.equal(dec.numChannels, 2);
        assert.equal(dec.bitsPerSample, 16);
        assert.equal(dec.quadros, 4);
        for (let i = 0; i < 4; i += 1) {
            assert.ok(Math.abs(dec.canais[0][i] - l[i]) < 1e-4);
            assert.ok(Math.abs(dec.canais[1][i] - r[i]) < 1e-4);
        }
    });

    it('decodifica WAV Float32 mono corretamente', () => {
        const m = new Float32Array([0.125, -0.75, 0.333333, -0.05]);
        const wav = criarWavTeste({ sampleRate: 44100, canais: [m], formato: 'float32' });
        const dec = decodificarWav(wav);

        assert.equal(dec.sampleRate, 44100);
        assert.equal(dec.numChannels, 1);
        assert.equal(dec.bitsPerSample, 32);
        assert.equal(dec.quadros, 4);
        for (let i = 0; i < 4; i += 1) {
            assert.ok(Math.abs(dec.canais[0][i] - m[i]) < 1e-6);
        }
    });

    it('rejeita WAV inválido ou truncado', () => {
        assert.throws(() => decodificarWav(new Uint8Array(10)), /menor que 44 bytes/);
        assert.throws(() => decodificarWav(new Uint8Array(64)), /RIFF\/WAVE/);
    });
});

describe('IN04a — Avaliação de separação e proibição de normalização oculta', () => {
    it('recusa normalização independente oculta dos stems', () => {
        const s = [new Float32Array([0.1, -0.1, 0.1, -0.1])];
        assert.throws(
            () => avaliarSeparacaoAlvo({
                mistura: s,
                referenciaAlvo: s,
                referenciaFundo: [new Float32Array(4)],
                estimativaAlvo: s,
                estimativaFundo: [new Float32Array(4)],
                taxa: 48000,
                normalizarOculto: true,
            }),
            /Normalização independente oculta/,
        );
    });

    it('calcula métricas sem alterar fontes e evidencia que soma perfeita não comprova isolamento', () => {
        const n = 256;
        const refAlvo = new Float32Array(n);
        const refFundo = new Float32Array(n);
        const mistura = new Float32Array(n);
        for (let i = 0; i < n; i += 1) {
            refAlvo[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / 48000);
            refFundo[i] = 0.4 * Math.sin((2 * Math.PI * 110 * i) / 48000);
            mistura[i] = refAlvo[i] + refFundo[i];
        }
        const copiaMisturaAntes = Float32Array.from(mistura);

        // Controle-identidade: estimativaAlvo = mistura, estimativaFundo = zeros
        const res = avaliarSeparacaoAlvo({
            mistura: [mistura],
            referenciaAlvo: [refAlvo],
            referenciaFundo: [refFundo],
            estimativaAlvo: [mistura],
            estimativaFundo: [new Float32Array(n)],
            taxa: 48000,
        });

        // Fontes originais permanecem intactas
        assert.deepEqual(mistura, copiaMisturaAntes);
        assert.equal(res.normalizacaoOcultaAplicada, false);
        // Soma perfeita (resíduo = 0), mas SI-SDR do alvo é negativo (~ -6 dB)
        assert.equal(res.residuoReconstrucao.rms, 0);
        assert.equal(res.residuoReconstrucao.somaPerfeitaNaoComprovaIsolamento, true);
        assert.ok(typeof res.alvo.siSdrDb === 'number' && res.alvo.siSdrDb < 0);
        assert.equal(res.fundo.siSdrDb, -Infinity);
        assert.ok(res.ganhosComparacao.mistura > 0);
        assert.ok(res.ganhosComparacao.referenciaAlvo > 0);
    });
});

describe('IN04a — Validação de diretório de saída e medição de recursos', () => {
    it('recusa diretórios dentro do repositório Jukebox/', () => {
        const raiz = raizDoRepositorio();
        assert.throws(() => validarDiretorioSaida(raiz, raiz), /dentro do repositório/);
        assert.throws(() => validarDiretorioSaida(path.join(raiz, 'bench-out'), raiz), /dentro do repositório/);
        assert.throws(() => validarDiretorioSaida(path.join(raiz, 'sample', 'bench'), raiz), /dentro do repositório/);

        const externo = path.join(os.tmpdir(), 'jukebox-bench-separadores-teste');
        assert.equal(validarDiretorioSaida(externo, raiz), path.resolve(externo));
    });

    it('mede tempo decorrido, tempo por minuto, pico de RAM e estado de GPU', async () => {
        const { resultado, recursos } = await medirRecursos(
            () => 42,
            { duracaoAudioSegundos: 30 },
        );
        assert.equal(resultado, 42);
        assert.ok(recursos.tempoDecorridoMs >= 0);
        assert.ok(recursos.tempoPorMinutoAudioMs !== null && recursos.tempoPorMinutoAudioMs >= 0);
        assert.ok(recursos.picoRamBytes > 0);
        assert.equal(recursos.bytesEmDisco, 0);
        assert.ok(recursos.gpu.estado === 'disponivel' || recursos.gpu.estado === 'nao-testada');
    });
});

describe('IN04b — Decisão de capacidades por alvo', () => {
    it('não aprova alvo sem modelo homologado ou sem escuta humana', () => {
        const dec = decidirCapacidadesPorAlvo([
            {
                alvo: 'piano',
                candidatoId: 'controle-identidade',
                modeloHomologado: false,
                siSdrAlvoDb: -3.2,
                siSdrFundoDb: -Infinity,
                escutaHumanaRegistrada: false,
                medianaEscuta: null,
            },
            {
                alvo: 'baixo',
                candidatoId: 'htdemucs-4stems',
                modeloHomologado: true,
                siSdrAlvoDb: 9.5,
                siSdrFundoDb: 11.2,
                escutaHumanaRegistrada: false,
                medianaEscuta: null,
            },
            {
                alvo: 'bateria',
                candidatoId: 'htdemucs-4stems',
                modeloHomologado: true,
                siSdrAlvoDb: 10.1,
                siSdrFundoDb: 12.0,
                escutaHumanaRegistrada: true,
                medianaEscuta: 4.5,
            },
        ]);

        assert.equal(dec[0].estado, 'nao-aprovado');
        assert.equal(dec[0].usoPadraoPermitido, false);

        assert.equal(dec[1].estado, 'experimental');
        assert.equal(dec[1].usoPadraoPermitido, false);

        assert.equal(dec[2].estado, 'aprovado');
        assert.equal(dec[2].usoPadraoPermitido, true);
    });
});
