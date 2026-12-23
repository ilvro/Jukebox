/**
 * Suíte de conformidade reutilizável dos adaptadores do Editor de Fluxos (FG15).
 *
 * Pura (sem DOM): cada aplicativo chama `verificarConformidadeDoAdaptador` com seu catálogo, exemplos e
 * função de percurso, e recebe uma lista legível de falhas. Eixos: edição (ida e volta simples ↔ avançado),
 * preservação (ramos sem representação simples e versão futura), erro (outro domínio), cancelamento e versão
 * (formato comum × catálogo local). A acessibilidade do editor montado fica no módulo de interface (conformidade-ui).
 */
import { VERSAO_FORMATO_FLUXO, clonarDocumentoFluxo, lerDocumentoFluxo, } from './formato.js';
import { analisarVoltaParaSimples, compararSemanticaFluxo, } from './conversao.js';
import { salvarRascunhoFluxo, validarFluxo } from './validacao.js';
export function formatarFalhasConformidade(falhas) {
    return falhas.map((f) => `[${f.eixo}] ${f.caso}: ${f.mensagem}`).join('\n');
}
export function verificarConformidadeDoAdaptador(opcoes) {
    const { catalogo, adaptadorSimples, exemplos, percorrer } = opcoes;
    const falhas = [];
    const puladas = [];
    let verificacoes = 0;
    const verificar = (condicao, eixo, caso, mensagem) => {
        verificacoes++;
        if (!condicao)
            falhas.push({ eixo, caso, mensagem });
    };
    const semIntencoes = (bruto) => {
        try {
            const r = percorrer(bruto);
            return { ok: r.estado !== 'ok' && r.intencoes.length === 0, estado: r.estado };
        }
        catch (e) {
            return { ok: false, estado: `lançou ${e instanceof Error ? e.message : String(e)}` };
        }
    };
    if (!adaptadorSimples) {
        puladas.push({ eixo: 'edicao', motivo: 'O aplicativo não tem adaptador simples; a ida e volta simples ↔ avançado não se aplica.' });
    }
    for (const ex of exemplos) {
        const doc = ex.documento;
        const instantaneo = JSON.stringify(doc);
        const caso = ex.nome;
        verificar(validarFluxo(doc, catalogo).valido, 'edicao', caso, 'o exemplo precisa ser válido no catálogo do aplicativo.');
        // (a) edição e (b) preservação de ramos sem representação simples
        if (adaptadorSimples) {
            const volta = analisarVoltaParaSimples(doc, adaptadorSimples, catalogo);
            if (ex.representavelNoSimples === false) {
                verificar(!volta.ok, 'preservacao', caso, 'ramo sem representação simples deveria bloquear a volta ao editor simples.');
                verificar(JSON.stringify(doc) === instantaneo, 'preservacao', caso, 'o documento avançado foi alterado ao analisar a volta.');
            }
            else if (!volta.ok) {
                verificar(false, 'edicao', caso, `a volta ao simples foi bloqueada: ${volta.nosImpeditivos.map((n) => n.motivo).join('; ')}`);
            }
            else {
                const refeito = adaptadorSimples.paraFluxo(volta.simples, catalogo);
                const cmp = compararSemanticaFluxo(doc, refeito);
                verificar(cmp.equivalente, 'edicao', caso, `ida e volta mudou a semântica: ${cmp.diferencas.join('; ')}`);
            }
        }
        // (c) erro: nó de outro domínio e pacote de outro domínio
        const estranho = {
            ...clonarDocumentoFluxo(doc),
            nos: [...doc.nos, { id: 'estranho-fg15', tipo: 'outro-dominio.nao-existe', parametros: {} }],
        };
        verificar(!validarFluxo(estranho, catalogo).valido, 'erro', caso, 'nó de outro domínio deveria invalidar o fluxo.');
        const r1 = semIntencoes(estranho);
        verificar(r1.ok, 'erro', caso, `nó de outro domínio não pode gerar intenções (estado: ${r1.estado}).`);
        const outroApp = { ...clonarDocumentoFluxo(doc), catalogoApp: `${catalogo.appId}-outro-dominio` };
        verificar(!validarFluxo(outroApp, catalogo).valido, 'erro', caso, 'pacote de outro aplicativo deveria ser recusado.');
        const r2 = semIntencoes(outroApp);
        verificar(r2.ok, 'erro', caso, `pacote de outro domínio não pode gerar intenções (estado: ${r2.estado}).`);
        // (b) versão futura do formato em leitura protegida
        const futuro = { ...JSON.parse(instantaneo), versao: VERSAO_FORMATO_FLUXO + 1, campoFuturo: { x: [1, 2] } };
        const copiaFuturo = JSON.stringify(futuro);
        const lido = lerDocumentoFluxo(futuro);
        verificar(lido.tipo === 'versao-futura', 'preservacao', caso, 'versão futura do formato deveria ficar em leitura protegida.');
        verificar(lido.tipo === 'versao-futura' && JSON.stringify(lido.bruto) === copiaFuturo, 'preservacao', caso, 'o bruto da versão futura não foi preservado.');
        const r3 = semIntencoes(futuro);
        verificar(r3.ok, 'preservacao', caso, `versão futura não pode gerar intenções (estado: ${r3.estado}).`);
        verificar(JSON.stringify(futuro) === copiaFuturo, 'preservacao', caso, 'a leitura alterou o documento futuro.');
        // (d) cancelamento: um rascunho inválido aberto e descartado não toca no documento ativo
        const rascunho = { ...clonarDocumentoFluxo(doc), nos: [...doc.nos, { id: 'rascunho-fg15', tipo: 'outro-dominio.nao-existe', parametros: {} }] };
        const salvo = salvarRascunhoFluxo(doc, rascunho, catalogo);
        verificar(!salvo.ativado, 'cancelamento', caso, 'rascunho inválido não pode virar a regra ativa.');
        verificar(JSON.stringify(doc) === instantaneo, 'cancelamento', caso, 'o documento original mudou ao abrir ou salvar um rascunho.');
        verificar(compararSemanticaFluxo(doc, salvo.documento).equivalente, 'cancelamento', caso, 'a regra ativa mudou com um rascunho recusado.');
        // (e) versão do catálogo local × versão do formato comum
        const catalogoNovo = { ...clonarDocumentoFluxo(doc), versaoCatalogo: catalogo.versaoCatalogo + 1 };
        verificar(!validarFluxo(catalogoNovo, catalogo).valido, 'versao', caso, 'catálogo local mais novo que o suportado deveria ser recusado.');
        const r4 = semIntencoes(catalogoNovo);
        verificar(r4.ok, 'versao', caso, `catálogo mais novo não pode gerar intenções (estado: ${r4.estado}).`);
        verificar(lerDocumentoFluxo(catalogoNovo).tipo === 'ok', 'versao', caso, 'a versão do catálogo não deve ser confundida com a versão do formato comum (leitura deve ser ok).');
        if (catalogo.versaoCatalogo > 1) {
            const antigo = { ...clonarDocumentoFluxo(doc), versaoCatalogo: catalogo.versaoCatalogo - 1 };
            verificar(!validarFluxo(antigo, catalogo).erros.some((e) => e.codigo === 'catalogo-mais-novo'), 'versao', caso, 'catálogo local mais antigo não deveria ser recusado como "mais novo".');
        }
    }
    verificar(exemplos.length > 0, 'edicao', '(suíte)', 'forneça ao menos um exemplo.');
    return { falhas, puladas, verificacoes };
}
