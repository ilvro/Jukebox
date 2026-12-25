#!/usr/bin/env node
// @ts-check
// Processo auxiliar HTTP loopback autenticado e gestor de ciclo de vida local (IN05a / IN05b).
// Node ESM puro, zero dependências externas. Armazena dados fora da árvore de `Jukebox/`.

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    AMBIENTES_SUPORTADOS,
    CODIGOS_INSTALADOR,
    planejarAtualizacaoComRollback,
    planejarInstalacao,
    planejarRemocaoPreservandoPublicacoes,
    validarDiretorioInstalacao,
    verificarIntegridadeInstalacao,
} from '../studio/instrumentos/instalador.mjs';
import {
    CODIGOS_PROCESSADOR,
    ErroProcessador,
    HEADER_PROTOCOLO,
    LIMITE_BYTES_PADRAO,
    LIMITE_DURACAO_SEG_PADRAO,
    OPERACOES_PERMITIDAS,
    TAMANHO_CHUNK_PADRAO,
    VERSAO_PROTOCOLO_PROCESSADOR,
    validarPedidoJob,
} from '../studio/instrumentos/processador.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DIRETORIO_REPO_PADRAO = path.resolve(__dirname, '..');

/**
 * Diretório externo padrão para dados do processador (fora de `Jukebox/`).
 * @returns {string}
 */
export function diretorioDadosPadrao() {
    const xdg = process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME.trim();
    const base = xdg || path.join(os.homedir(), '.local', 'share');
    return path.join(base, 'jukebox-processador');
}

/**
 * Calcula SHA-256 e tamanho de um arquivo em streaming (sem carregar o arquivo inteiro em RAM).
 * @param {string} caminhoArquivo
 * @returns {Promise<{ exists: boolean, sha256: string | null, bytes: number }>}
 */
export async function calcularSha256Arquivo(caminhoArquivo) {
    let stat;
    try {
        stat = await fsp.stat(caminhoArquivo);
        if (!stat.isFile()) return { exists: false, sha256: null, bytes: 0 };
    } catch {
        return { exists: false, sha256: null, bytes: 0 };
    }

    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(caminhoArquivo);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => {
            resolve({
                exists: true,
                sha256: hash.digest('hex'),
                bytes: stat.size,
            });
        });
    });
}

/**
 * Copia um arquivo em streaming, garantindo que o diretório pai exista.
 * @param {string} origem
 * @param {string} destino
 */
async function copiarArquivoStreaming(origem, destino) {
    await fsp.mkdir(path.dirname(destino), { recursive: true });
    await fsp.copyFile(origem, destino);
}

/**
 * Grava JSON atomicamente via arquivo temporário + rename.
 * @param {string} destino
 * @param {unknown} dados
 */
async function gravarJsonAtomico(destino, dados) {
    await fsp.mkdir(path.dirname(destino), { recursive: true });
    const tmp = `${destino}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify(dados, null, 2)}\n`, 'utf8');
    await fsp.rename(tmp, destino);
}

/**
 * Lê inventário de arquivos em disco relativo a `diretorioVersao`.
 * @param {string} diretorioVersao
 * @param {import('../studio/instrumentos/instalador.mjs').ManifestoProcessador} manifesto
 */
async function coletarInventarioVersao(diretorioVersao, manifesto) {
    /** @type {Record<string, import('../studio/instrumentos/instalador.mjs').EntradaInventarioArquivo>} */
    const inventario = {};
    const caminhos = [manifesto.runtime.relativePath, ...manifesto.models.map((m) => m.relativePath)];
    for (const rel of caminhos) {
        const completo = path.join(diretorioVersao, rel);
        inventario[rel] = await calcularSha256Arquivo(completo);
    }
    return inventario;
}

// ---------------------------------------------------------------------------
// Ciclo de vida local (IN05b): instalar, verificar, atualizar com rollback e desinstalar
// ---------------------------------------------------------------------------

/**
 * Instala pacote local offline com consentimento explícito e verificação SHA-256.
 * @param {{
 *   pacoteDir: string,
 *   manifesto: import('../studio/instrumentos/instalador.mjs').ManifestoProcessador,
 *   consentimento: import('../studio/instrumentos/instalador.mjs').ConsentimentoInstalacao,
 *   diretorioDados: string,
 *   diretorioRepo?: string,
 *   diretorioPublicacoes?: string,
 *   ambienteAtual?: string,
 * }} opcoes
 */
export async function instalarPacoteLocal(opcoes) {
    const diretorioRepo = opcoes.diretorioRepo ?? DIRETORIO_REPO_PADRAO;
    const ambienteAtual = opcoes.ambienteAtual ?? 'linux-x64-cpu';

    const planejamento = planejarInstalacao({
        manifesto: opcoes.manifesto,
        consentimento: opcoes.consentimento,
        diretorioDados: opcoes.diretorioDados,
        diretorioRepo,
        diretorioPublicacoes: opcoes.diretorioPublicacoes,
        ambienteAtual,
    });

    if (!planejamento.ok || !planejamento.plano) {
        return { ok: false, erros: planejamento.erros, registro: null };
    }

    const { plano } = planejamento;
    await fsp.rm(plano.diretorioStaging, { recursive: true, force: true });
    await fsp.mkdir(plano.diretorioStaging, { recursive: true });

    try {
        for (const art of plano.artefatos) {
            const origem = path.join(opcoes.pacoteDir, art.relativePath);
            const destino = path.join(plano.diretorioStaging, art.relativePath);
            try {
                await copiarArquivoStreaming(origem, destino);
            } catch {
                // Deixa ausente no staging para o verificador relatar ARTEFATO_AUSENTE
            }
        }

        const inventario = await coletarInventarioVersao(plano.diretorioStaging, opcoes.manifesto);
        const integridade = verificarIntegridadeInstalacao(opcoes.manifesto, inventario);
        if (!integridade.ok) {
            await fsp.rm(plano.diretorioStaging, { recursive: true, force: true });
            return {
                ok: false,
                erros: [
                    ...integridade.ausentes.map((a) => ({ codigo: a.codigo, caminho: a.relativePath, mensagem: a.mensagem })),
                    ...integridade.corrompidos.map((c) => ({ codigo: c.codigo, caminho: c.relativePath, mensagem: c.mensagem })),
                ],
                registro: null,
            };
        }

        await fsp.mkdir(path.dirname(plano.diretorioVersao), { recursive: true });
        await fsp.rm(plano.diretorioVersao, { recursive: true, force: true });
        await fsp.rename(plano.diretorioStaging, plano.diretorioVersao);

        const registro = {
            version: plano.versao,
            environment: plano.ambiente,
            status: 'instalado',
            installedAt: new Date().toISOString(),
            manifesto: opcoes.manifesto,
        };
        await gravarJsonAtomico(plano.arquivoRegistro, registro);
        return { ok: true, erros: [], registro };
    } catch (erro) {
        await fsp.rm(plano.diretorioStaging, { recursive: true, force: true });
        throw erro;
    }
}

/**
 * Verifica estado atual da instalação no diretório de dados, recalculando SHA-256 em disco.
 * @param {{ diretorioDados: string }} opcoes
 */
export async function verificarInstalacaoLocal(opcoes) {
    const arquivoRegistro = path.join(opcoes.diretorioDados, 'active.json');
    let texto;
    try {
        texto = await fsp.readFile(arquivoRegistro, 'utf8');
    } catch {
        return {
            instalado: false,
            estado: /** @type {'nao-instalado'} */ ('nao-instalado'),
            registro: null,
            integridade: null,
        };
    }

    /** @type {import('../studio/instrumentos/instalador.mjs').RegistroInstalacaoAtual} */
    const registro = JSON.parse(texto);
    const diretorioVersao = path.join(opcoes.diretorioDados, 'versions', registro.version);
    const inventario = await coletarInventarioVersao(diretorioVersao, registro.manifesto);
    const integridade = verificarIntegridadeInstalacao(registro.manifesto, inventario);

    return {
        instalado: integridade.ok,
        estado: integridade.estado,
        registro,
        integridade,
    };
}

/**
 * Atualiza pacote local com rollback automático caso o novo pacote falhe na verificação.
 * @param {{
 *   pacoteDir: string,
 *   novoManifesto: import('../studio/instrumentos/instalador.mjs').ManifestoProcessador,
 *   consentimento: import('../studio/instrumentos/instalador.mjs').ConsentimentoInstalacao,
 *   diretorioDados: string,
 *   diretorioRepo?: string,
 *   diretorioPublicacoes?: string,
 *   ambienteAtual?: string,
 * }} opcoes
 */
export async function atualizarPacoteLocal(opcoes) {
    const diretorioRepo = opcoes.diretorioRepo ?? DIRETORIO_REPO_PADRAO;
    const ambienteAtual = opcoes.ambienteAtual ?? 'linux-x64-cpu';
    const estadoAtual = await verificarInstalacaoLocal({ diretorioDados: opcoes.diretorioDados });

    if (!estadoAtual.instalado || !estadoAtual.registro) {
        return {
            ok: false,
            rolledBack: false,
            versaoAtiva: estadoAtual.registro?.version ?? null,
            erros: [{
                codigo: CODIGOS_INSTALADOR.INSTALACAO_ATUAL_INVALIDA,
                caminho: 'instalacaoAtual',
                mensagem: 'Não há instalação íntegra ativa para atualizar.',
            }],
        };
    }

    const planejamento = planejarAtualizacaoComRollback({
        instalacaoAtual: estadoAtual.registro,
        novoManifesto: opcoes.novoManifesto,
        consentimento: opcoes.consentimento,
        diretorioDados: opcoes.diretorioDados,
        diretorioRepo,
        diretorioPublicacoes: opcoes.diretorioPublicacoes,
        ambienteAtual,
    });

    if (!planejamento.ok || !planejamento.plano) {
        return {
            ok: false,
            rolledBack: false,
            versaoAtiva: estadoAtual.registro.version,
            erros: planejamento.erros,
        };
    }

    const { plano } = planejamento;
    await fsp.rm(plano.diretorioStaging, { recursive: true, force: true });
    await fsp.mkdir(plano.diretorioStaging, { recursive: true });

    try {
        for (const art of plano.artefatos) {
            const origem = path.join(opcoes.pacoteDir, art.relativePath);
            const destino = path.join(plano.diretorioStaging, art.relativePath);
            try {
                await copiarArquivoStreaming(origem, destino);
            } catch {
                // Deixa ausente para falha controlada com rollback
            }
        }

        const inventario = await coletarInventarioVersao(plano.diretorioStaging, opcoes.novoManifesto);
        const integridade = verificarIntegridadeInstalacao(opcoes.novoManifesto, inventario);
        if (!integridade.ok) {
            // Rollback automático: limpa staging e mantém active.json na versão anterior íntegra
            await fsp.rm(plano.diretorioStaging, { recursive: true, force: true });
            return {
                ok: false,
                rolledBack: true,
                versaoAtiva: plano.rollback.restaurarVersao,
                erros: [
                    ...integridade.ausentes.map((a) => ({ codigo: a.codigo, caminho: a.relativePath, mensagem: a.mensagem })),
                    ...integridade.corrompidos.map((c) => ({ codigo: c.codigo, caminho: c.relativePath, mensagem: c.mensagem })),
                ],
            };
        }

        await fsp.rm(plano.diretorioVersaoNova, { recursive: true, force: true });
        await fsp.rename(plano.diretorioStaging, plano.diretorioVersaoNova);

        const novoRegistro = {
            version: plano.versaoNova,
            environment: plano.ambiente,
            status: 'instalado',
            installedAt: new Date().toISOString(),
            previousVersion: plano.versaoAnterior,
            manifesto: opcoes.novoManifesto,
        };
        await gravarJsonAtomico(plano.arquivoRegistro, novoRegistro);

        return {
            ok: true,
            rolledBack: false,
            versaoAtiva: plano.versaoNova,
            erros: [],
            registro: novoRegistro,
        };
    } catch (erro) {
        await fsp.rm(plano.diretorioStaging, { recursive: true, force: true });
        return {
            ok: false,
            rolledBack: true,
            versaoAtiva: plano.rollback.restaurarVersao,
            erros: [{
                codigo: CODIGOS_INSTALADOR.HASH_DIVERGENTE,
                caminho: 'atualizacao',
                mensagem: erro instanceof Error ? erro.message : String(erro),
            }],
        };
    }
}

/**
 * Desinstala o processador removendo apenas seus ativos, preservando publicações separadas.
 * @param {{
 *   diretorioDados: string,
 *   diretorioPublicacoes: string,
 *   diretorioRepo?: string,
 * }} opcoes
 */
export async function desinstalarProcessadorLocal(opcoes) {
    const diretorioRepo = opcoes.diretorioRepo ?? DIRETORIO_REPO_PADRAO;
    const planejamento = planejarRemocaoPreservandoPublicacoes({
        diretorioDados: opcoes.diretorioDados,
        diretorioRepo,
        diretorioPublicacoes: opcoes.diretorioPublicacoes,
    });

    if (!planejamento.ok || !planejamento.plano) {
        return { ok: false, erros: planejamento.erros, removidos: [] };
    }

    /** @type {string[]} */
    const removidos = [];
    for (const alvo of planejamento.plano.alvosRemocao) {
        await fsp.rm(alvo, { recursive: true, force: true });
        removidos.push(alvo);
    }

    return {
        ok: true,
        erros: [],
        removidos,
        preservados: planejamento.plano.preservados,
    };
}

// ---------------------------------------------------------------------------
// Servidor HTTP loopback autenticado (IN05a)
// ---------------------------------------------------------------------------

/**
 * Compara dois tokens em tempo constante.
 * @param {string} recebido
 * @param {string} esperado
 * @returns {boolean}
 */
function tokenConfere(recebido, esperado) {
    const a = Buffer.from(recebido, 'utf8');
    const b = Buffer.from(esperado, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

/**
 * Valida cabeçalho Origin contra allowlist estrita de loopback/app.
 * @param {string | undefined} origin
 * @param {Set<string>} origensExtras
 * @returns {boolean}
 */
function origemPermitida(origin, origensExtras) {
    if (!origin) return true; // Requisições sem Origin (ex.: cliente Node/CLI autenticado por Bearer)
    if (origin === 'null') return false;
    if (origensExtras.has(origin)) return true;
    try {
        const parsed = new URL(origin);
        if (parsed.protocol === 'http:') {
            const h = parsed.hostname.toLowerCase();
            return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
        }
        if (parsed.protocol === 'mesa:' || parsed.protocol === 'app:') {
            return true;
        }
        return false;
    } catch {
        return false;
    }
}

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {unknown} corpo
 * @param {string | undefined} originAutorizada
 */
function enviarJson(res, status, corpo, originAutorizada) {
    /** @type {Record<string, string>} */
    const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        [HEADER_PROTOCOLO]: String(VERSAO_PROTOCOLO_PROCESSADOR),
        Vary: 'Origin',
    };
    if (originAutorizada) {
        headers['Access-Control-Allow-Origin'] = originAutorizada;
        headers['Access-Control-Allow-Headers'] = `Authorization, Content-Type, ${HEADER_PROTOCOLO}`;
        headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, OPTIONS';
    }
    res.writeHead(status, headers);
    res.end(JSON.stringify(corpo));
}

/**
 * Lê corpo JSON pequeno (até 64 KiB) de uma requisição.
 * @param {http.IncomingMessage} req
 * @param {number} [limiteBytes]
 * @returns {Promise<any>}
 */
function lerCorpoJson(req, limiteBytes = 64 * 1024) {
    return new Promise((resolve, reject) => {
        /** @type {Buffer[]} */
        const partes = [];
        let total = 0;
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > limiteBytes) {
                reject(new ErroProcessador(CODIGOS_PROCESSADOR.LIMITE_BYTES_EXCEDIDO, 'Corpo JSON excede limite.', { statusHttp: 413 }));
                req.destroy();
                return;
            }
            partes.push(chunk);
        });
        req.on('error', reject);
        req.on('end', () => {
            const texto = Buffer.concat(partes).toString('utf8').trim();
            if (!texto) return resolve({});
            try {
                resolve(JSON.parse(texto));
            } catch {
                reject(new ErroProcessador(CODIGOS_PROCESSADOR.PEDIDO_INVALIDO, 'JSON malformado.', { statusHttp: 400 }));
            }
        });
    });
}

/**
 * Inicia servidor HTTP loopback autenticado do processador local.
 * @param {{
 *   porta?: number,
 *   host?: string,
 *   token?: string,
 *   diretorioDados?: string,
 *   diretorioRepo?: string,
 *   origensPermitidas?: string[],
 *   maxBytes?: number,
 *   chunkBytes?: number,
 * }} [opcoes]
 */
export async function iniciarServidorProcessador(opcoes = {}) {
    const host = opcoes.host ?? '127.0.0.1';
    if (host !== '127.0.0.1' && host !== '::1') {
        throw new ErroProcessador(
            CODIGOS_PROCESSADOR.HOST_REMOTO_RECUSADO,
            `Bind recusado em ${host}; o processador só escuta em 127.0.0.1 ou ::1.`
        );
    }

    const diretorioDados = path.resolve(opcoes.diretorioDados ?? diretorioDadosPadrao());
    const diretorioRepo = path.resolve(opcoes.diretorioRepo ?? DIRETORIO_REPO_PADRAO);
    const validacaoDir = validarDiretorioInstalacao(diretorioDados, diretorioRepo);
    if (!validacaoDir.ok) {
        throw new ErroProcessador(
            validacaoDir.erros[0]?.codigo ?? CODIGOS_INSTALADOR.CAMINHO_PROIBIDO_NO_REPO,
            validacaoDir.erros.map((e) => e.mensagem).join(' ')
        );
    }

    const token = opcoes.token ?? crypto.randomBytes(24).toString('hex');
    const maxBytes = opcoes.maxBytes ?? LIMITE_BYTES_PADRAO;
    const chunkBytes = opcoes.chunkBytes ?? TAMANHO_CHUNK_PADRAO;
    const origensExtras = new Set(opcoes.origensPermitidas ?? []);

    const dirMedia = path.join(diretorioDados, 'media');
    const dirStaging = path.join(diretorioDados, 'staging');
    await fsp.mkdir(dirMedia, { recursive: true });
    await fsp.mkdir(dirStaging, { recursive: true });

    /**
     * @type {Map<string, {
     *   uploadId: string,
     *   hashEsperado: string,
     *   bytesEsperados: number,
     *   bytesRecebidos: number,
     *   caminhoTemp: string,
     *   fileHandle: fsp.FileHandle,
     *   hasher: crypto.Hash,
     * }>}
     */
    const uploadsAtivos = new Map();

    /** @type {Map<string, { mediaId: string, hash: string, bytes: number, arquivo: string }>} */
    const midiasPorId = new Map();
    /** @type {Map<string, { mediaId: string, hash: string, bytes: number, arquivo: string }>} */
    const midiasPorHash = new Map();

    /**
     * @type {Map<string, {
     *   estado: import('../studio/instrumentos/processador.js').EstadoJob,
     *   pedido: import('../studio/instrumentos/processador.js').PedidoJob,
     *   resultado: import('../studio/instrumentos/processador.js').ResultadoJob | null,
     * }>}
     */
    const jobs = new Map();

    let seqMidia = 0;
    let seqJob = 0;

    const server = http.createServer(async (req, res) => {
        const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
        if (!origemPermitida(origin, origensExtras)) {
            enviarJson(
                res,
                403,
                { codigo: 'ORIGEM_NAO_AUTORIZADA', mensagem: `Origem bloqueada: ${origin}` },
                undefined
            );
            return;
        }

        if (req.method === 'OPTIONS') {
            enviarJson(res, 204, {}, origin);
            return;
        }

        const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
        const prefixo = 'Bearer ';
        const tokenRecebido = auth.startsWith(prefixo) ? auth.slice(prefixo.length).trim() : '';
        if (!tokenRecebido || !tokenConfere(tokenRecebido, token)) {
            enviarJson(
                res,
                401,
                { codigo: CODIGOS_PROCESSADOR.TOKEN_INVALIDO, mensagem: 'Autenticação Bearer inválida ou ausente.' },
                origin
            );
            return;
        }

        const proto = req.headers[HEADER_PROTOCOLO.toLowerCase()];
        if (proto !== String(VERSAO_PROTOCOLO_PROCESSADOR)) {
            enviarJson(
                res,
                400,
                {
                    codigo: CODIGOS_PROCESSADOR.ERRO_PROTOCOLO,
                    mensagem: `Cabeçalho ${HEADER_PROTOCOLO}: ${VERSAO_PROTOCOLO_PROCESSADOR} obrigatório.`,
                },
                origin
            );
            return;
        }

        const url = new URL(req.url || '/', `http://${host}`);
        const pathname = url.pathname;

        try {
            // GET /v1/capacidades
            if (req.method === 'GET' && pathname === '/v1/capacidades') {
                const verif = await verificarInstalacaoLocal({ diretorioDados });
                const modelosAtivos = verif.instalado && verif.registro
                    ? verif.registro.manifesto.models.map((m) => ({
                        id: m.id,
                        version: m.version,
                        operation: m.operation ?? 'ecoa-teste',
                        sha256: m.sha256,
                        targets: m.targets ?? [],
                        experimental: true,
                    }))
                    : [];
                const operacoes = ['ecoa-teste'];
                for (const m of modelosAtivos) {
                    if (OPERACOES_PERMITIDAS.includes(m.operation) && !operacoes.includes(m.operation)) {
                        operacoes.push(m.operation);
                    }
                }
                const targets = [...new Set(modelosAtivos.flatMap((m) => m.targets ?? []))];

                enviarJson(
                    res,
                    200,
                    {
                        available: true,
                        manualFallbackAvailable: true,
                        protocolVersion: VERSAO_PROTOCOLO_PROCESSADOR,
                        installState: verif.estado,
                        supportedEnvironments: [...AMBIENTES_SUPORTADOS],
                        operations: operacoes,
                        targets,
                        formats: ['wav-pcm16', 'json-notas'],
                        limits: {
                            maxBytes,
                            maxDurationSec: LIMITE_DURACAO_SEG_PADRAO,
                            chunkBytes,
                        },
                        hardware: { cpu: true, gpu: false },
                        models: modelosAtivos,
                    },
                    origin
                );
                return;
            }

            // POST /v1/midias/iniciar
            if (req.method === 'POST' && pathname === '/v1/midias/iniciar') {
                const corpo = await lerCorpoJson(req);
                const hashEsperado = typeof corpo.hash === 'string' ? corpo.hash : '';
                const bytesEsperados = corpo.bytes;
                if (!/^[0-9a-f]{64}$/.test(hashEsperado)) {
                    throw new ErroProcessador(CODIGOS_PROCESSADOR.HASH_INVALIDO, 'Hash SHA-256 inválido.', { statusHttp: 400 });
                }
                if (!Number.isSafeInteger(bytesEsperados) || bytesEsperados <= 0) {
                    throw new ErroProcessador(CODIGOS_PROCESSADOR.PEDIDO_INVALIDO, 'Tamanho em bytes inválido.', { statusHttp: 400 });
                }
                if (bytesEsperados > maxBytes) {
                    throw new ErroProcessador(
                        CODIGOS_PROCESSADOR.LIMITE_BYTES_EXCEDIDO,
                        `Arquivo excede limite máximo de ${maxBytes} bytes.`,
                        { statusHttp: 413 }
                    );
                }

                const existente = midiasPorHash.get(hashEsperado);
                if (existente && existente.bytes === bytesEsperados) {
                    enviarJson(res, 200, {
                        reused: true,
                        mediaId: existente.mediaId,
                        hash: existente.hash,
                        bytes: existente.bytes,
                    }, origin);
                    return;
                }

                const uploadId = `up_${crypto.randomBytes(12).toString('hex')}`;
                const caminhoTemp = path.join(dirStaging, `${uploadId}.part`);
                const fileHandle = await fsp.open(caminhoTemp, 'w');
                uploadsAtivos.set(uploadId, {
                    uploadId,
                    hashEsperado,
                    bytesEsperados,
                    bytesRecebidos: 0,
                    caminhoTemp,
                    fileHandle,
                    hasher: crypto.createHash('sha256'),
                });

                enviarJson(res, 201, { reused: false, uploadId, chunkBytes }, origin);
                return;
            }

            // PUT /v1/midias/:uploadId/chunk?offset=...
            const matchChunk = pathname.match(/^\/v1\/midias\/([A-Za-z0-9._:-]+)\/chunk$/);
            if (req.method === 'PUT' && matchChunk) {
                const uploadId = matchChunk[1];
                const sessao = uploadsAtivos.get(uploadId);
                if (!sessao) {
                    throw new ErroProcessador(CODIGOS_PROCESSADOR.MIDIA_NAO_ENCONTRADA, 'Upload não encontrado.', { statusHttp: 404 });
                }
                const offset = Number(url.searchParams.get('offset'));
                if (!Number.isSafeInteger(offset) || offset !== sessao.bytesRecebidos) {
                    throw new ErroProcessador(
                        CODIGOS_PROCESSADOR.PEDIDO_INVALIDO,
                        `Offset inválido: esperado ${sessao.bytesRecebidos}, recebido ${offset}.`,
                        { statusHttp: 409 }
                    );
                }

                await new Promise((resolve, reject) => {
                    /** @type {Promise<void>} */
                    let filaEscrita = Promise.resolve();
                    let abortado = false;

                    req.on('data', (chunk) => {
                        if (abortado) return;
                        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                        if (sessao.bytesRecebidos + buf.length > Math.min(maxBytes, sessao.bytesEsperados)) {
                            abortado = true;
                            reject(new ErroProcessador(
                                CODIGOS_PROCESSADOR.LIMITE_BYTES_EXCEDIDO,
                                'Chunks excedem o tamanho declarado ou limite máximo.',
                                { statusHttp: 413 }
                            ));
                            req.destroy();
                            return;
                        }
                        sessao.bytesRecebidos += buf.length;
                        sessao.hasher.update(buf);
                        filaEscrita = filaEscrita.then(async () => {
                            await sessao.fileHandle.write(buf);
                        });
                    });
                    req.on('error', reject);
                    req.on('end', () => {
                        if (abortado) return;
                        filaEscrita.then(resolve, reject);
                    });
                });

                enviarJson(res, 200, { uploadId, bytesRecebidos: sessao.bytesRecebidos }, origin);
                return;
            }

            // POST /v1/midias/:uploadId/concluir
            const matchConcluir = pathname.match(/^\/v1\/midias\/([A-Za-z0-9._:-]+)\/concluir$/);
            if (req.method === 'POST' && matchConcluir) {
                const uploadId = matchConcluir[1];
                const sessao = uploadsAtivos.get(uploadId);
                if (!sessao) {
                    throw new ErroProcessador(CODIGOS_PROCESSADOR.MIDIA_NAO_ENCONTRADA, 'Upload não encontrado.', { statusHttp: 404 });
                }
                uploadsAtivos.delete(uploadId);
                await sessao.fileHandle.close();

                const calculado = sessao.hasher.digest('hex');
                if (sessao.bytesRecebidos !== sessao.bytesEsperados || calculado !== sessao.hashEsperado) {
                    await fsp.rm(sessao.caminhoTemp, { force: true });
                    throw new ErroProcessador(
                        CODIGOS_PROCESSADOR.HASH_DIVERGENTE,
                        'Hash ou tamanho final da mídia não confere com o declarado.',
                        {
                            statusHttp: 422,
                            detalhes: {
                                esperado: sessao.hashEsperado,
                                calculado,
                                bytesEsperados: sessao.bytesEsperados,
                                bytesRecebidos: sessao.bytesRecebidos,
                            },
                        }
                    );
                }

                const destinoFinal = path.join(dirMedia, `${calculado}.bin`);
                await fsp.rename(sessao.caminhoTemp, destinoFinal);
                const mediaId = `med_${++seqMidia}_${calculado.slice(0, 12)}`;
                const registro = {
                    mediaId,
                    hash: calculado,
                    bytes: sessao.bytesRecebidos,
                    arquivo: destinoFinal,
                };
                midiasPorId.set(mediaId, registro);
                midiasPorHash.set(calculado, registro);

                enviarJson(res, 200, {
                    mediaId,
                    hash: calculado,
                    bytes: sessao.bytesRecebidos,
                    reused: false,
                }, origin);
                return;
            }

            // POST /v1/jobs
            if (req.method === 'POST' && pathname === '/v1/jobs') {
                const corpo = await lerCorpoJson(req);
                const pedido = validarPedidoJob(corpo);
                const midia = midiasPorId.get(pedido.mediaId);
                if (!midia) {
                    throw new ErroProcessador(
                        CODIGOS_PROCESSADOR.MIDIA_NAO_ENCONTRADA,
                        `Mídia não encontrada: ${pedido.mediaId}.`,
                        { statusHttp: 404 }
                    );
                }

                if (pedido.operation !== 'ecoa-teste') {
                    const verif = await verificarInstalacaoLocal({ diretorioDados });
                    const modeloInstalado = verif.instalado && verif.registro
                        ? verif.registro.manifesto.models.find(
                            (m) => m.id === pedido.model && m.operation === pedido.operation
                        )
                        : null;
                    if (!modeloInstalado) {
                        throw new ErroProcessador(
                            CODIGOS_PROCESSADOR.PROCESSADOR_INDISPONIVEL,
                            `Modelo ${pedido.model} para operação ${pedido.operation} ausente ou corrompido.`,
                            { statusHttp: 503 }
                        );
                    }
                }

                const jobId = `job_${++seqJob}_${crypto.randomBytes(6).toString('hex')}`;
                const agora = new Date().toISOString();
                const frames = pedido.interval.endFrame - pedido.interval.startFrame;
                const saidaHash = crypto
                    .createHash('sha256')
                    .update(`${midia.hash}:${pedido.operation}:${pedido.model}:${pedido.version}:${frames}`)
                    .digest('hex');

                /** @type {import('../studio/instrumentos/processador.js').EstadoJob} */
                const estado = {
                    jobId,
                    status: 'completed',
                    progress: 1,
                    error: null,
                    createdAt: agora,
                    updatedAt: agora,
                };
                /** @type {import('../studio/instrumentos/processador.js').ResultadoJob} */
                const resultado = {
                    jobId,
                    mediaId: pedido.mediaId,
                    operation: pedido.operation,
                    tool: pedido.tool,
                    model: pedido.model,
                    version: pedido.version,
                    protocolVersion: VERSAO_PROTOCOLO_PROCESSADOR,
                    outputs: [
                        {
                            id: 'saida_principal',
                            kind: pedido.operation === 'transcricao' ? 'notas' : 'audio-stub',
                            format: pedido.operation === 'transcricao' ? 'json-notas' : 'wav-pcm16',
                            sha256: saidaHash,
                            bytes: Math.max(64, frames * 4),
                            sampleRate: pedido.sampleRate,
                            channels: 2,
                            frames,
                        },
                    ],
                    metadata: {
                        sourceHash: midia.hash,
                        interval: pedido.interval,
                        note: 'Saída de validação do protocolo IN05a; nenhum backend neural completo anunciado.',
                    },
                };
                jobs.set(jobId, { estado, pedido, resultado });
                enviarJson(res, 201, { jobId, status: estado.status }, origin);
                return;
            }

            // GET /v1/jobs/:jobId
            const matchJob = pathname.match(/^\/v1\/jobs\/([A-Za-z0-9._:-]+)$/);
            if (req.method === 'GET' && matchJob) {
                const entrada = jobs.get(matchJob[1]);
                if (!entrada) {
                    throw new ErroProcessador(CODIGOS_PROCESSADOR.JOB_NAO_ENCONTRADO, 'Job não encontrado.', { statusHttp: 404 });
                }
                enviarJson(res, 200, entrada.estado, origin);
                return;
            }

            // POST /v1/jobs/:jobId/cancelar
            const matchCancelar = pathname.match(/^\/v1\/jobs\/([A-Za-z0-9._:-]+)\/cancelar$/);
            if (req.method === 'POST' && matchCancelar) {
                const entrada = jobs.get(matchCancelar[1]);
                if (!entrada) {
                    throw new ErroProcessador(CODIGOS_PROCESSADOR.JOB_NAO_ENCONTRADO, 'Job não encontrado.', { statusHttp: 404 });
                }
                if (entrada.estado.status === 'queued' || entrada.estado.status === 'running') {
                    entrada.estado.status = 'cancelled';
                    entrada.estado.updatedAt = new Date().toISOString();
                }
                enviarJson(res, 200, entrada.estado, origin);
                return;
            }

            // GET /v1/jobs/:jobId/resultado
            const matchResultado = pathname.match(/^\/v1\/jobs\/([A-Za-z0-9._:-]+)\/resultado$/);
            if (req.method === 'GET' && matchResultado) {
                const entrada = jobs.get(matchResultado[1]);
                if (!entrada) {
                    throw new ErroProcessador(CODIGOS_PROCESSADOR.JOB_NAO_ENCONTRADO, 'Job não encontrado.', { statusHttp: 404 });
                }
                if (entrada.estado.status !== 'completed' || !entrada.resultado) {
                    throw new ErroProcessador(
                        CODIGOS_PROCESSADOR.JOB_NAO_CONCLUIDO,
                        `Job em estado ${entrada.estado.status}.`,
                        { statusHttp: 409 }
                    );
                }
                enviarJson(res, 200, entrada.resultado, origin);
                return;
            }

            enviarJson(res, 404, { codigo: 'ROTA_NAO_ENCONTRADA', mensagem: 'Rota não encontrada.' }, origin);
        } catch (erro) {
            if (erro instanceof ErroProcessador) {
                enviarJson(
                    res,
                    erro.statusHttp ?? 400,
                    { codigo: erro.codigo, mensagem: erro.message, detalhes: erro.detalhes },
                    origin
                );
                return;
            }
            enviarJson(
                res,
                500,
                { codigo: 'ERRO_INTERNO', mensagem: erro instanceof Error ? erro.message : 'Erro interno.' },
                origin
            );
        }
    });

    const portaSolicitada = opcoes.porta ?? 0;
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(portaSolicitada, host, () => resolve(undefined));
    });

    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : portaSolicitada;
    const baseUrl = `http://${host === '::1' ? '[::1]' : host}:${port}`;

    return {
        server,
        host,
        port,
        baseUrl,
        token,
        diretorioDados,
        async fechar() {
            for (const sessao of uploadsAtivos.values()) {
                try {
                    await sessao.fileHandle.close();
                    await fsp.rm(sessao.caminhoTemp, { force: true });
                } catch {}
            }
            uploadsAtivos.clear();
            await new Promise((resolve) => server.close(() => resolve(undefined)));
        },
    };
}

// ---------------------------------------------------------------------------
// Execução direta via CLI
// ---------------------------------------------------------------------------

async function executarCli() {
    const args = process.argv.slice(2);
    /** @type {Record<string, string>} */
    const flags = {};
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a.startsWith('--') && i + 1 < args.length) {
            flags[a.slice(2)] = args[++i];
        }
    }

    const diretorioDados = flags.dados ? path.resolve(flags.dados) : diretorioDadosPadrao();
    const diretorioRepo = flags.repo ? path.resolve(flags.repo) : DIRETORIO_REPO_PADRAO;

    if (args[0] === 'verificar') {
        const estado = await verificarInstalacaoLocal({ diretorioDados });
        process.stdout.write(`${JSON.stringify(estado, null, 2)}\n`);
        process.exitCode = estado.instalado ? 0 : 1;
        return;
    }

    const porta = flags.porta !== undefined ? Number(flags.porta) : 0;
    const origens = flags.origem ? flags.origem.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const instancia = await iniciarServidorProcessador({
        porta,
        token: flags.token,
        diretorioDados,
        diretorioRepo,
        origensPermitidas: origens,
    });

    process.stdout.write(`${JSON.stringify({
        status: 'pronto',
        baseUrl: instancia.baseUrl,
        token: instancia.token,
        diretorioDados: instancia.diretorioDados,
        protocolVersion: VERSAO_PROTOCOLO_PROCESSADOR,
    })}\n`);

    const encerrar = async () => {
        await instancia.fechar();
        process.exit(0);
    };
    process.once('SIGINT', encerrar);
    process.once('SIGTERM', encerrar);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    executarCli().catch((erro) => {
        process.stderr.write(`Erro no processador de instrumentos: ${erro instanceof Error ? erro.message : String(erro)}\n`);
        process.exit(1);
    });
}
