"""Serve the app under /reinvent2026/ like GitHub Pages does, to prove relative URLs hold.

Usage: python3 tools/serve_subpath.py [port] [root]   (root defaults to docs/)
"""
import functools
import http.server
import os
import sys

ROOT = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs")
PREFIX = "/reinvent2026"


class Handler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        if not path.startswith(PREFIX + "/"):
            return os.path.join(ROOT, "__missing__")
        return super().translate_path(path[len(PREFIX):])

    def log_message(self, *args):
        pass


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8743
http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Handler, directory=ROOT)).serve_forever()
