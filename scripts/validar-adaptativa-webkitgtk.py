#!/usr/bin/env python3
"""Roda `validar-adaptativa-casos.mjs` no WebKitGTK 4.1 nativo, o motor do app desktop no Linux.

Uso: python3 scripts/validar-adaptativa-webkitgtk.py [repetições do caso de impulsos]"""

import http.server
import json
import os
import pathlib
import socketserver
import sys
import threading

os.environ.setdefault('WEBKIT_DISABLE_COMPOSITING_MODE', '1')
os.environ.setdefault('WEBKIT_DISABLE_DMABUF_RENDERER', '1')

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

REPETICOES = int(sys.argv[1]) if len(sys.argv) > 1 else 1
RAIZ = pathlib.Path(__file__).resolve().parent.parent


class Servidor(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.mjs': 'text/javascript', '.js': 'text/javascript'}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(RAIZ), **kwargs)

    def do_GET(self):
        if self.path != '/vazio':
            return super().do_GET()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.end_headers()
        self.wfile.write(b"""<!doctype html><script type="module">
            let r;
            try { r = await (await import('/scripts/validar-adaptativa-casos.mjs')).executarCasos({ repeticoes: %d }); }
            catch (e) { r = [{ nome: 'carregar', ok: false, medida: String(e) }]; }
            window.webkit.messageHandlers.resultado.postMessage(JSON.stringify(r));
        </script>""" % REPETICOES)

    def log_message(self, *_):
        pass


servidor = socketserver.ThreadingTCPServer(('127.0.0.1', 0), Servidor)
servidor.daemon_threads = True
threading.Thread(target=servidor.serve_forever, daemon=True).start()

saida = {'codigo': 1}


def ao_receber(_gerente, mensagem):
    casos = json.loads(mensagem.get_js_value().to_string())
    for c in casos:
        print(f"{'ok   ' if c['ok'] else 'FALHA'} {c['nome']}: {c['medida']}")
    saida['codigo'] = 0 if casos and all(c['ok'] for c in casos) else 1
    Gtk.main_quit()


def ao_esgotar():
    print('FALHA: tempo esgotado')
    Gtk.main_quit()


gerente = WebKit2.UserContentManager()
gerente.register_script_message_handler('resultado')
gerente.connect('script-message-received::resultado', ao_receber)
politicas = WebKit2.WebsitePolicies(autoplay=WebKit2.AutoplayPolicy.ALLOW)
vista = WebKit2.WebView(user_content_manager=gerente, website_policies=politicas)
vista.get_settings().set_property('media-playback-requires-user-gesture', False)
janela = Gtk.OffscreenWindow()
janela.add(vista)
janela.show_all()
print(f'WebKitGTK {WebKit2.get_major_version()}.{WebKit2.get_minor_version()}.{WebKit2.get_micro_version()}')
vista.load_uri(f'http://127.0.0.1:{servidor.server_address[1]}/vazio')
GLib.timeout_add_seconds(120, ao_esgotar)
Gtk.main()
sys.exit(saida['codigo'])
