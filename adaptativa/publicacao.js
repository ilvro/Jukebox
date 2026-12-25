// @ts-check
// Publicação da composição: compila o pacote, grava os canais, depois a versão (cujo WAV é a reserva estéreo) e só então
// registra a integração da cena, como as outras publicações do Studio (ST12). Uma falha no meio deixa a versão anterior
// intacta: canais gravados sem versão ficam só como arquivos compartilhados, que nada referencia.

import { compilarPacote } from './pacote.js';

/**
 * @param {{
 *   servico: ReturnType<typeof import('../studio/publicacao.js').criarServicoPublicacoes>,
 *   integracao: ReturnType<typeof import('../studio/integracao.js').criarIntegracaoBiblioteca>,
 *   projeto: any,
 *   nome: string,
 *   reserva: { stateId: string } | null,
 *   publicacaoId?: string,
 *   obterPcm: Parameters<typeof compilarPacote>[0]['obterPcm'],
 *   aoEtapa?: (texto: string) => void,
 *   signal?: AbortSignal,
 * }} p
 * @returns {Promise<{ ok: true, manifesto: import('../studio/publicacao.js').ManifestoPublicacao, integrada: boolean, pendencia?: string, cenaId?: string }
 *   | { ok: false, mensagem: string, problemas?: import('./documento.mjs').ProblemaAdaptativa[], cancelado?: boolean }>}
 */
export async function publicarComposicao(p) {
    const { servico, integracao, projeto, signal } = p;
    /** @type {{ hash: string, bytes: Uint8Array } | null} */
    let reserva = null;
    /** @type {string | null} */
    let erroGravacao = null;
    const compilado = await compilarPacote({
        projeto, reserva: p.reserva, obterPcm: p.obterPcm, signal,
        aoEtapa: (feitos, total) => p.aoEtapa?.(feitos < total - 1 ? `Preparando a camada ${feitos + 1} de ${total - 1}…` : 'Misturando a reserva estéreo…'),
        aoArquivo: async (arquivo, papel) => {
            if (papel === 'reserva') { reserva = arquivo; return; }
            if (erroGravacao) return;
            const r = await servico.gravarArquivoAdaptativo({ hash: arquivo.hash, bytes: arquivo.bytes, signal });
            if (!r.ok) erroGravacao = r.mensagem;
        },
    });
    if (!compilado.ok) {
        const [primeiro] = compilado.problemas;
        return { ok: false, mensagem: primeiro?.mensagem ?? 'Não foi possível compilar a composição.', problemas: compilado.problemas, ...(compilado.cancelado ? { cancelado: true } : {}) };
    }
    if (erroGravacao) return { ok: false, mensagem: erroGravacao };
    const wav = /** @type {{ hash: string, bytes: Uint8Array } | null} */ (reserva);
    if (!wav) return { ok: false, mensagem: 'A reserva estéreo não foi gerada.' };
    p.aoEtapa?.('Gravando a publicação…');
    const pub = await servico.publicarWav({
        bytes: wav.bytes, hashEsperado: wav.hash, projectId: projeto.id, projectRevision: projeto.revision, nome: p.nome, destino: 'cena',
        picoAmostra: compilado.picoReserva, publicacaoId: p.publicacaoId, adaptativa: compilado.manifesto, signal,
    });
    if (!pub.ok) return { ok: false, mensagem: pub.mensagem, ...(pub.codigo === 'CANCELADO' ? { cancelado: true } : {}) };
    const reg = await servico.registrarIntegracao({ publicacaoId: pub.manifesto.publicacaoId, versao: pub.manifesto.versao, destino: 'cena' });
    if (!reg.ok) return { ok: true, manifesto: pub.manifesto, integrada: false, pendencia: `Publicada, mas a cena não pôde ser registrada: ${reg.mensagem}` };
    // Escolher "nova versão" já é a confirmação da troca; quem está tocando segue com a versão antiga até ser reativado.
    const r = await integracao.integrar(reg.integracao.integracaoId, { confirmarTrocaDeVersao: true });
    if (!r.ok) return { ok: true, manifesto: pub.manifesto, integrada: false, pendencia: /** @type {any} */ (r).mensagem };
    const fim = /** @type {{ integrada: boolean, cenaId?: string, pendencia?: string }} */ (r);
    return { ok: true, manifesto: pub.manifesto, integrada: fim.integrada, ...(fim.integrada ? { cenaId: fim.cenaId } : { pendencia: fim.pendencia ?? 'A cena ficou pendente.' }) };
}
