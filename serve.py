#!/usr/bin/env python3
"""Servidor local para desarrollo: como `python3 -m http.server` pero sin caché,
para que el navegador siempre cargue la última versión de los módulos JS.

Uso: python3 serve.py [puerto]   (por defecto 8000)
"""
import http.server
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    print(f"EscapeMe en http://localhost:{port}")
    http.server.ThreadingHTTPServer(("", port), NoCacheHandler).serve_forever()
