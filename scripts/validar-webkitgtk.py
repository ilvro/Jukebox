#!/usr/bin/env python3
"""
Validação real do Jukebox Studio no WebKitGTK 4.1 nativo (mesmo motor do app desktop Tauri/Mesa no Linux).
Serve o pacote estático (por padrão `../Mesa/dist-desktop/Jukebox`, sem `server.js`) e executa:
  1. Boot estático em `?casca=1` sem erro de página.
  2. Síntese + decode/render real em `OfflineAudioContext` no WebKitGTK 4.1.
  3. Painel de interpretação (IN12): prévia, aplicar, desfazer e cópia monofônica.
  4. Troca de instrumento (IN14a): substituir pista, desfazer e refazer.
  5. Recuperação sem banco e religação (IN14b) + persistência em IndexedDB.

Não substitui escuta auditiva física em dispositivo de áudio real.
"""

import http.server
import json
import os
import pathlib
import socketserver
import sys
import threading

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

RAIZ_JUKEBOX = pathlib.Path(__file__).resolve().parent.parent
DIR_PADRAO = RAIZ_JUKEBOX.parent / 'Mesa' / 'dist-desktop' / 'Jukebox'
DIRETORIO = pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else (DIR_PADRAO if DIR_PADRAO.is_dir() else RAIZ_JUKEBOX)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIRETORIO), **kwargs)

    def log_message(self, format, *args):  # noqa: A002
        pass


JS_SUITE = r"""
(async () => {
  const erros = [];
  window.addEventListener('error', (e) => erros.push(`error: ${e.message}`));
  window.addEventListener('unhandledrejection', (e) => erros.push(`rejection: ${e.reason}`));
  try {
    const { codificarWavPcm16 } = await import('/studio/wav.mjs');
    const { criarProjeto, criarFonte, criarPista, criarClipe } = await import('/studio/projeto.mjs');
    const { criarRegistroMidias } = await import('/studio/midias.js');
    const { criarRepositorioStudio } = await import('/studio/repositorio.js');
    const { criarSessaoEdicao } = await import('/studio/gestos.mjs');
    const { criarPartituraVazia, editarNotas } = await import('/studio/instrumentos/revisoes.mjs');
    const { lerExtensaoInstrumentos } = await import('/studio/instrumentos/documento.mjs');
    const { montarPianoRoll } = await import('/studio/instrumentos/piano-roll.js');

    // 1) OfflineAudioContext real no WebKitGTK 4.1
    const sr = 48000;
    const frames = sr;
    const oac = new OfflineAudioContext(1, frames, sr);
    const osc = oac.createOscillator();
    const gain = oac.createGain();
    osc.frequency.value = 440;
    gain.gain.value = 0.25;
    osc.connect(gain).connect(oac.destination);
    osc.start(0);
    osc.stop(1);
    const rendered = await oac.startRendering();
    const canal = rendered.getChannelData(0);
    let picoOac = 0;
    for (let i = 0; i < canal.length; i += 1) {
      const a = Math.abs(canal[i]);
      if (a > picoOac) picoOac = a;
    }

    const wav = codificarWavPcm16({ canais: [canal], sampleRate: sr });
    const registroMidias = criarRegistroMidias();
    const reg = await registroMidias.registrarMidia({ bytes: wav.bytes, nome: 'piano.wav', mimeType: 'audio/wav' });

    const fonte = criarFonte({
      id: 'src_wk', name: 'piano.wav', hash: reg.entrada.hash, mimeType: 'audio/wav',
      originalSampleRate: sr, channels: 1, originalFrames: frames, projectFrames: frames,
    });
    const pista = criarPista({ id: 'trk_wk', name: 'Piano original' });
    const clipe = criarClipe({ id: 'clp_wk', trackId: pista.id, sourceId: fonte.id, startFrame: 0, sourceOffsetFrame: 0, durationFrames: frames });
    let doc = criarProjeto({ id: 'prj_wk_validacao', name: 'WebKitGTK', sampleRate: sr, sources: [fonte], tracks: [pista], clips: [clipe] });
    doc = criarPartituraVazia(doc, { id: 'sc_wk' }).documento;
    doc = editarNotas(doc, 'sc_wk', {
      adicionar: [
        { id: 'n1', startFrame: 0, durationFrames: 1200, pitch: 60, velocity: 60, channel: 0, origin: 'manual' },
        { id: 'n2', startFrame: 0, durationFrames: 12000, pitch: 67, velocity: 64, channel: 0, origin: 'manual' },
        { id: 'n3', startFrame: 24000, durationFrames: 12000, pitch: 72, velocity: 62, channel: 0, origin: 'manual' },
      ],
    }).documento;

    const host = document.createElement('div');
    host.className = 'studio';
    document.body.appendChild(host);
    const esperar = (ms = 40) => new Promise((r) => setTimeout(r, ms));
    const tempoMock = {
      obter: () => ({ vista: { inicioFrame: 0, quadrosPorPixel: 100 }, duracaoFrames: sr * 2, larguraPx: 900, playheadFrame: 0, selecaoRegua: null }),
      aoMudar: () => () => {},
      definirVista: () => {},
      definirSelecaoRegua: () => {},
      buscarPlayhead: () => {},
    };

    const montar = (p0) => {
      const ac = new AbortController();
      const box = document.createElement('div');
      host.appendChild(box);
      let atual = p0;
      let pr = null;
      const sessao = criarSessaoEdicao({
        obterDocumento: () => atual,
        registrar: (d) => { atual = d; pr?.atualizarProjeto(d); return true; },
      });
      pr = montarPianoRoll({
        host: box, signal: ac.signal, projeto: atual, sessao, tempo: tempoMock,
        editavel: () => true, aoEditar: () => {}, escuta: null, registroMidias, picos: null, armazenamento: null,
      });
      return { ac, box, sessao, doc: () => atual };
    };

    // 2) IN12: interpretação (curtas + desfazer + cópia monofônica)
    const m1 = montar(doc);
    const interp = m1.box.querySelector('[data-studio-pr="interp"]');
    interp.open = true;
    interp.dispatchEvent(new Event('toggle'));
    await esperar();
    const selTipo = m1.box.querySelector('[data-studio-pr="interp-tipo"]');
    selTipo.value = 'curtas';
    selTipo.dispatchEvent(new Event('change'));
    await esperar();
    m1.box.querySelector('[data-studio-pr="interp-aplicar"]').click();
    await esperar();
    const aposCurtas = lerExtensaoInstrumentos(m1.doc()).dados.scores[0].notes.length;
    m1.sessao.desfazer();
    await esperar();
    const aposDesfazerCurtas = lerExtensaoInstrumentos(m1.doc()).dados.scores[0].notes.length;

    selTipo.value = 'monofonia';
    selTipo.dispatchEvent(new Event('change'));
    await esperar();
    m1.box.querySelector('[data-studio-pr="interp-copia"]').click();
    await esperar();
    const partiturasAposCopia = lerExtensaoInstrumentos(m1.doc()).dados.scores.length;

    // 3) IN14a: troca (substituir) + desfazer + refazer
    const selTimbre = m1.box.querySelector('[data-studio-pr="timbre"]');
    selTimbre.value = 'caixa-de-musica-teste';
    selTimbre.dispatchEvent(new Event('change'));
    m1.box.querySelector('[data-studio-pr="troca-aplicar"]').click();
    for (let i = 0; i < 80; i += 1) {
      if (lerExtensaoInstrumentos(m1.doc()).dados.recipes.length > 0) break;
      await esperar(50);
    }
    const receitasAposTroca = lerExtensaoInstrumentos(m1.doc()).dados.recipes.length;
    const origMuda = m1.doc().tracks.find((t) => t.id === 'trk_wk')?.muted === true;
    m1.sessao.desfazer();
    await esperar();
    const origDesmutada = m1.doc().tracks.find((t) => t.id === 'trk_wk')?.muted === false;
    m1.sessao.refazer();
    await esperar();
    const salvo = structuredClone(m1.doc());
    m1.ac.abort();
    m1.box.remove();

    // 4) Persistência IndexedDB real no WebKitGTK 4.1
    const repo = criarRepositorioStudio({ registroMidias });
    await repo.excluirProjeto(salvo.id);
    const g = await repo.salvar(salvo, 0);
    const reaberto = await repo.abrir(salvo.id);
    await repo.excluirProjeto(salvo.id);
    repo.fechar();

    // 5) IN14b: recuperação sem banco e religação
    const m2 = montar(reaberto.projeto);
    await esperar();
    const badgeSemBanco = m2.box.querySelector('[data-studio-pr="troca-badge"]')?.textContent ?? '';
    const selTimbre2 = m2.box.querySelector('[data-studio-pr="timbre"]');
    selTimbre2.value = 'cordas-teste';
    selTimbre2.dispatchEvent(new Event('change'));
    m2.box.querySelector('[data-studio-pr="troca-religar"]').click();
    for (let i = 0; i < 80; i += 1) {
      if (lerExtensaoInstrumentos(m2.doc()).dados.recipes.length >= 2) break;
      await esperar(50);
    }
    const receitasAposReligar = lerExtensaoInstrumentos(m2.doc()).dados.recipes.length;
    const badgeAposReligar = m2.box.querySelector('[data-studio-pr="troca-badge"]')?.textContent ?? '';
    m2.ac.abort();
    host.remove();

    const ok =
      erros.length === 0 &&
      picoOac > 0.2 &&
      aposCurtas === 2 &&
      aposDesfazerCurtas === 3 &&
      partiturasAposCopia === 2 &&
      receitasAposTroca === 1 &&
      origMuda &&
      origDesmutada &&
      Boolean(g?.revisao) &&
      reaberto?.projeto?.id === salvo.id &&
      /1 receita sem banco/.test(badgeSemBanco) &&
      receitasAposReligar === 2 &&
      !/sem banco/.test(badgeAposReligar);

    window.__wkResult = JSON.stringify({
      ok,
      userAgent: navigator.userAgent,
      erros,
      picoOac: Number(picoOac.toFixed(4)),
      aposCurtas,
      aposDesfazerCurtas,
      partiturasAposCopia,
      receitasAposTroca,
      origMuda,
      origDesmutada,
      idbRevisao: g?.revisao ?? null,
      badgeSemBanco,
      receitasAposReligar,
      badgeAposReligar,
    });
  } catch (e) {
    window.__wkResult = JSON.stringify({ ok: false, erros, erro: String(e && e.stack || e) });
  }
})();
"""


def main():
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(('127.0.0.1', 0), QuietHandler)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    wv = WebKit2.WebView()
    settings = wv.get_settings()
    settings.set_enable_javascript(True)
    settings.set_enable_webaudio(True)

    estado = {'out': None, 'err': None}

    def poll():
        def cb(view, res):
            try:
                js_res = view.evaluate_javascript_finish(res)
                s = js_res.to_string() if js_res and not js_res.is_undefined() else None
                if s and s != 'undefined':
                    estado['out'] = s
                    Gtk.main_quit()
                    return
            except Exception as exc:
                estado['err'] = str(exc)
                Gtk.main_quit()
                return
            GLib.timeout_add(100, poll)

        wv.evaluate_javascript('window.__wkResult', -1, None, None, None, cb)
        return False

    def on_load(view, event):
        if event == WebKit2.LoadEvent.FINISHED:
            view.evaluate_javascript(JS_SUITE, -1, None, None, None, None)
            GLib.timeout_add(150, poll)

    wv.connect('load-changed', on_load)
    GLib.timeout_add(25000, lambda: (estado.update({'err': 'timeout (25s)'}), Gtk.main_quit(), False)[2])
    wv.load_uri(f'http://127.0.0.1:{port}/index.html?casca=1')
    Gtk.main()
    httpd.shutdown()

    if estado['err']:
        print(f'ERRO WebKitGTK 4.1: {estado["err"]}', file=sys.stderr)
        sys.exit(1)

    dados = json.loads(estado['out'])
    print(json.dumps({
        'engine': f'WebKitGTK {WebKit2.get_major_version()}.{WebKit2.get_minor_version()}.{WebKit2.get_micro_version()}',
        'bundle': str(DIRETORIO),
        **dados,
    }, indent=2, ensure_ascii=False))
    sys.exit(0 if dados.get('ok') else 1)


if __name__ == '__main__':
    main()
