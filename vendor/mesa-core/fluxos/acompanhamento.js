/**
 * Núcleo puro do Editor de Fluxos — Acompanhamento em sessão e histórico privado (FG12).
 *
 * Mantém histórico privado limitado por ocorrência, separa visual e textualmente
 * "Simulação" e "Ao vivo", permite inspeção sem repetir execução e preserva revisões
 * em andamento quando o fluxo é editado.
 */
import { clonarDocumentoFluxo } from './formato.js';
export function gerarResumoTextualExecucao(registro) {
    const etiquetaModo = registro.modo === 'simulacao' ? '[Simulação]' : '[Ao vivo]';
    const partes = [
        `${etiquetaModo} Ocorrência ${registro.ocorrenciaId} (rev. ${registro.revisao}) — ${registro.estado}.`,
    ];
    if (registro.nosPercorridos.length > 0) {
        partes.push(`Caminho: ${registro.nosPercorridos.join(' -> ')}.`);
    }
    if (registro.ramosIgnorados.length > 0) {
        partes.push(`Ramos ignorados: ${registro.ramosIgnorados.join(', ')}.`);
    }
    if (registro.decisaoPendente && !registro.decisaoPendente.resolvida) {
        partes.push(`Aguardando decisão em "${registro.decisaoPendente.noId}": ${registro.decisaoPendente.mensagem}`);
    }
    if (registro.falha) {
        partes.push(`Falha no nó "${registro.falha.noId}": ${registro.falha.mensagem} (já concluídos: ${registro.falha.passosJaOcorridos.join(', ') || 'nenhum'}).`);
    }
    partes.push(`Duração: ${registro.duracaoMs}ms.`);
    return partes.join(' ');
}
/**
 * Deriva um `RegistroDeExecucaoFluxo` privado e acessível a partir de um instantâneo do motor.
 */
export function derivarRegistroDeExecucao(fluxo, instantaneo) {
    const nosPercorridos = instantaneo.passos.map((p) => p.noId);
    const ramosIgnoradosSet = new Set();
    for (const passo of instantaneo.passos) {
        if (passo.saidaEscolhida === undefined)
            continue;
        const saidasDoNo = fluxo.conexoes.filter((c) => c.origemNo === passo.noId);
        for (const con of saidasDoNo) {
            if (con.origemSaida !== passo.saidaEscolhida) {
                ramosIgnoradosSet.add(`${passo.noId}.${con.origemSaida}->${con.destinoNo}`);
            }
        }
    }
    const ultimoPasso = instantaneo.passos[instantaneo.passos.length - 1];
    const fimReferencia = instantaneo.concluidoEm ?? ultimoPasso?.concluidoEm ?? ultimoPasso?.iniciadoEm ?? instantaneo.iniciadoEm;
    const duracaoMs = Math.max(0, fimReferencia - instantaneo.iniciadoEm);
    let falha;
    if (instantaneo.estado === 'interrompido-erro' ||
        instantaneo.estado === 'interrompido-desconhecido') {
        falha = {
            noId: instantaneo.erroNoId ?? instantaneo.noAtual ?? '',
            mensagem: instantaneo.motivoFinal ?? 'Execução interrompida.',
            passosJaOcorridos: [...instantaneo.acoesRealizadas],
        };
    }
    const ultimoResultado = instantaneo.motivoFinal ??
        ultimoPasso?.motivo ??
        `Estado: ${instantaneo.estado}`;
    const base = {
        ocorrenciaId: instantaneo.ocorrenciaId,
        ...(instantaneo.idRegra !== undefined ? { idRegra: instantaneo.idRegra } : {}),
        modo: instantaneo.modo,
        revisao: instantaneo.revisao,
        estado: instantaneo.estado,
        ...(instantaneo.noAtual !== undefined ? { noAtual: instantaneo.noAtual } : {}),
        nosPercorridos,
        ramosIgnorados: [...ramosIgnoradosSet],
        duracaoMs,
        ...(instantaneo.decisaoPendente !== undefined
            ? { decisaoPendente: { ...instantaneo.decisaoPendente } }
            : {}),
        ...(falha !== undefined ? { falha } : {}),
        ultimoResultado,
        iniciadoEm: instantaneo.iniciadoEm,
        ...(instantaneo.concluidoEm !== undefined ? { concluidoEm: instantaneo.concluidoEm } : {}),
        privado: true,
    };
    return {
        ...base,
        resumoTextual: gerarResumoTextualExecucao(base),
    };
}
/**
 * Cria um monitor privado de acompanhamento de execuções em sessão, com histórico limitado.
 */
export function criarMonitorDeFluxos(opcoes) {
    const limiteHistorico = Math.max(1, opcoes?.limiteHistorico ?? 50);
    const registros = new Map();
    const ordemIds = [];
    const controladoresAtivos = new Map();
    const fluxosPorOcorrencia = new Map();
    const aplicarLimite = () => {
        while (ordemIds.length > limiteHistorico) {
            // Remove preferencialmente ocorrências já encerradas mais antigas
            let idxRemover = ordemIds.findIndex((id) => !controladoresAtivos.has(id));
            if (idxRemover === -1)
                idxRemover = 0;
            const [removido] = ordemIds.splice(idxRemover, 1);
            if (removido) {
                registros.delete(removido);
                fluxosPorOcorrencia.delete(removido);
            }
        }
    };
    const gravarRegistro = (fluxo, instantaneo) => {
        const reg = derivarRegistroDeExecucao(fluxo, instantaneo);
        if (!registros.has(reg.ocorrenciaId)) {
            ordemIds.push(reg.ocorrenciaId);
        }
        registros.set(reg.ocorrenciaId, reg);
        aplicarLimite();
        return reg;
    };
    return {
        registrarExecucao(fluxo, controlador) {
            const copiaFluxo = clonarDocumentoFluxo(fluxo);
            fluxosPorOcorrencia.set(controlador.ocorrenciaId, copiaFluxo);
            controladoresAtivos.set(controlador.ocorrenciaId, controlador);
            const inicial = gravarRegistro(copiaFluxo, controlador.estadoAtual());
            void controlador.promessa.then((final) => {
                controladoresAtivos.delete(controlador.ocorrenciaId);
                const doc = fluxosPorOcorrencia.get(controlador.ocorrenciaId) ?? copiaFluxo;
                gravarRegistro(doc, final);
            });
            return inicial;
        },
        atualizarInstantaneo(fluxo, instantaneo) {
            const doc = fluxosPorOcorrencia.get(instantaneo.ocorrenciaId) ?? fluxo;
            return gravarRegistro(doc, instantaneo);
        },
        consultar(ocorrenciaId) {
            const reg = registros.get(ocorrenciaId);
            return reg ? { ...reg } : undefined;
        },
        listarHistorico(filtro) {
            const lista = [];
            for (const id of ordemIds) {
                const reg = registros.get(id);
                if (!reg)
                    continue;
                if (filtro?.modo !== undefined && reg.modo !== filtro.modo)
                    continue;
                if (filtro?.idRegra !== undefined && reg.idRegra !== filtro.idRegra)
                    continue;
                lista.push({ ...reg });
            }
            return lista;
        },
        interromper(ocorrenciaId, motivo = 'Interrompido pelo mestre.') {
            const ctrl = controladoresAtivos.get(ocorrenciaId);
            if (!ctrl)
                return false;
            ctrl.cancelar(motivo);
            const doc = fluxosPorOcorrencia.get(ocorrenciaId);
            if (doc) {
                gravarRegistro(doc, ctrl.estadoAtual());
            }
            controladoresAtivos.delete(ocorrenciaId);
            return true;
        },
        criarNovaRevisaoParaEdicao(fluxoAtual, editar) {
            const copia = clonarDocumentoFluxo(fluxoAtual);
            const editado = editar(copia);
            return {
                ...clonarDocumentoFluxo(editado),
                revisao: fluxoAtual.revisao + 1,
            };
        },
    };
}
