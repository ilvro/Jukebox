// @ts-check
// Máquina de estados e validações puras de ciclo de vida do processador local de instrumentos (IN05b).
// Domínio puro: sem I/O, sem acesso a filesystem, sem rede e sem dependências externas.

export const VERSAO_MANIFESTO_INSTALADOR = 1;

/**
 * Apenas ambientes efetivamente testados são declarados como suportados.
 * Nunca expandir esta lista sem evidência de teste no ambiente correspondente.
 */
export const AMBIENTES_SUPORTADOS = Object.freeze(['linux-x64-cpu']);

export const ESTADOS_INSTALACAO = Object.freeze([
    'nao-instalado',
    'instalando',
    'instalado',
    'atualizando',
    'rollback',
    'corrompido',
    'removendo',
]);

export const CODIGOS_INSTALADOR = Object.freeze({
    CAMINHO_INVALIDO: 'CAMINHO_INVALIDO',
    CAMINHO_PROIBIDO_NO_REPO: 'CAMINHO_PROIBIDO_NO_REPO',
    SOBREPOSICAO_PUBLICACOES: 'SOBREPOSICAO_PUBLICACOES',
    MANIFESTO_INVALIDO: 'MANIFESTO_INVALIDO',
    VERSAO_INVALIDA: 'VERSAO_INVALIDA',
    AMBIENTE_NAO_SUPORTADO: 'AMBIENTE_NAO_SUPORTADO',
    AMBIENTE_DIVERGENTE: 'AMBIENTE_DIVERGENTE',
    HASH_INVALIDO: 'HASH_INVALIDO',
    HASH_DIVERGENTE: 'HASH_DIVERGENTE',
    TAMANHO_DIVERGENTE: 'TAMANHO_DIVERGENTE',
    ARTEFATO_AUSENTE: 'ARTEFATO_AUSENTE',
    CONSENTIMENTO_AUSENTE: 'CONSENTIMENTO_AUSENTE',
    CONSENTIMENTO_DIVERGENTE: 'CONSENTIMENTO_DIVERGENTE',
    INSTALACAO_ATUAL_INVALIDA: 'INSTALACAO_ATUAL_INVALIDA',
    VERSAO_JA_INSTALADA: 'VERSAO_JA_INSTALADA',
    TRANSICAO_INVALIDA: 'TRANSICAO_INVALIDA',
});

const REGEX_SHA256 = /^[0-9a-f]{64}$/;
const REGEX_VERSAO_FIXADA = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REGEX_ID_SIMPLES = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * @typedef {Object} ErroInstalador
 * @property {string} codigo
 * @property {string} caminho
 * @property {string} mensagem
 */

/**
 * @typedef {Object} ArtefatoManifesto
 * @property {string} id
 * @property {string} version
 * @property {string} sha256
 * @property {string} relativePath
 * @property {number} bytes
 * @property {string} [operation]
 * @property {string[]} [targets]
 */

/**
 * @typedef {Object} ManifestoProcessador
 * @property {number} schemaVersion
 * @property {string} version
 * @property {string} environment
 * @property {boolean} offlineCapable
 * @property {ArtefatoManifesto} runtime
 * @property {ArtefatoManifesto[]} models
 */

/**
 * @typedef {Object} ConsentimentoInstalacao
 * @property {boolean} accepted
 * @property {string} confirmedVersion
 * @property {string} acceptedAt
 * @property {number} [acceptedBytes]
 */

/**
 * @typedef {Object} RegistroInstalacaoAtual
 * @property {string} version
 * @property {string} environment
 * @property {string} status
 * @property {string} installedAt
 * @property {ManifestoProcessador} manifesto
 */

/**
 * @typedef {Object} EntradaInventarioArquivo
 * @property {boolean} exists
 * @property {string | null} [sha256]
 * @property {number} [bytes]
 */

/**
 * @param {unknown} valor
 * @returns {valor is Record<string, any>}
 */
function ehObjetoSimples(valor) {
    return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

/**
 * @param {unknown} hash
 * @returns {boolean}
 */
export function ehHashSha256Valido(hash) {
    return typeof hash === 'string' && REGEX_SHA256.test(hash);
}

/**
 * @param {unknown} versao
 * @returns {boolean}
 */
export function ehVersaoFixadaValida(versao) {
    return typeof versao === 'string' && REGEX_VERSAO_FIXADA.test(versao);
}

/**
 * Normaliza caminho absoluto (POSIX ou Windows) sem depender de `node:path`.
 * @param {string} caminho
 * @returns {string | null}
 */
export function normalizarCaminhoAbsoluto(caminho) {
    if (typeof caminho !== 'string') return null;
    const limpo = caminho.trim().replaceAll('\\', '/');
    if (!limpo) return null;

    let prefixo = '';
    let resto = '';
    if (limpo.startsWith('/')) {
        prefixo = '/';
        resto = limpo.slice(1);
    } else if (/^[A-Za-z]:\//.test(limpo)) {
        prefixo = limpo.slice(0, 3).toUpperCase();
        resto = limpo.slice(3);
    } else {
        return null;
    }

    /** @type {string[]} */
    const pilha = [];
    for (const parte of resto.split('/')) {
        if (!parte || parte === '.') continue;
        if (parte === '..') {
            if (pilha.length > 0) pilha.pop();
            continue;
        }
        pilha.push(parte);
    }
    return prefixo + pilha.join('/');
}

/**
 * Verifica se `alvo` é igual ou descendente de `base` (ambos caminhos absolutos).
 * @param {string} alvo
 * @param {string} base
 * @returns {boolean}
 */
export function caminhoEstaDentro(alvo, base) {
    const normAlvo = normalizarCaminhoAbsoluto(alvo);
    const normBase = normalizarCaminhoAbsoluto(base);
    if (!normAlvo || !normBase) return false;
    if (normAlvo === normBase) return true;
    const baseComBarra = normBase.endsWith('/') ? normBase : `${normBase}/`;
    return normAlvo.startsWith(baseComBarra);
}

/**
 * Verifica se um caminho relativo dentro de um pacote/versão é seguro (sem path traversal).
 * @param {unknown} caminhoRelativo
 * @returns {boolean}
 */
export function ehCaminhoRelativoSeguro(caminhoRelativo) {
    if (typeof caminhoRelativo !== 'string') return false;
    const limpo = caminhoRelativo.trim();
    if (!limpo || limpo.startsWith('/') || limpo.startsWith('\\') || /^[A-Za-z]:/.test(limpo)) {
        return false;
    }
    const partes = limpo.replaceAll('\\', '/').split('/');
    for (const parte of partes) {
        if (!parte || parte === '.' || parte === '..') return false;
    }
    return true;
}

/**
 * Valida que o diretório de dados do processador é absoluto, fica fora da árvore do repositório
 * `Jukebox/` (para nunca entrar na cópia desktop da Mesa) e não se sobrepõe ao diretório de publicações.
 * @param {string} diretorioDados
 * @param {string} diretorioRepo
 * @param {string} [diretorioPublicacoes]
 * @returns {{ ok: boolean, erros: ErroInstalador[], normalizado: { dados: string | null, repo: string | null, publicacoes: string | null } }}
 */
export function validarDiretorioInstalacao(diretorioDados, diretorioRepo, diretorioPublicacoes) {
    /** @type {ErroInstalador[]} */
    const erros = [];
    const dadosNorm = normalizarCaminhoAbsoluto(diretorioDados);
    const repoNorm = normalizarCaminhoAbsoluto(diretorioRepo);
    const pubNorm = diretorioPublicacoes === undefined ? null : normalizarCaminhoAbsoluto(diretorioPublicacoes);

    if (!dadosNorm) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.CAMINHO_INVALIDO,
            caminho: 'diretorioDados',
            mensagem: 'Diretório de dados do processador deve ser um caminho absoluto válido.',
        });
    }
    if (!repoNorm) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.CAMINHO_INVALIDO,
            caminho: 'diretorioRepo',
            mensagem: 'Diretório do repositório Jukebox deve ser um caminho absoluto válido.',
        });
    }
    if (diretorioPublicacoes !== undefined && !pubNorm) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.CAMINHO_INVALIDO,
            caminho: 'diretorioPublicacoes',
            mensagem: 'Diretório de publicações deve ser um caminho absoluto válido.',
        });
    }

    if (dadosNorm && repoNorm) {
        if (caminhoEstaDentro(dadosNorm, repoNorm) || caminhoEstaDentro(repoNorm, dadosNorm)) {
            erros.push({
                codigo: CODIGOS_INSTALADOR.CAMINHO_PROIBIDO_NO_REPO,
                caminho: 'diretorioDados',
                mensagem: 'Diretório do processador não pode ficar dentro (nem conter) a árvore de Jukebox/.',
            });
        }
    }

    if (dadosNorm && pubNorm) {
        if (caminhoEstaDentro(dadosNorm, pubNorm) || caminhoEstaDentro(pubNorm, dadosNorm)) {
            erros.push({
                codigo: CODIGOS_INSTALADOR.SOBREPOSICAO_PUBLICACOES,
                caminho: 'diretorioPublicacoes',
                mensagem: 'Diretório do processador e diretório de publicações devem ser estritamente separados.',
            });
        }
    }

    return {
        ok: erros.length === 0,
        erros,
        normalizado: { dados: dadosNorm, repo: repoNorm, publicacoes: pubNorm },
    };
}

/**
 * @param {unknown} artefato
 * @param {string} caminhoBase
 * @param {boolean} exigirOperacao
 * @param {ErroInstalador[]} erros
 */
function validarArtefato(artefato, caminhoBase, exigirOperacao, erros) {
    if (!ehObjetoSimples(artefato)) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.MANIFESTO_INVALIDO,
            caminho: caminhoBase,
            mensagem: 'Artefato do manifesto deve ser um objeto.',
        });
        return;
    }
    if (typeof artefato.id !== 'string' || !REGEX_ID_SIMPLES.test(artefato.id)) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.MANIFESTO_INVALIDO,
            caminho: `${caminhoBase}.id`,
            mensagem: 'ID do artefato inválido.',
        });
    }
    if (!ehVersaoFixadaValida(artefato.version)) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.VERSAO_INVALIDA,
            caminho: `${caminhoBase}.version`,
            mensagem: 'Versão do artefato deve ser fixada (ex.: 1.0.0).',
        });
    }
    if (!ehHashSha256Valido(artefato.sha256)) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.HASH_INVALIDO,
            caminho: `${caminhoBase}.sha256`,
            mensagem: 'Hash SHA-256 obrigatório (64 caracteres hexadecimais minúsculos).',
        });
    }
    if (!ehCaminhoRelativoSeguro(artefato.relativePath)) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.CAMINHO_INVALIDO,
            caminho: `${caminhoBase}.relativePath`,
            mensagem: 'Caminho relativo do artefato inválido ou inseguro.',
        });
    }
    if (!Number.isSafeInteger(artefato.bytes) || artefato.bytes <= 0) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.MANIFESTO_INVALIDO,
            caminho: `${caminhoBase}.bytes`,
            mensagem: 'Tamanho em bytes do artefato deve ser inteiro positivo.',
        });
    }
    if (exigirOperacao && (typeof artefato.operation !== 'string' || !REGEX_ID_SIMPLES.test(artefato.operation))) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.MANIFESTO_INVALIDO,
            caminho: `${caminhoBase}.operation`,
            mensagem: 'Modelo deve declarar operação suportada.',
        });
    }
}

/**
 * Valida o manifesto de instalação/atualização do processador.
 * @param {unknown} manifesto
 * @param {{ ambientesSuportados?: readonly string[], ambienteAtual?: string }} [opcoes]
 * @returns {{ ok: boolean, erros: ErroInstalador[], totalBytes: number }}
 */
export function validarManifesto(manifesto, opcoes = {}) {
    /** @type {ErroInstalador[]} */
    const erros = [];
    const ambientesSuportados = opcoes.ambientesSuportados ?? AMBIENTES_SUPORTADOS;

    if (!ehObjetoSimples(manifesto)) {
        return {
            ok: false,
            erros: [{
                codigo: CODIGOS_INSTALADOR.MANIFESTO_INVALIDO,
                caminho: 'manifesto',
                mensagem: 'Manifesto deve ser um objeto.',
            }],
            totalBytes: 0,
        };
    }

    if (manifesto.schemaVersion !== VERSAO_MANIFESTO_INSTALADOR) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.MANIFESTO_INVALIDO,
            caminho: 'manifesto.schemaVersion',
            mensagem: `Versão de esquema esperada: ${VERSAO_MANIFESTO_INSTALADOR}.`,
        });
    }

    if (!ehVersaoFixadaValida(manifesto.version)) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.VERSAO_INVALIDA,
            caminho: 'manifesto.version',
            mensagem: 'Versão do pacote deve ser fixada (semver sem faixa ou curinga).',
        });
    }

    if (typeof manifesto.environment !== 'string' || !ambientesSuportados.includes(manifesto.environment)) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.AMBIENTE_NAO_SUPORTADO,
            caminho: 'manifesto.environment',
            mensagem: `Ambiente não suportado ou não testado: ${String(manifesto.environment)}. Suportados: ${ambientesSuportados.join(', ')}.`,
        });
    } else if (opcoes.ambienteAtual && manifesto.environment !== opcoes.ambienteAtual) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.AMBIENTE_DIVERGENTE,
            caminho: 'manifesto.environment',
            mensagem: `Manifesto destinado a ${manifesto.environment}, mas ambiente atual é ${opcoes.ambienteAtual}.`,
        });
    }

    if (manifesto.offlineCapable !== true) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.MANIFESTO_INVALIDO,
            caminho: 'manifesto.offlineCapable',
            mensagem: 'Processador instalado deve declarar execução offline após instalação (`offlineCapable: true`).',
        });
    }

    validarArtefato(manifesto.runtime, 'manifesto.runtime', false, erros);

    let totalBytes = ehObjetoSimples(manifesto.runtime) && Number.isSafeInteger(manifesto.runtime.bytes)
        ? manifesto.runtime.bytes
        : 0;

    if (!Array.isArray(manifesto.models)) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.MANIFESTO_INVALIDO,
            caminho: 'manifesto.models',
            mensagem: 'Manifesto deve listar `models` como array.',
        });
    } else {
        /** @type {Set<string>} */
        const caminhosVistos = new Set();
        if (ehObjetoSimples(manifesto.runtime) && typeof manifesto.runtime.relativePath === 'string') {
            caminhosVistos.add(manifesto.runtime.relativePath);
        }
        manifesto.models.forEach((modelo, idx) => {
            validarArtefato(modelo, `manifesto.models[${idx}]`, true, erros);
            if (ehObjetoSimples(modelo)) {
                if (Number.isSafeInteger(modelo.bytes) && modelo.bytes > 0) {
                    totalBytes += modelo.bytes;
                }
                if (typeof modelo.relativePath === 'string') {
                    if (caminhosVistos.has(modelo.relativePath)) {
                        erros.push({
                            codigo: CODIGOS_INSTALADOR.MANIFESTO_INVALIDO,
                            caminho: `manifesto.models[${idx}].relativePath`,
                            mensagem: `Caminho relativo duplicado no manifesto: ${modelo.relativePath}.`,
                        });
                    }
                    caminhosVistos.add(modelo.relativePath);
                }
            }
        });
    }

    return { ok: erros.length === 0, erros, totalBytes };
}

/**
 * Valida consentimento explícito do usuário antes de instalar ou atualizar.
 * @param {unknown} consentimento
 * @param {{ versaoEsperada?: string, totalBytesEsperado?: number }} [opcoes]
 * @returns {{ ok: boolean, erros: ErroInstalador[] }}
 */
export function validarConsentimentoInstalacao(consentimento, opcoes = {}) {
    /** @type {ErroInstalador[]} */
    const erros = [];
    if (!ehObjetoSimples(consentimento) || consentimento.accepted !== true) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.CONSENTIMENTO_AUSENTE,
            caminho: 'consentimento.accepted',
            mensagem: 'Instalação do processador exige consentimento explícito (`accepted: true`).',
        });
        return { ok: false, erros };
    }

    if (typeof consentimento.confirmedVersion !== 'string' || !ehVersaoFixadaValida(consentimento.confirmedVersion)) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.CONSENTIMENTO_AUSENTE,
            caminho: 'consentimento.confirmedVersion',
            mensagem: 'Consentimento deve confirmar explicitamente a versão fixada.',
        });
    } else if (opcoes.versaoEsperada && consentimento.confirmedVersion !== opcoes.versaoEsperada) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.CONSENTIMENTO_DIVERGENTE,
            caminho: 'consentimento.confirmedVersion',
            mensagem: `Consentimento confirma versão ${consentimento.confirmedVersion}, mas o manifesto é ${opcoes.versaoEsperada}.`,
        });
    }

    if (typeof consentimento.acceptedAt !== 'string' || Number.isNaN(Date.parse(consentimento.acceptedAt))) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.CONSENTIMENTO_AUSENTE,
            caminho: 'consentimento.acceptedAt',
            mensagem: 'Consentimento deve registrar timestamp ISO válido em `acceptedAt`.',
        });
    }

    if (
        consentimento.acceptedBytes !== undefined &&
        opcoes.totalBytesEsperado !== undefined &&
        consentimento.acceptedBytes < opcoes.totalBytesEsperado
    ) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.CONSENTIMENTO_DIVERGENTE,
            caminho: 'consentimento.acceptedBytes',
            mensagem: 'Tamanho autorizado pelo usuário é menor que o tamanho total declarado no manifesto.',
        });
    }

    return { ok: erros.length === 0, erros };
}

/**
 * Extrai lista plana de todos os artefatos (runtime + modelos) de um manifesto válido.
 * @param {ManifestoProcessador} manifesto
 * @returns {Array<ArtefatoManifesto & { papel: 'runtime' | 'model' }>}
 */
export function listarArtefatosManifesto(manifesto) {
    return [
        { ...manifesto.runtime, papel: 'runtime' },
        ...manifesto.models.map((m) => ({ ...m, papel: /** @type {'model'} */ ('model') })),
    ];
}

/**
 * Planeja uma instalação limpa consentida fora da árvore de `Jukebox/`.
 * @param {{
 *   manifesto: ManifestoProcessador,
 *   consentimento: ConsentimentoInstalacao,
 *   diretorioDados: string,
 *   diretorioRepo: string,
 *   diretorioPublicacoes?: string,
 *   ambienteAtual?: string,
 *   ambientesSuportados?: readonly string[],
 * }} entrada
 */
export function planejarInstalacao(entrada) {
    /** @type {ErroInstalador[]} */
    const erros = [];

    const dir = validarDiretorioInstalacao(
        entrada.diretorioDados,
        entrada.diretorioRepo,
        entrada.diretorioPublicacoes
    );
    erros.push(...dir.erros);

    const man = validarManifesto(entrada.manifesto, {
        ambienteAtual: entrada.ambienteAtual,
        ambientesSuportados: entrada.ambientesSuportados,
    });
    erros.push(...man.erros);

    const cons = validarConsentimentoInstalacao(entrada.consentimento, {
        versaoEsperada: man.ok ? entrada.manifesto.version : undefined,
        totalBytesEsperado: man.ok ? man.totalBytes : undefined,
    });
    erros.push(...cons.erros);

    if (erros.length > 0 || !dir.normalizado.dados) {
        return { ok: false, erros, plano: null };
    }

    const base = dir.normalizado.dados;
    const versao = entrada.manifesto.version;

    return {
        ok: true,
        erros: [],
        plano: {
            acao: /** @type {'instalar'} */ ('instalar'),
            versao,
            ambiente: entrada.manifesto.environment,
            totalBytes: man.totalBytes,
            diretorioDados: base,
            diretorioStaging: `${base}/staging/install-${versao}`,
            diretorioVersao: `${base}/versions/${versao}`,
            arquivoRegistro: `${base}/active.json`,
            artefatos: listarArtefatosManifesto(entrada.manifesto),
            publicacoesPreservadas: dir.normalizado.publicacoes ? [dir.normalizado.publicacoes] : [],
            etapas: /** @type {const} */ ([
                'preparar-staging',
                'copiar-artefatos-locais',
                'verificar-hashes',
                'promover-versao',
                'gravar-registro-ativo',
            ]),
        },
    };
}

/**
 * Planeja atualização atômica com rollback garantido caso a nova versão falhe na verificação.
 * @param {{
 *   instalacaoAtual: RegistroInstalacaoAtual,
 *   novoManifesto: ManifestoProcessador,
 *   consentimento: ConsentimentoInstalacao,
 *   diretorioDados: string,
 *   diretorioRepo: string,
 *   diretorioPublicacoes?: string,
 *   ambienteAtual?: string,
 *   ambientesSuportados?: readonly string[],
 *   permitirMesmaVersao?: boolean,
 * }} entrada
 */
export function planejarAtualizacaoComRollback(entrada) {
    /** @type {ErroInstalador[]} */
    const erros = [];

    if (
        !ehObjetoSimples(entrada.instalacaoAtual) ||
        !ehVersaoFixadaValida(entrada.instalacaoAtual.version) ||
        entrada.instalacaoAtual.status !== 'instalado'
    ) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.INSTALACAO_ATUAL_INVALIDA,
            caminho: 'instalacaoAtual',
            mensagem: 'Atualização exige instalação atual íntegra no estado `instalado`.',
        });
    }

    const dir = validarDiretorioInstalacao(
        entrada.diretorioDados,
        entrada.diretorioRepo,
        entrada.diretorioPublicacoes
    );
    erros.push(...dir.erros);

    const man = validarManifesto(entrada.novoManifesto, {
        ambienteAtual: entrada.ambienteAtual,
        ambientesSuportados: entrada.ambientesSuportados,
    });
    erros.push(...man.erros);

    if (
        !entrada.permitirMesmaVersao &&
        ehObjetoSimples(entrada.instalacaoAtual) &&
        man.ok &&
        entrada.instalacaoAtual.version === entrada.novoManifesto.version
    ) {
        erros.push({
            codigo: CODIGOS_INSTALADOR.VERSAO_JA_INSTALADA,
            caminho: 'novoManifesto.version',
            mensagem: `Versão ${entrada.novoManifesto.version} já está instalada.`,
        });
    }

    const cons = validarConsentimentoInstalacao(entrada.consentimento, {
        versaoEsperada: man.ok ? entrada.novoManifesto.version : undefined,
        totalBytesEsperado: man.ok ? man.totalBytes : undefined,
    });
    erros.push(...cons.erros);

    if (erros.length > 0 || !dir.normalizado.dados) {
        return { ok: false, erros, plano: null };
    }

    const base = dir.normalizado.dados;
    const versaoAnterior = entrada.instalacaoAtual.version;
    const versaoNova = entrada.novoManifesto.version;

    return {
        ok: true,
        erros: [],
        plano: {
            acao: /** @type {'atualizar'} */ ('atualizar'),
            versaoAnterior,
            versaoNova,
            ambiente: entrada.novoManifesto.environment,
            totalBytes: man.totalBytes,
            diretorioDados: base,
            diretorioStaging: `${base}/staging/update-${versaoNova}`,
            diretorioVersaoAnterior: `${base}/versions/${versaoAnterior}`,
            diretorioVersaoNova: `${base}/versions/${versaoNova}`,
            arquivoRegistro: `${base}/active.json`,
            artefatos: listarArtefatosManifesto(entrada.novoManifesto),
            publicacoesPreservadas: dir.normalizado.publicacoes ? [dir.normalizado.publicacoes] : [],
            etapas: /** @type {const} */ ([
                'preparar-staging',
                'copiar-artefatos-locais',
                'verificar-hashes',
                'promover-atomico',
                'gravar-registro-ativo',
            ]),
            rollback: {
                restaurarVersao: versaoAnterior,
                diretorioVersaoAnterior: `${base}/versions/${versaoAnterior}`,
                limparStaging: true,
                manterPublicacoesIntactas: true,
            },
        },
    };
}

/**
 * Planeja remoção limpa dos ativos do processador preservando estritamente publicações do usuário.
 * @param {{
 *   diretorioDados: string,
 *   diretorioRepo: string,
 *   diretorioPublicacoes: string,
 * }} entrada
 */
export function planejarRemocaoPreservandoPublicacoes(entrada) {
    const dir = validarDiretorioInstalacao(
        entrada.diretorioDados,
        entrada.diretorioRepo,
        entrada.diretorioPublicacoes
    );

    if (!dir.ok || !dir.normalizado.dados || !dir.normalizado.publicacoes) {
        return { ok: false, erros: dir.erros, plano: null };
    }

    const base = dir.normalizado.dados;
    const pub = dir.normalizado.publicacoes;

    return {
        ok: true,
        erros: [],
        plano: {
            acao: /** @type {'remover'} */ ('remover'),
            diretorioDados: base,
            alvosRemocao: [
                `${base}/versions`,
                `${base}/staging`,
                `${base}/media`,
                `${base}/cache`,
                `${base}/active.json`,
            ],
            preservados: [pub],
            tocaPublicacoes: false,
        },
    };
}

/**
 * Verifica integridade da instalação a partir de um inventário observado de arquivos (sem I/O).
 * Detecta artefatos ausentes, hashes divergentes (corrupção) e tamanhos divergentes.
 * @param {ManifestoProcessador} manifesto
 * @param {Record<string, EntradaInventarioArquivo>} inventarioArquivos
 */
export function verificarIntegridadeInstalacao(manifesto, inventarioArquivos) {
    const artefatos = listarArtefatosManifesto(manifesto);
    /** @type {Array<{ id: string, papel: string, relativePath: string, codigo: string, mensagem: string }>} */
    const ausentes = [];
    /** @type {Array<{ id: string, papel: string, relativePath: string, codigo: string, esperado: string | number, encontrado: string | number | null, mensagem: string }>} */
    const corrompidos = [];
    /** @type {Array<{ id: string, papel: string, relativePath: string, sha256: string, bytes: number }>} */
    const verificados = [];

    for (const art of artefatos) {
        const obs = inventarioArquivos[art.relativePath];
        if (!obs || !obs.exists) {
            ausentes.push({
                id: art.id,
                papel: art.papel,
                relativePath: art.relativePath,
                codigo: CODIGOS_INSTALADOR.ARTEFATO_AUSENTE,
                mensagem: `Artefato ausente: ${art.relativePath}.`,
            });
            continue;
        }
        if (obs.bytes !== undefined && obs.bytes !== art.bytes) {
            corrompidos.push({
                id: art.id,
                papel: art.papel,
                relativePath: art.relativePath,
                codigo: CODIGOS_INSTALADOR.TAMANHO_DIVERGENTE,
                esperado: art.bytes,
                encontrado: obs.bytes,
                mensagem: `Tamanho divergente em ${art.relativePath}: esperado ${art.bytes}, encontrado ${obs.bytes}.`,
            });
            continue;
        }
        if (obs.sha256 !== art.sha256) {
            corrompidos.push({
                id: art.id,
                papel: art.papel,
                relativePath: art.relativePath,
                codigo: CODIGOS_INSTALADOR.HASH_DIVERGENTE,
                esperado: art.sha256,
                encontrado: obs.sha256 ?? null,
                mensagem: `Hash SHA-256 divergente em ${art.relativePath}.`,
            });
            continue;
        }
        verificados.push({
            id: art.id,
            papel: art.papel,
            relativePath: art.relativePath,
            sha256: art.sha256,
            bytes: art.bytes,
        });
    }

    const ok = ausentes.length === 0 && corrompidos.length === 0;
    return {
        ok,
        estado: /** @type {'instalado' | 'corrompido'} */ (ok ? 'instalado' : 'corrompido'),
        ausentes,
        corrompidos,
        verificados,
    };
}

/**
 * Tabela de transições válidas da máquina de estados do ciclo de vida do processador.
 * @type {Record<string, Record<string, string>>}
 */
const TRANSICOES = Object.freeze({
    'nao-instalado': Object.freeze({
        INICIAR_INSTALACAO: 'instalando',
    }),
    instalando: Object.freeze({
        CONCLUIR_INSTALACAO: 'instalado',
        FALHAR_INSTALACAO: 'nao-instalado',
    }),
    instalado: Object.freeze({
        INICIAR_ATUALIZACAO: 'atualizando',
        DETECTAR_CORRUPCAO: 'corrompido',
        INICIAR_REMOCAO: 'removendo',
    }),
    atualizando: Object.freeze({
        CONCLUIR_ATUALIZACAO: 'instalado',
        FALHAR_ATUALIZACAO: 'rollback',
    }),
    rollback: Object.freeze({
        CONCLUIR_ROLLBACK: 'instalado',
        FALHAR_ROLLBACK: 'corrompido',
    }),
    corrompido: Object.freeze({
        INICIAR_INSTALACAO: 'instalando',
        INICIAR_REMOCAO: 'removendo',
    }),
    removendo: Object.freeze({
        CONCLUIR_REMOCAO: 'nao-instalado',
        FALHAR_REMOCAO: 'corrompido',
    }),
});

/**
 * Executa uma transição da máquina de estados do instalador.
 * @param {string} estadoAtual
 * @param {string} evento
 * @returns {{ ok: boolean, estado: string, erro: ErroInstalador | null }}
 */
export function transicionarEstadoInstalacao(estadoAtual, evento) {
    const mapa = TRANSICOES[estadoAtual];
    if (!mapa || !mapa[evento]) {
        return {
            ok: false,
            estado: estadoAtual,
            erro: {
                codigo: CODIGOS_INSTALADOR.TRANSICAO_INVALIDA,
                caminho: 'estado',
                mensagem: `Transição inválida: ${estadoAtual} -> (${evento}).`,
            },
        };
    }
    return { ok: true, estado: mapa[evento], erro: null };
}
