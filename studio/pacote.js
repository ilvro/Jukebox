// @ts-check
// Adaptador sob demanda de exportação e importação defensiva de pacotes `.jukebox-studio`.
// Nunca importado no boot; carregado por `import('./pacote.js')` apenas quando acionado.

import { DISPONIBILIDADE_FONTE, clonarProjeto } from './projeto.mjs';
import { calcularSha256Bytes, normalizarMimeAudio } from './midias.js';
import { CODIGOS_ERRO_REPOSITORIO, ehErroQuota } from './repositorio.js';
import { MIME_WAV, lerCabecalhoWav, validarManifesto } from './publicacao.js';
import { CODIGOS_ZIP, ErroZip, criarZip, extrairEntradaZip, inspecionarZip } from './zip.mjs';
import {
    CAMINHO_MANIFESTO,
    CAMINHO_PROJETO,
    CODIGOS_PACOTE,
    MIME_PACOTE_STUDIO,
    calcularLimitesImportacao,
    caminhoDerivadoNoPacote,
    caminhoMidiaNoPacote,
    caminhoPublicacaoNoPacote,
    construirManifestoPacote,
    ehDerivadoNaoReconstruivel,
    prepararDocumentoParaPacote,
    sanitizarNomePacote,
    validarDocumentoDoPacote,
    validarManifestoPacote,
    verificarReferenciasPacote,
} from './pacote.mjs';

export { CODIGOS_PACOTE, MIME_PACOTE_STUDIO };

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** @typedef {'recusar' | 'copia' | 'substituir'} EstrategiaConflitoPacote */
/**
 * @typedef {{
 *   ok: false, codigo: import('./pacote.mjs').CodigoPacote, mensagem: string, detalheZip?: string,
 *   projetoExistente?: { id: string, name: string, revision: number, updatedAt: string },
 *   problemas?: import('./validacao.mjs').ProblemaValidacao[],
 * }} FalhaPacote
 */

/** @param {import('./pacote.mjs').CodigoPacote} codigo @param {string} mensagem @param {Partial<FalhaPacote>} [extra] @returns {FalhaPacote} */
const falha = (codigo, mensagem, extra = {}) => ({ ok: false, codigo, mensagem, ...extra });

/** @param {unknown} erro @param {{ entrada?: boolean, total?: boolean }} [quotaReduziu] @returns {FalhaPacote} */
function traduzirErro(erro, quotaReduziu = {}) {
    if (erro instanceof ErroZip) {
        if (erro.codigo === CODIGOS_ZIP.ABORTADO) return falha(CODIGOS_PACOTE.ABORTADO, erro.message, { detalheZip: erro.codigo });
        if (erro.codigo === CODIGOS_ZIP.LIMITE_ENTRADAS_EXCEDIDO || erro.codigo === CODIGOS_ZIP.LIMITE_ENTRADA_EXCEDIDO || erro.codigo === CODIGOS_ZIP.LIMITE_TOTAL_EXCEDIDO) {
            const porQuota = (erro.codigo === CODIGOS_ZIP.LIMITE_TOTAL_EXCEDIDO && quotaReduziu.total)
                || (erro.codigo === CODIGOS_ZIP.LIMITE_ENTRADA_EXCEDIDO && quotaReduziu.entrada);
            return falha(porQuota ? CODIGOS_PACOTE.QUOTA_INSUFICIENTE : CODIGOS_PACOTE.LIMITE_EXCEDIDO, erro.message, { detalheZip: erro.codigo });
        }
        return falha(CODIGOS_PACOTE.PACOTE_INVALIDO, erro.message, { detalheZip: erro.codigo });
    }
    const e = /** @type {{ codigo?: string, name?: string, message?: string }} */ (erro ?? {});
    if (e.codigo === CODIGOS_ERRO_REPOSITORIO.ABORTADO || e.name === 'AbortError') return falha(CODIGOS_PACOTE.ABORTADO, 'Operação de pacote cancelada.');
    if (ehErroQuota(erro)) return falha(CODIGOS_PACOTE.QUOTA_INSUFICIENTE, 'Espaço de armazenamento esgotado durante a importação.');
    return falha(CODIGOS_PACOTE.FALHA_REPOSITORIO, e.message ?? 'Falha ao acessar o repositório durante operação de pacote.');
}

/**
 * Exporta um projeto do Studio como pacote portátil `.jukebox-studio` (ZIP STORE + manifesto v1).
 * Exclui PCM temporário, picos e histórico; publicações só entram se `incluirPublicacoes: true`.
 * @param {{
 *   repositorio: ReturnType<typeof import('./repositorio.js').criarRepositorioStudio>,
 *   projectId: string,
 *   projeto?: import('./projeto.mjs').ProjetoStudioV1 | null,
 *   registroMidias?: ReturnType<typeof import('./midias.js').criarRegistroMidias> | null,
 *   incluirPublicacoes?: boolean,
 *   publicacoesIds?: Iterable<string> | null,
 *   agora?: () => string,
 *   signal?: AbortSignal,
 * }} opcoes
 */
export async function exportarPacoteProjeto(opcoes) {
    const { repositorio, projectId, signal } = opcoes;
    if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Exportação cancelada.');
    const registroMidias = opcoes.registroMidias ?? null;
    const agora = typeof opcoes.agora === 'function' ? opcoes.agora : () => new Date().toISOString();

    try {
        let projetoBase = opcoes.projeto ?? null;
        if (!projetoBase) {
            const aberto = await repositorio.abrir(projectId);
            if (!aberto) return falha(CODIGOS_PACOTE.PROJETO_AUSENTE, `Projeto "${projectId}" não encontrado no repositório.`);
            projetoBase = aberto.projeto;
        }
        if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Exportação cancelada.');

        const documento = prepararDocumentoParaPacote(projetoBase);
        const bytesProjeto = encoder.encode(JSON.stringify(documento, null, 2));
        const shaProjeto = await calcularSha256Bytes(bytesProjeto, { signal });

        /** @type {import('./zip.mjs').EntradaZipEscrita[]} */
        const entradasZip = [];
        /** @type {Record<string, string>} */
        const checksums = { [CAMINHO_PROJETO]: shaProjeto };
        /** @type {import('./pacote.mjs').ItemMidiaManifesto[]} */
        const midiasManifesto = [];
        /** @type {Set<string>} */
        const hashesVistos = new Set();

        for (const fonte of documento.sources) {
            if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Exportação cancelada.');
            const hashNorm = fonte.hash.trim().toLowerCase();
            if (hashesVistos.has(hashNorm)) continue;
            hashesVistos.add(hashNorm);

            let blob = registroMidias?.obterPorHash?.(fonte.hash)?.blob ?? null;
            let nomeMidia = fonte.name;
            let mimeMidia = fonte.mimeType;
            if (!blob) {
                const noBanco = await repositorio.obterMidia(fonte.hash);
                if (noBanco?.blob) { blob = noBanco.blob; nomeMidia = noBanco.nome || nomeMidia; mimeMidia = noBanco.mimeType || mimeMidia; }
            }
            if (!blob) {
                if (fonte.availability === DISPONIBILIDADE_FONTE.PENDENTE) continue;
                return falha(CODIGOS_PACOTE.MIDIA_AUSENTE, `Mídia "${fonte.name}" (hash ${hashNorm.slice(0, 12)}…) indisponível para exportação.`);
            }

            const bytesMidia = new Uint8Array(await blob.arrayBuffer());
            const hashReal = await calcularSha256Bytes(bytesMidia, { signal });
            if (hashReal !== hashNorm) {
                return falha(CODIGOS_PACOTE.MIDIA_HASH_DIVERGENTE, `Mídia "${fonte.name}" tem hash divergente no repositório.`);
            }

            const mimeReal = normalizarMimeAudio({ mimeDeclarado: mimeMidia, nome: nomeMidia, bytes: bytesMidia });
            const caminho = caminhoMidiaNoPacote(hashNorm, mimeReal, nomeMidia);
            entradasZip.push({ caminho, dados: bytesMidia });
            checksums[caminho] = hashReal;
            midiasManifesto.push({ hash: hashReal, caminho, nome: nomeMidia, mimeType: mimeReal, byteLength: bytesMidia.byteLength });
        }

        /** @type {import('./pacote.mjs').ItemDerivadoManifesto[]} */
        const derivadosManifesto = [];
        for (const der of await repositorio.listarDerivados()) {
            if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Exportação cancelada.');
            if (!ehDerivadoNaoReconstruivel(/** @type {any} */ (der))) continue;
            if (!hashesVistos.has(String(der.hash || '').trim().toLowerCase())) continue;
            const bytesDer = encoder.encode(JSON.stringify(der));
            const shaDer = await calcularSha256Bytes(bytesDer, { signal });
            const caminho = caminhoDerivadoNoPacote(der.key);
            entradasZip.push({ caminho, dados: bytesDer });
            checksums[caminho] = shaDer;
            derivadosManifesto.push({
                key: der.key, hash: der.hash.trim().toLowerCase(),
                kind: typeof der.kind === 'string' ? der.kind : 'nao-reconstruivel',
                caminho, sha256: shaDer, byteLength: bytesDer.byteLength,
            });
        }

        /** @type {import('./pacote.mjs').ItemPublicacaoManifesto[]} */
        const publicacoesManifesto = [];
        if (opcoes.incluirPublicacoes === true) {
            const filtroIds = opcoes.publicacoesIds ? new Set(opcoes.publicacoesIds) : null;
            for (const pub of await repositorio.listarPublicacoes()) {
                if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Exportação cancelada.');
                if (pub.tipo !== 'versao' || !pub.manifesto || pub.projectId !== documento.id) continue;
                const pubId = pub.publicacaoId ?? String(pub.manifesto.publicacaoId ?? '');
                if (filtroIds && !filtroIds.has(pubId) && !filtroIds.has(pub.id)) continue;
                const valPub = validarManifesto(pub.manifesto);
                if (!valPub.ok || !(pub.blob instanceof Blob)) continue;

                const bytesPub = new Uint8Array(await pub.blob.arrayBuffer());
                const hashPub = await calcularSha256Bytes(bytesPub, { signal });
                if (hashPub !== valPub.manifesto.hash) {
                    return falha(CODIGOS_PACOTE.PUBLICACAO_HASH_DIVERGENTE, `Publicação "${pubId}" v${valPub.manifesto.versao} está corrompida.`);
                }
                const caminho = caminhoPublicacaoNoPacote(pubId, valPub.manifesto.versao);
                entradasZip.push({ caminho, dados: bytesPub });
                checksums[caminho] = hashPub;
                publicacoesManifesto.push({
                    id: pubId, versao: valPub.manifesto.versao, hash: hashPub, caminho,
                    byteLength: bytesPub.byteLength,
                    manifesto: /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (valPub.manifesto)),
                });
            }
        }

        const criadoEm = agora();
        const manifesto = construirManifestoPacote({
            projeto: documento, midias: midiasManifesto,
            derivadosNaoReconstruiveis: derivadosManifesto, publicacoes: publicacoesManifesto,
            checksums, criadoEm,
        });
        const dataPacote = new Date(criadoEm);
        const dataValida = Number.isNaN(dataPacote.getTime()) ? undefined : dataPacote;
        const bytes = criarZip([
            { caminho: CAMINHO_MANIFESTO, dados: encoder.encode(JSON.stringify(manifesto, null, 2)), data: dataValida },
            { caminho: CAMINHO_PROJETO, dados: bytesProjeto, data: dataValida },
            ...entradasZip.map((e) => ({ ...e, data: dataValida })),
        ]);

        return {
            ok: /** @type {const} */ (true),
            bytes,
            nomeArquivo: sanitizarNomePacote(documento.name || documento.id),
            manifesto,
            resumo: {
                projectId: documento.id, projectName: documento.name, projectRevision: documento.revision,
                totalMidias: midiasManifesto.length, totalDerivados: derivadosManifesto.length,
                totalPublicacoes: publicacoesManifesto.length, totalBytes: bytes.byteLength,
            },
        };
    } catch (erro) {
        return traduzirErro(erro);
    }
}

/**
 * Importa um pacote `.jukebox-studio` defensivamente: valida tudo em estágio antes de gravar no repositório.
 * Nunca cria projeto parcial em falha/cancelamento e nunca sobrescreve projeto existente por ID sem confirmação.
 * @param {{
 *   bytes: Uint8Array | ArrayBuffer,
 *   repositorio: ReturnType<typeof import('./repositorio.js').criarRepositorioStudio>,
 *   registroMidias?: ReturnType<typeof import('./midias.js').criarRegistroMidias> | null,
 *   estrategiaConflito?: EstrategiaConflitoPacote,
 *   quotaDisponivelBytes?: number | null,
 *   limiteEntradas?: number,
 *   limiteBytesEntrada?: number,
 *   limiteBytesTotal?: number,
 *   gerarId?: (prefixo?: string) => string,
 *   agora?: () => string,
 *   signal?: AbortSignal,
 * }} opcoes
 */
export async function importarPacoteProjeto(opcoes) {
    const { repositorio, signal } = opcoes;
    if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Importação cancelada.');

    const registroMidias = opcoes.registroMidias ?? null;
    const estrategia = opcoes.estrategiaConflito ?? 'recusar';
    if (estrategia !== 'recusar' && estrategia !== 'copia' && estrategia !== 'substituir') {
        return falha(CODIGOS_PACOTE.PACOTE_INVALIDO, `Estratégia de conflito inválida: "${String(estrategia)}".`);
    }

    const limitesSemQuota = calcularLimitesImportacao({
        limiteEntradas: opcoes.limiteEntradas,
        limiteBytesEntrada: opcoes.limiteBytesEntrada,
        limiteBytesTotal: opcoes.limiteBytesTotal,
    });
    const limites = calcularLimitesImportacao(opcoes);
    if (!limites.ok) return falha(limites.codigo, limites.mensagem);
    const quotaReduziu = {
        entrada: limitesSemQuota.ok && limites.limiteBytesEntrada < limitesSemQuota.limiteBytesEntrada,
        total: limitesSemQuota.ok && limites.limiteBytesTotal < limitesSemQuota.limiteBytesTotal,
    };

    const bytesZip = opcoes.bytes instanceof Uint8Array
        ? opcoes.bytes : (opcoes.bytes instanceof ArrayBuffer ? new Uint8Array(opcoes.bytes) : null);
    if (!bytesZip) return falha(CODIGOS_PACOTE.PACOTE_INVALIDO, 'Entrada de pacote deve ser Uint8Array ou ArrayBuffer.');

    try {
        // Estágio 1: validação estrutural e de tetos no Central Directory / LFH antes de extrair
        const indice = inspecionarZip(bytesZip, limites);
        if (!indice.porCaminho.has(CAMINHO_MANIFESTO)) return falha(CODIGOS_PACOTE.MANIFESTO_AUSENTE, 'manifest.json ausente no pacote.');
        if (!indice.porCaminho.has(CAMINHO_PROJETO)) return falha(CODIGOS_PACOTE.PROJETO_AUSENTE, 'projeto.json ausente no pacote.');

        let bytesExtraidos = 0;
        /** @param {string} caminho */
        const extrair = async (caminho) => {
            const ent = indice.porCaminho.get(caminho);
            if (!ent) throw new ErroZip(CODIGOS_ZIP.ZIP_INVALIDO, `Entrada ausente no ZIP: "${caminho}".`, { caminho });
            const dados = await extrairEntradaZip(bytesZip, ent, {
                limiteBytesEntrada: limites.limiteBytesEntrada,
                limiteBytesRestantes: Math.max(0, limites.limiteBytesTotal - bytesExtraidos),
                signal,
            });
            bytesExtraidos += dados.byteLength;
            return dados;
        };

        // Estágio 2: manifesto, referências e documento privado
        const bytesManifesto = await extrair(CAMINHO_MANIFESTO);
        /** @type {unknown} */
        let manifestoBruto;
        try { manifestoBruto = JSON.parse(decoder.decode(bytesManifesto)); } catch {
            return falha(CODIGOS_PACOTE.MANIFESTO_INVALIDO, 'manifest.json não contém JSON UTF-8 válido.');
        }
        const valMan = validarManifestoPacote(manifestoBruto);
        if (!valMan.ok) return falha(valMan.codigo, valMan.mensagem);
        const { manifesto } = valMan;

        const refInicial = verificarReferenciasPacote({ manifesto, caminhosNoZip: indice.porCaminho.keys() });
        if (!refInicial.ok) return falha(refInicial.codigo, refInicial.mensagem);

        const bytesProjeto = await extrair(CAMINHO_PROJETO);
        if (manifesto.checksums?.[CAMINHO_PROJETO]) {
            if (await calcularSha256Bytes(bytesProjeto, { signal }) !== manifesto.checksums[CAMINHO_PROJETO]) {
                return falha(CODIGOS_PACOTE.PROJETO_INVALIDO, 'Checksum SHA-256 de projeto.json diverge do manifesto.');
            }
        }
        const valDoc = validarDocumentoDoPacote(bytesProjeto);
        if (!valDoc.ok) return falha(valDoc.codigo, valDoc.mensagem, { problemas: valDoc.problemas });
        const documento = valDoc.documento;

        const refDoc = verificarReferenciasPacote({ manifesto, caminhosNoZip: indice.porCaminho.keys(), projeto: documento });
        if (!refDoc.ok) return falha(refDoc.codigo, refDoc.mensagem);

        // Estágio 3: proteção contra sobrescrita por ID antes de qualquer escrita
        const existente = await repositorio.abrir(documento.id);
        if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Importação cancelada.');
        if (existente && estrategia === 'recusar') {
            return falha(
                CODIGOS_PACOTE.PROJETO_JA_EXISTE,
                `Já existe um projeto com ID "${documento.id}" ("${existente.ponteiro.name}", rev. ${existente.ponteiro.revision}). Escolha importar como cópia ou confirmar substituição.`,
                { projetoExistente: { id: existente.ponteiro.id, name: existente.ponteiro.name, revision: existente.ponteiro.revision, updatedAt: existente.ponteiro.updatedAt } }
            );
        }

        // Estágio 4: extrair e verificar integridade de mídias, derivados não reconstruíveis e publicações
        /** @type {Array<{ hash: string, nome: string, mimeType: string, blob: Blob, tamanhoBytes: number }>} */
        const midiasEstagio = [];
        for (const item of manifesto.midias) {
            if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Importação cancelada.');
            const dados = await extrair(item.caminho);
            if (dados.byteLength !== item.byteLength) return falha(CODIGOS_PACOTE.MIDIA_TAMANHO_DIVERGENTE, `Tamanho de "${item.caminho}" diverge do manifesto.`);
            const hashReal = await calcularSha256Bytes(dados, { signal });
            if (hashReal !== item.hash.toLowerCase() || (manifesto.checksums?.[item.caminho] && hashReal !== manifesto.checksums[item.caminho])) {
                return falha(CODIGOS_PACOTE.MIDIA_HASH_DIVERGENTE, `Hash SHA-256 de "${item.caminho}" diverge do manifesto.`);
            }
            const mimeReal = normalizarMimeAudio({ mimeDeclarado: item.mimeType, nome: item.nome, bytes: dados });
            midiasEstagio.push({ hash: hashReal, nome: item.nome, mimeType: mimeReal, blob: new Blob([/** @type {BlobPart} */ (dados)], { type: mimeReal }), tamanhoBytes: dados.byteLength });
        }

        /** @type {import('./repositorio.js').RegistroDerivadoRepositorio[]} */
        const derivadosEstagio = [];
        for (const item of manifesto.derivadosNaoReconstruiveis) {
            if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Importação cancelada.');
            const dados = await extrair(item.caminho);
            if (dados.byteLength !== item.byteLength || await calcularSha256Bytes(dados, { signal }) !== item.sha256) {
                return falha(CODIGOS_PACOTE.DERIVADO_HASH_DIVERGENTE, `Integridade do derivado "${item.key}" falhou.`);
            }
            /** @type {unknown} */
            let parsed;
            try { parsed = JSON.parse(decoder.decode(dados)); } catch { return falha(CODIGOS_PACOTE.PACOTE_INVALIDO, `Derivado "${item.key}" inválido.`); }
            if (!parsed || typeof parsed !== 'object') return falha(CODIGOS_PACOTE.PACOTE_INVALIDO, `Derivado "${item.key}" inválido.`);
            derivadosEstagio.push(/** @type {import('./repositorio.js').RegistroDerivadoRepositorio} */ (parsed));
        }

        /** @type {Array<{ idVersao: string, manifesto: import('./publicacao.js').ManifestoPublicacao, blob: Blob }>} */
        const publicacoesEstagio = [];
        for (const item of manifesto.publicacoes) {
            if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Importação cancelada.');
            const valPub = validarManifesto(item.manifesto);
            if (!valPub.ok) return falha(CODIGOS_PACOTE.PUBLICACAO_MANIFESTO_INVALIDO, `Manifesto da publicação "${item.id}" inválido.`);
            const dados = await extrair(item.caminho);
            if (dados.byteLength !== item.byteLength || dados.byteLength !== valPub.manifesto.bytes) {
                return falha(CODIGOS_PACOTE.PUBLICACAO_HASH_DIVERGENTE, `Tamanho da publicação "${item.id}" diverge do manifesto.`);
            }
            if (!lerCabecalhoWav(dados).ok) return falha(CODIGOS_PACOTE.PUBLICACAO_MANIFESTO_INVALIDO, `WAV da publicação "${item.id}" inválido.`);
            const hashReal = await calcularSha256Bytes(dados, { signal });
            if (hashReal !== item.hash || hashReal !== valPub.manifesto.hash) {
                return falha(CODIGOS_PACOTE.PUBLICACAO_HASH_DIVERGENTE, `Hash da publicação "${item.id}" diverge do manifesto.`);
            }
            publicacoesEstagio.push({
                idVersao: `${valPub.manifesto.publicacaoId}@v${valPub.manifesto.versao}`,
                manifesto: valPub.manifesto,
                blob: new Blob([/** @type {BlobPart} */ (dados)], { type: MIME_WAV }),
            });
        }

        if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Importação cancelada.');

        // Estágio 5: ativar no repositório somente após 100% validado
        const projetoFinal = clonarProjeto(documento);
        const hashesNoEstagio = new Set(midiasEstagio.map((m) => m.hash));
        for (const fonte of projetoFinal.sources) {
            if (hashesNoEstagio.has(fonte.hash.trim().toLowerCase())) fonte.availability = DISPONIBILIDADE_FONTE.DISPONIVEL;
        }

        let revisaoEsperada = 0;
        /** @type {'novo' | 'copia' | 'substituir'} */
        let estrategiaAplicada = 'novo';
        if (!existente) {
            projetoFinal.revision = 0;
        } else if (estrategia === 'copia') {
            estrategiaAplicada = 'copia';
            const gerar = typeof opcoes.gerarId === 'function' ? opcoes.gerarId : (/** @type {string} */ p = 'prj') => `${p}-${globalThis.crypto.randomUUID()}`;
            let novoId = gerar('prj');
            for (let t = 0; (novoId === documento.id || Boolean(await repositorio.abrir(novoId))) && t < 16; t += 1) novoId = gerar('prj');
            projetoFinal.id = novoId;
            projetoFinal.revision = 0;
        } else {
            estrategiaAplicada = 'substituir';
            revisaoEsperada = existente.ponteiro.revision;
            projetoFinal.revision = revisaoEsperada;
        }

        /** @type {Map<string, import('./repositorio.js').EntradaBlobPorHash>} */
        const blobsPorHash = new Map();
        for (const m of midiasEstagio) {
            if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Importação cancelada.');
            const salva = (await repositorio.obterMidia(m.hash)) ?? await repositorio.salvarMidia(m, { signal });
            blobsPorHash.set(m.hash, salva);
            registroMidias?.hidratarMidiaPersistida?.(salva);
        }
        for (const der of derivadosEstagio) {
            if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Importação cancelada.');
            await repositorio.salvarDerivado(der, { signal });
        }
        let publicacoesImportadas = 0;
        for (const pub of publicacoesEstagio) {
            if (signal?.aborted) return falha(CODIGOS_PACOTE.ABORTADO, 'Importação cancelada.');
            try {
                await repositorio.criarPublicacaoImutavel({
                    id: pub.idVersao, projectId: pub.manifesto.projectId, projectRevision: pub.manifesto.projectRevision,
                    hash: pub.manifesto.hash, formato: 'wav', mimeType: MIME_WAV, blob: pub.blob,
                    manifesto: /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (pub.manifesto)),
                    tipo: 'versao', publicacaoId: pub.manifesto.publicacaoId, versao: pub.manifesto.versao,
                }, { signal });
                publicacoesImportadas += 1;
            } catch (erro) {
                if (/** @type {any} */ (erro)?.codigo !== CODIGOS_ERRO_REPOSITORIO.REGISTRO_EXISTENTE) throw erro;
            }
        }

        const salvo = await repositorio.salvar(projetoFinal, revisaoEsperada, { blobsPorHash, registroMidias, signal });
        return {
            ok: /** @type {const} */ (true),
            projeto: salvo.projeto, revisao: salvo.revisao, ponteiro: salvo.ponteiro,
            estrategiaAplicada, conflitoResolvido: Boolean(existente),
            midiasImportadas: midiasEstagio.length, derivadosImportados: derivadosEstagio.length,
            publicacoesImportadas, manifesto,
        };
    } catch (erro) {
        return traduzirErro(erro, quotaReduziu);
    }
}
