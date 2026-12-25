// @ts-check
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
    CANDIDATOS_TRANSCRICAO,
    CODIGOS_TRANSCRICAO,
    compararCandidataComPartitura,
    conciliarTranscricao,
    normalizarSaidaTranscricao,
} from '../studio/instrumentos/transcricao.mjs';
import {
    decidirSuportePorMaterial,
    executarBenchmarkTranscricao,
    validarDiretorioSaida,
} from '../scripts/avaliar-transcricao.mjs';

/**
 * Cria uma partitura manual de teste com IDs estáveis.
 * @returns {import('../studio/instrumentos/documento.mjs').Partitura}
 */
function criarPartituraManual() {
    return {
        id: 'score-manual-1',
        revision: 3,
        sampleRate: 48000,
        origin: 'manual',
        notes: [
            // Externa antes da região [48000, 144000)
            { id: 'nota-ext-antes', startFrame: 0, durationFrames: 24000, pitch: 48, velocity: 90, channel: 0, origin: 'manual' },
            // Atravessa a borda esquerda (começa antes de 48000 e termina em 72000)
            { id: 'nota-borda-esq', startFrame: 36000, durationFrames: 36000, pitch: 52, velocity: 88, channel: 0, origin: 'manual' },
            // Ataque exatamente na borda esquerda (48000) e contida na região
            { id: 'nota-manual-regiao-1', startFrame: 48000, durationFrames: 24000, pitch: 60, velocity: 95, channel: 0, origin: 'manual' },
            // Totalmente contida na região
            { id: 'nota-manual-regiao-2', startFrame: 84000, durationFrames: 24000, pitch: 64, velocity: 92, channel: 0, origin: 'manual' },
            // Atravessa a borda direita (começa em 120000 e termina em 168000 > 144000)
            { id: 'nota-borda-dir', startFrame: 120000, durationFrames: 48000, pitch: 67, velocity: 85, channel: 0, origin: 'manual' },
            // Externa com ataque exatamente na borda direita (144000)
            { id: 'nota-ext-depois', startFrame: 144000, durationFrames: 24000, pitch: 72, velocity: 80, channel: 0, origin: 'manual' },
        ],
        controls: [],
    };
}

describe('IN10a — Benchmark e catálogo de transcrição', () => {
    it('fixa candidatos melódico, basic-pitch polifônico e controle local sem exigir separação para canal limpo', () => {
        const ids = CANDIDATOS_TRANSCRICAO.map((c) => c.id);
        assert.deepEqual(ids, ['yin-pyin-monofonico', 'basic-pitch', 'controle-canal-limpo']);

        const bp = CANDIDATOS_TRANSCRICAO.find((c) => c.id === 'basic-pitch');
        assert.ok(bp);
        assert.equal(bp.licenca, 'Apache-2.0');
        assert.equal(bp.estadoAmbiente, 'ausente-localmente');
        assert.equal(bp.requerSeparacaoAutomatica, false);
        assert.match(bp.recomendacaoOficial, /um instrumento por vez/i);
    });

    it('executa benchmark em silêncio, monofônico (baixo) e acorde/pedal (piano) e mantém neurais bloqueados', () => {
        const res = executarBenchmarkTranscricao();
        assert.equal(res.sampleRate, 48000);
        assert.deepEqual(
            res.casosAvaliados.map((c) => c.categoria),
            ['silencio', 'monofonico', 'acorde-pedal']
        );

        const controle = res.candidatos.find((c) => c.candidatoId === 'controle-canal-limpo');
        assert.ok(controle);
        assert.equal(controle.habilitado, true);

        const casoSilencio = controle.porCaso.find((k) => k.casoId === 'silencio');
        const casoBaixo = controle.porCaso.find((k) => k.casoId === 'baixo');
        const casoPiano = controle.porCaso.find((k) => k.casoId === 'piano');

        assert.equal(casoSilencio?.totalEstimadas, 0);
        assert.equal(casoSilencio?.silencioSuspeito, false);
        assert.equal(casoBaixo?.metricas?.f1, 1);
        assert.equal(casoBaixo?.metricas?.errosOitava, 0);
        assert.equal(casoPiano?.metricas?.f1, 1);
        assert.equal(casoPiano?.metricas?.errosOitava, 0);

        const basicPitch = res.candidatos.find((c) => c.candidatoId === 'basic-pitch');
        assert.equal(basicPitch?.habilitado, false);
        assert.equal(basicPitch?.porCaso[0].metricas, null);

        const decisoes = decidirSuportePorMaterial(res.candidatos);
        assert.equal(decisoes.silencio.estado, 'protegido-com-guarda');
        assert.equal(decisoes.monofonico.estado, 'bloqueado-sem-runtime');
        assert.equal(decisoes['acorde-pedal'].estado, 'bloqueado-sem-runtime');
        assert.equal(decisoes.monofonico.exigeSeparacaoAutomatica, false);
    });

    it('recusa diretório de saída dentro do repositório Jukebox/', () => {
        const dentroRepo = path.resolve(process.cwd(), 'tmp-bench');
        assert.throws(() => validarDiretorioSaida(dentroRepo), /recusado dentro do repositório/i);
        const foraRepo = '/tmp/jukebox-bench-transcricao-teste';
        assert.equal(validarDiretorioSaida(foraRepo), foraRepo);
    });
});

describe('IN10a/IN10b — Normalização absoluta e contrato de confiança/pitchBend', () => {
    it('converte tempos absolutos sem acumular arredondamento e nunca inventa confidence nem pitchBend', () => {
        const eventosBrutos = [
            { startSeconds: 1 / 3, endSeconds: 2 / 3, pitch: 60, velocity: 100 },
            { startSeconds: 2 / 3, endSeconds: 1.0, pitch: 62, velocity: 90, confidence: 0.87, pitchBend: [{ timeSeconds: 0.75, value: 512 }] },
        ];

        // Modelo sem suporte a confiança nem pitchBend: ignora/não inventa
        const semSuporte = normalizarSaidaTranscricao({
            eventosBrutos,
            sampleRate: 44100,
            origemSegundos: 1.0,
            metadadosModelo: { tool: 'controle-canal-limpo', version: '1.0.0', parameters: { modo: 'teste' } },
            suportaConfianca: false,
            suportaPitchBend: false,
            rmsTrecho: 0.2,
        });

        assert.equal(semSuporte.ok, true);
        if (!semSuporte.ok) return;
        assert.equal(semSuporte.candidata.notes[0].startFrame, Math.round((1 + 1 / 3) * 44100));
        assert.equal(semSuporte.candidata.notes[1].startFrame, Math.round((1 + 2 / 3) * 44100));
        assert.equal(semSuporte.candidata.notes[1].startFrame + semSuporte.candidata.notes[1].durationFrames, Math.round(2.0 * 44100));
        assert.equal('confidence' in semSuporte.candidata.notes[0], false);
        assert.equal('confidence' in semSuporte.candidata.notes[1], false);
        assert.equal(semSuporte.candidata.controls.length, 0);
        assert.deepEqual(semSuporte.candidata.saidaBruta, eventosBrutos);
        assert.equal(semSuporte.candidata.metadadosModelo.version, '1.0.0');

        // Modelo com suporte: inclui apenas onde fornecido, nunca inventa na primeira nota
        const comSuporte = normalizarSaidaTranscricao({
            eventosBrutos,
            sampleRate: 44100,
            origemSegundos: 1.0,
            metadadosModelo: { tool: 'basic-pitch', version: '0.4.0', parameters: { onsetThreshold: 0.5 } },
            suportaConfianca: true,
            suportaPitchBend: true,
            rmsTrecho: 0.2,
        });

        assert.equal(comSuporte.ok, true);
        if (!comSuporte.ok) return;
        assert.equal('confidence' in comSuporte.candidata.notes[0], false);
        assert.equal(comSuporte.candidata.notes[1].confidence, 0.87);
        assert.equal(comSuporte.candidata.controls.length, 1);
        assert.equal(comSuporte.candidata.controls[0].type, 'pitch-bend');
        assert.equal(comSuporte.candidata.controls[0].frame, Math.round(1.75 * 44100));
        assert.equal(comSuporte.candidata.controls[0].value, 512);
    });
});

describe('IN10b — Diff de bordas, conciliação e guarda de silêncio', () => {
    const regiao = { startFrame: 48000, endFrame: 144000 };

    it('detecta ataques nas bordas, notas atravessando a seleção e notas externas', () => {
        const partituraAtual = criarPartituraManual();
        const norm = normalizarSaidaTranscricao({
            eventosBrutos: [
                { startSeconds: 1.0, endSeconds: 1.5, pitch: 61, velocity: 90 },
                { startSeconds: 2.0, endSeconds: 2.5, pitch: 65, velocity: 88 },
            ],
            sampleRate: 48000,
            metadadosModelo: { tool: 'basic-pitch', version: '0.4.0', parameters: {} },
            rmsTrecho: 0.15,
        });
        assert.equal(norm.ok, true);
        if (!norm.ok) return;

        const comp = compararCandidataComPartitura({ partituraAtual, candidata: norm.candidata, regiao });
        assert.equal(comp.ok, true);
        if (!comp.ok) return;

        assert.deepEqual(comp.diff.notasExternas.map((n) => n.id), ['nota-ext-antes', 'nota-ext-depois']);
        assert.deepEqual(comp.diff.notasAtravessandoBorda.map((n) => n.id), ['nota-borda-esq', 'nota-borda-dir']);
        assert.deepEqual(comp.diff.notasManuaisNaRegiao.map((n) => n.id), ['nota-manual-regiao-1', 'nota-manual-regiao-2']);
        assert.equal(comp.diff.notasCandidatasNaRegiao.length, 2);
        assert.deepEqual(comp.diff.ataquesNasBordas.existentes.map((n) => n.id), ['nota-manual-regiao-1', 'nota-ext-depois']);
        assert.equal(comp.diff.ataquesNasBordas.candidatas.length, 1);
        assert.equal(comp.diff.requerRevisaoSilencio, false);
    });

    it('concilia com manter-manual, substituir-regiao e nova-tomada sem perder IDs manuais nem mutar original', () => {
        const partituraAtual = criarPartituraManual();
        const snapshotAntes = JSON.stringify(partituraAtual);

        const norm = normalizarSaidaTranscricao({
            eventosBrutos: [
                { startSeconds: 1.0, endSeconds: 1.5, pitch: 61, velocity: 90 },
                { startSeconds: 2.0, endSeconds: 2.5, pitch: 65, velocity: 88 },
            ],
            sampleRate: 48000,
            metadadosModelo: { tool: 'basic-pitch', version: '0.4.0', parameters: {} },
            rmsTrecho: 0.15,
        });
        assert.equal(norm.ok, true);
        if (!norm.ok) return;

        // 1. manter-manual (também equivale ao cancelamento conservando dados)
        const manter = conciliarTranscricao({
            partituraAtual,
            candidata: norm.candidata,
            regiao,
            escolha: 'manter-manual',
        });
        assert.equal(manter.ok, true);
        if (!manter.ok) return;
        assert.equal(manter.alterada, false);
        assert.deepEqual(manter.partitura, partituraAtual);

        // 2. substituir-regiao: preserva externas e notas atravessando borda com seus IDs intactos
        const substituir = conciliarTranscricao({
            partituraAtual,
            candidata: norm.candidata,
            regiao,
            escolha: 'substituir-regiao',
        });
        assert.equal(substituir.ok, true);
        if (!substituir.ok) return;
        assert.equal(substituir.alterada, true);
        assert.equal(substituir.partitura.revision, partituraAtual.revision + 1);
        const idsPreservados = substituir.partitura.notes.map((n) => n.id);
        assert.ok(idsPreservados.includes('nota-ext-antes'));
        assert.ok(idsPreservados.includes('nota-borda-esq'));
        assert.ok(idsPreservados.includes('nota-borda-dir'));
        assert.ok(idsPreservados.includes('nota-ext-depois'));
        assert.equal(idsPreservados.includes('nota-manual-regiao-1'), false);
        assert.equal(idsPreservados.includes('nota-manual-regiao-2'), false);
        assert.equal(substituir.partitura.notes.length, 6);

        // 3. nova-tomada: cria nova partitura independente mantendo a manual 100% intacta
        const novaTomada = conciliarTranscricao({
            partituraAtual,
            candidata: norm.candidata,
            regiao,
            escolha: 'nova-tomada',
        });
        assert.equal(novaTomada.ok, true);
        if (!novaTomada.ok) return;
        assert.equal(novaTomada.alterada, false);
        assert.deepEqual(novaTomada.partitura, partituraAtual);
        assert.ok(novaTomada.novaPartitura);
        assert.notEqual(novaTomada.novaPartitura.id, partituraAtual.id);
        assert.equal(novaTomada.novaPartitura.derivedFromScoreId, partituraAtual.id);
        assert.equal(novaTomada.novaPartitura.notes.length, 2);

        // Original nunca foi mutada
        assert.equal(JSON.stringify(partituraAtual), snapshotAntes);
    });

    it('bloqueia sequência espúria em silêncio sem confirmação explícita e libera apenas com confirmouSilencio', () => {
        const partituraAtual = criarPartituraManual();
        const normSilencio = normalizarSaidaTranscricao({
            eventosBrutos: [{ startSeconds: 1.25, endSeconds: 1.5, pitch: 60, velocity: 50 }],
            sampleRate: 48000,
            metadadosModelo: { tool: 'basic-pitch', version: '0.4.0', parameters: {} },
            rmsTrecho: 0,
        });
        assert.equal(normSilencio.ok, true);
        if (!normSilencio.ok) return;
        assert.equal(normSilencio.candidata.silencioSuspeito, true);

        const bloqueado = conciliarTranscricao({
            partituraAtual,
            candidata: normSilencio.candidata,
            regiao,
            escolha: 'substituir-regiao',
        });
        assert.equal(bloqueado.ok, false);
        if (!bloqueado.ok) {
            assert.equal(bloqueado.erro.codigo, CODIGOS_TRANSCRICAO.SILENCIO_REQUER_REVISAO);
        }

        const bloqueadoTomada = conciliarTranscricao({
            partituraAtual,
            candidata: normSilencio.candidata,
            regiao,
            escolha: 'nova-tomada',
        });
        assert.equal(bloqueadoTomada.ok, false);
        if (!bloqueadoTomada.ok) {
            assert.equal(bloqueadoTomada.erro.codigo, CODIGOS_TRANSCRICAO.SILENCIO_REQUER_REVISAO);
        }

        const confirmado = conciliarTranscricao({
            partituraAtual,
            candidata: normSilencio.candidata,
            regiao,
            escolha: 'nova-tomada',
            confirmouSilencio: true,
        });
        assert.equal(confirmado.ok, true);
    });
});
