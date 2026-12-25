// @ts-check
// Harness reproduzível de benchmark de transcrição de notas (IN10a).
// Ver docs/instrumentos.md e docs/instrumentos-transcricao.md.
//
// Parte pura/exportada (sem rede, sem dependências externas):
//   - validarDiretorioSaida, executarBenchmarkTranscricao, decidirSuportePorMaterial
//
// CLI:
//   node scripts/avaliar-transcricao.mjs [--json] [--saida <dir>]
//
// Padrão de saída: $XDG_CACHE_HOME/jukebox/bench-transcricao (ou ~/.cache/jukebox/bench-transcricao).
// Recusa qualquer diretório dentro do repositório Jukebox/.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JANELA_ATAQUE_MS, parearNotas } from './avaliar-instrumentos.mjs';
import { CANDIDATOS_TRANSCRICAO, normalizarSaidaTranscricao } from '../studio/instrumentos/transcricao.mjs';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CAMINHO_CENA_PADRAO = path.join(RAIZ_REPO, 'tests', 'fixtures', 'instrumentos', 'cena.json');

/**
 * Diretório padrão fora do repositório para gravação opcional de resultados.
 * @returns {string}
 */
export function diretorioSaidaPadrao() {
    const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
    return path.join(base, 'jukebox', 'bench-transcricao');
}

/**
 * Valida que o diretório de saída não está dentro do repositório `Jukebox/`.
 * @param {string} diretorio
 * @returns {string} Caminho resolvido seguro.
 */
export function validarDiretorioSaida(diretorio) {
    const resolvido = path.resolve(diretorio);
    const relativo = path.relative(RAIZ_REPO, resolvido);
    if (relativo === '' || (!relativo.startsWith('..') && !path.isAbsolute(relativo))) {
        throw new Error(`Diretório de saída recusado dentro do repositório Jukebox/: "${resolvido}". Use um caminho externo (padrão: ${diretorioSaidaPadrao()}).`);
    }
    return resolvido;
}

/**
 * @typedef {{
 *   id: string,
 *   categoria: 'silencio' | 'monofonico' | 'acorde-pedal',
 *   descricao: string,
 *   rmsTrecho: number,
 *   notasReferencia: import('./avaliar-instrumentos.mjs').NotaAval[],
 * }} CasoBenchmarkTranscricao
 */

/**
 * Carrega os casos de referência a partir de `tests/fixtures/instrumentos/cena.json`.
 * @param {string} [caminhoCena]
 * @returns {{ sampleRate: number, casos: CasoBenchmarkTranscricao[] }}
 */
export function carregarCasosReferencia(caminhoCena = CAMINHO_CENA_PADRAO) {
    const cena = JSON.parse(readFileSync(caminhoCena, 'utf8'));
    const variante = cena?.variantes?.['seca-48000'];
    if (!variante || !variante.stems?.baixo?.notas || !variante.stems?.piano?.notas) {
        throw new Error(`Fixture de cena inválida em "${caminhoCena}".`);
    }
    const sampleRate = Number(variante.sampleRate) || 48000;
    /** @type {CasoBenchmarkTranscricao[]} */
    const casos = [
        {
            id: 'silencio',
            categoria: 'silencio',
            descricao: 'Trecho de silêncio puro (RMS = 0, zero notas esperadas)',
            rmsTrecho: 0,
            notasReferencia: [],
        },
        {
            id: 'baixo',
            categoria: 'monofonico',
            descricao: 'Linha de baixo monofônica (seca-48000/baixo)',
            rmsTrecho: 0.18,
            notasReferencia: variante.stems.baixo.notas,
        },
        {
            id: 'piano',
            categoria: 'acorde-pedal',
            descricao: 'Piano em acordes com pedal sustentado (seca-48000/piano)',
            rmsTrecho: 0.15,
            notasReferencia: variante.stems.piano.notas,
        },
    ];
    return { sampleRate, casos };
}

/**
 * Executa o benchmark determinístico de transcrição contra as notas de referência de `cena.json`.
 * Backends sem runtime local são reportados honestamente como ausentes e bloqueados (sem inventar métricas).
 *
 * @param {{ caminhoCena?: string, janelaMs?: number }} [opcoes]
 */
export function executarBenchmarkTranscricao(opcoes = {}) {
    const janelaMs = opcoes.janelaMs ?? JANELA_ATAQUE_MS;
    const { sampleRate, casos } = carregarCasosReferencia(opcoes.caminhoCena);

    const resultadosCandidatos = CANDIDATOS_TRANSCRICAO.map((candidato) => {
        if (candidato.estadoAmbiente !== 'disponivel-localmente') {
            return {
                candidatoId: candidato.id,
                nome: candidato.nome,
                tipo: candidato.tipo,
                versao: candidato.versao,
                licenca: candidato.licenca,
                estadoAmbiente: candidato.estadoAmbiente,
                habilitado: false,
                motivoBloqueio: 'Runtime/modelo ausente localmente; backend permanece bloqueado até instalação local e medição real.',
                porCaso: casos.map((caso) => ({
                    casoId: caso.id,
                    categoria: caso.categoria,
                    executado: false,
                    metricas: null,
                    silencioSuspeito: null,
                })),
            };
        }

        // Controle determinístico local: valida conversão absoluta segundos -> quadros e contrato de silêncio/notas.
        const porCaso = casos.map((caso) => {
            const eventosBrutos = caso.notasReferencia.map((n) => ({
                startSeconds: n.startFrame / sampleRate,
                endSeconds: (n.startFrame + n.durationFrames) / sampleRate,
                pitch: n.pitch,
                velocity: n.velocity ?? 80,
                channel: n.channel ?? 0,
            }));

            const norm = normalizarSaidaTranscricao({
                eventosBrutos,
                sampleRate,
                origemSegundos: 0,
                metadadosModelo: {
                    tool: candidato.id,
                    version: candidato.versao,
                    parameters: { ...candidato.parametrosFixados },
                },
                suportaConfianca: candidato.suportaConfianca,
                suportaPitchBend: candidato.suportaPitchBend,
                rmsTrecho: caso.rmsTrecho,
            });

            if (!norm.ok) {
                throw new Error(`Falha inesperada na normalização do controle local (${caso.id}): ${norm.erro.mensagem}`);
            }

            const pareamento = parearNotas(caso.notasReferencia, norm.candidata.notes, {
                taxa: sampleRate,
                janelaMs,
            });

            return {
                casoId: caso.id,
                categoria: caso.categoria,
                executado: true,
                totalReferencia: caso.notasReferencia.length,
                totalEstimadas: norm.candidata.notes.length,
                silencioSuspeito: norm.candidata.silencioSuspeito,
                metricas: {
                    verdadeirosPositivos: pareamento.verdadeirosPositivos,
                    falsosPositivos: pareamento.falsosPositivos.length,
                    falsosNegativos: pareamento.falsosNegativos.length,
                    precisao: pareamento.precisao,
                    cobertura: pareamento.cobertura,
                    f1: pareamento.f1,
                    errosOitava: pareamento.errosOitava,
                    erroMedioAtaqueQuadros: pareamento.erroMedioAtaqueQuadros,
                    erroMedioDuracaoQuadros: pareamento.erroMedioDuracaoQuadros,
                },
            };
        });

        return {
            candidatoId: candidato.id,
            nome: candidato.nome,
            tipo: candidato.tipo,
            versao: candidato.versao,
            licenca: candidato.licenca,
            estadoAmbiente: candidato.estadoAmbiente,
            habilitado: true,
            motivoBloqueio: null,
            porCaso,
        };
    });

    const decisoesPorMaterial = decidirSuportePorMaterial(resultadosCandidatos);

    return {
        protocolo: 'IN10a',
        sampleRate,
        janelaAtaqueMs: janelaMs,
        casosAvaliados: casos.map((c) => ({ id: c.id, categoria: c.categoria, totalNotas: c.notasReferencia.length })),
        candidatos: resultadosCandidatos,
        decisoesPorMaterial,
    };
}

/**
 * Gera decisão reproduzível por categoria de material.
 * @param {ReturnType<typeof executarBenchmarkTranscricao>['candidatos']} resultadosCandidatos
 */
export function decidirSuportePorMaterial(resultadosCandidatos) {
    const basicPitch = resultadosCandidatos.find((c) => c.candidatoId === 'basic-pitch');
    const yin = resultadosCandidatos.find((c) => c.candidatoId === 'yin-pyin-monofonico');

    return {
        silencio: {
            estado: 'protegido-com-guarda',
            backendRecomendado: 'controle-canal-limpo',
            exigeSeparacaoAutomatica: false,
            regra: 'Qualquer nota estimada em trecho com RMS < 1e-6 marca silencioSuspeito e bloqueia aceitação sem revisão explícita.',
        },
        monofonico: {
            estado: yin?.habilitado ? 'habilitado' : 'bloqueado-sem-runtime',
            backendRecomendado: yin?.habilitado ? 'yin-pyin-monofonico' : null,
            exigeSeparacaoAutomatica: false,
            regra: 'Canal manual limpo funciona sem separação automática; backend melódico neural/DSP permanece bloqueado até instalação local e medição real.',
        },
        'acorde-pedal': {
            estado: basicPitch?.habilitado ? 'habilitado' : 'bloqueado-sem-runtime',
            backendRecomendado: basicPitch?.habilitado ? 'basic-pitch' : null,
            exigeSeparacaoAutomatica: false,
            regra: 'Basic Pitch (Apache-2.0, recomendação oficial de um instrumento por vez) permanece bloqueado até instalação local e medição real de F1, oitavas e pedal.',
        },
    };
}

/** @param {string[]} argv */
export function executarCli(argv) {
    let modoJson = false;
    /** @type {string | null} */
    let dirSaida = null;
    for (let i = 0; i < argv.length; i += 1) {
        if (argv[i] === '--json') modoJson = true;
        else if (argv[i] === '--saida') dirSaida = argv[++i] ?? null;
    }

    const relatorio = executarBenchmarkTranscricao();

    if (dirSaida !== null) {
        const seguro = validarDiretorioSaida(dirSaida);
        mkdirSync(seguro, { recursive: true });
        writeFileSync(path.join(seguro, 'benchmark-transcricao.json'), JSON.stringify(relatorio, null, 2), 'utf8');
    }

    if (modoJson) {
        return JSON.stringify(relatorio, null, 2);
    }

    const linhas = [
        `Benchmark de Transcrição (${relatorio.protocolo}) — taxa ${relatorio.sampleRate} Hz, janela ±${relatorio.janelaAtaqueMs} ms`,
        '',
    ];
    for (const c of relatorio.candidatos) {
        linhas.push(`- ${c.candidatoId} (${c.tipo}, v${c.versao}, ${c.licenca}): ${c.estadoAmbiente} | habilitado=${c.habilitado}`);
        if (c.motivoBloqueio) {
            linhas.push(`  motivo: ${c.motivoBloqueio}`);
            continue;
        }
        for (const k of c.porCaso) {
            if (!k.metricas) continue;
            linhas.push(
                `  [${k.casoId}/${k.categoria}] ref=${k.totalReferencia} est=${k.totalEstimadas} VP=${k.metricas.verdadeirosPositivos} FP=${k.metricas.falsosPositivos} FN=${k.metricas.falsosNegativos} F1=${k.metricas.f1 ?? 'n/a'} oitava=${k.metricas.errosOitava} silencioSuspeito=${k.silencioSuspeito}`
            );
        }
    }
    return linhas.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        console.log(executarCli(process.argv.slice(2)));
    } catch (e) {
        console.error(/** @type {Error} */ (e).message);
        process.exit(1);
    }
}
