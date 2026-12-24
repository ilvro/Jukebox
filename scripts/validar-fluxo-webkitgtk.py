#!/usr/bin/env python3
"""
FG13 no WebKitGTK 4.1 nativo (o motor do app desktop da Mesa no Linux): abre e fecha o editor avançado 10 vezes
sobre o pacote estático do Jukebox (por padrão `../Mesa/dist-desktop/Jukebox`), com um <audio> e um AudioContext
tocando, e confere listeners, DOM e avanço do transporte. Usa a mesma suíte do E2E em Chromium
(`tests/browser/fluxo-editor-suite.js`) e a mesma instrumentação (`tests/browser/listeners-init.js`).

Uso: python3 scripts/validar-fluxo-webkitgtk.py [pasta-do-pacote]
Não substitui escuta em dispositivo de áudio real; o shell Tauri em si não é iniciado.
"""

import http.server
import json
import pathlib
import socketserver
import sys
import threading

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

RAIZ = pathlib.Path(__file__).resolve().parent.parent
PADRAO = RAIZ.parent / 'Mesa' / 'dist-desktop' / 'Jukebox'
DIRETORIO = pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else (PADRAO if PADRAO.is_dir() else RAIZ)
SUITE = (RAIZ / 'tests' / 'browser' / 'fluxo-editor-suite.js').read_text(encoding='utf-8')
INSTRUMENTACAO = (RAIZ / 'tests' / 'browser' / 'listeners-init.js').read_text(encoding='utf-8')
externos = []


class Quieto(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIRETORIO), **kwargs)

    def do_GET(self):
        # Página em branco própria: o `index.html` real do Jukebox já carrega o lamejs de um CDN, o que mascararia a checagem de rede.
        if self.path.split('?')[0] == '/__fg13.html':
            corpo = b'<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head><body></body></html>'
            self.send_response(200)
            self.send_header('Content-Type', 'text/html')
            self.send_header('Content-Length', str(len(corpo)))
            self.end_headers()
            self.wfile.write(corpo)
            return
        super().do_GET()

    def log_message(self, *args):
        pass


def main():
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(('127.0.0.1', 0), Quieto)
    porta = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    ucm = WebKit2.UserContentManager()
    ucm.add_script(WebKit2.UserScript.new(INSTRUMENTACAO, WebKit2.UserContentInjectedFrames.ALL_FRAMES, WebKit2.UserScriptInjectionTime.START, None, None))
    wv = WebKit2.WebView.new_with_user_content_manager(ucm)
    ajustes = wv.get_settings()
    ajustes.set_enable_javascript(True)
    ajustes.set_enable_webaudio(True)
    ajustes.set_media_playback_requires_user_gesture(False)
    ajustes.set_media_playback_allows_inline(True)

    # Nenhum pedido pode sair do loopback (sem CDN).
    def ao_decidir(view, decisao, tipo):
        if tipo == WebKit2.PolicyDecisionType.NAVIGATION_ACTION:
            uri = decisao.get_navigation_action().get_request().get_uri()
            if not uri.startswith(('http://127.0.0.1', 'about:', 'data:', 'blob:')):
                externos.append(uri)
        return False
    wv.connect('decide-policy', ao_decidir)
    wv.connect('resource-load-started', lambda v, r, req: externos.append(req.get_uri()) if not req.get_uri().startswith(('http://127.0.0.1', 'data:', 'blob:', 'about:')) else None)

    estado = {'saida': None, 'erro': None}

    def consultar():
        def cb(view, res):
            try:
                js = view.evaluate_javascript_finish(res)
                s = js.to_string() if js and not js.is_undefined() and not js.is_null() else None
                if s and s != 'undefined':
                    estado['saida'] = s
                    Gtk.main_quit()
                    return
            except Exception as exc:  # noqa: BLE001
                estado['erro'] = str(exc)
                Gtk.main_quit()
                return
            GLib.timeout_add(200, consultar)
        wv.evaluate_javascript('window.__fg13Resultado', -1, None, None, None, cb)
        return False

    def ao_carregar(view, evento):
        if evento == WebKit2.LoadEvent.FINISHED:
            view.evaluate_javascript(SUITE, -1, None, None, None, None)
            GLib.timeout_add(300, consultar)

    wv.connect('load-changed', ao_carregar)
    def estourou():
        def cb(view, res):
            try:
                js = view.evaluate_javascript_finish(res)
                etapa = js.to_string() if js and not js.is_undefined() else '?'
            except Exception:  # noqa: BLE001
                etapa = '?'
            estado['erro'] = f'timeout (60s) na etapa {etapa}'
            Gtk.main_quit()
        wv.evaluate_javascript('String(window.__fg13Etapa)', -1, None, None, None, cb)
        return False
    GLib.timeout_add(60000, estourou)
    wv.load_uri(f'http://127.0.0.1:{porta}/__fg13.html')
    Gtk.main()
    httpd.shutdown()

    if estado['erro']:
        print(f'ERRO WebKitGTK 4.1: {estado["erro"]}', file=sys.stderr)
        sys.exit(1)
    dados = json.loads(estado['saida'])
    dados['externos'] = externos
    dados['ok'] = bool(dados.get('ok')) and not externos
    print(json.dumps({'engine': f'WebKitGTK {WebKit2.get_major_version()}.{WebKit2.get_minor_version()}.{WebKit2.get_micro_version()}', 'pacote': str(DIRETORIO), **dados}, indent=2, ensure_ascii=False))
    sys.exit(0 if dados['ok'] else 1)


if __name__ == '__main__':
    main()
