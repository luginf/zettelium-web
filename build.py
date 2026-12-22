#!/usr/bin/env python3
"""Assembles src/ modules into a single zettelium.html file."""
import sys, os, subprocess

BASE = os.path.join(os.path.dirname(__file__), 'src')

# Load order — each module assigns to global consts, no ES modules (see
# PLAN.md section 1: same no-bundler convention as writhdeck-web).
JS_ORDER = [
    'schemes.js',
    'icons.js',
    'i18n.js',
    'help.js',
    'storage.js',
    'fsa.js',
    'webdav.js',
    'txt2tags/regexes.js',
    'txt2tags/custom.js',
    'txt2tags/ast.js',
    'txt2tags/inline.js',
    'txt2tags/parser.js',
    'txt2tags/render.js',
    'txt2tags/summary.js',
    'txt2tags/toc.js',
    'txt2tags/checklist.js',
    'zettelkasten.js',
    'graph.js',
    'crypto.js',
    'editor-formatting.js',
    'math-eval.js',
    'tags.js',
    'ini.js',
    'preview-style.js',
    'state.js',
    'plugin-settings.js',
    'attachments.js',
    'images.js',
    'image-manager.js',
    'highlight.js',
    'index.js',
    'themes.js',
    'backup.js',
    'plugins.js',
    'plugin-timer.js',
    'plugin-catalog.js',
    'repositories.js',
    'settings.js',
    'theme-editor.js',
    'tabs.js',
    'browser.js',
    'graph-view.js',
    'editor-plugins.js',
    'editor-note-ops.js',
    'editor.js',
    'app.js',
]

def read(name):
    with open(os.path.join(BASE, name), encoding='utf-8') as f:
        return f.read()

def minify_js(code):
    """Runs the assembled bundle through terser (compress+mangle, no --toplevel
    so global module names like Editor/State/Index stay intact)."""
    try:
        result = subprocess.run(
            ['terser', '--compress', '--mangle', '--comments', 'false'],
            input=code, capture_output=True, text=True)
    except FileNotFoundError:
        sys.exit("build.py: 'terser' not found on PATH — install it "
                  "(e.g. `npm install -g terser`) or build with `make debug` "
                  "for an unminified zettelium.html.")
    if result.returncode != 0:
        sys.exit(f"build.py: terser minification failed:\n{result.stderr}")
    return result.stdout

template = read('template.html')
import base64
with open(os.path.join(BASE, 'favicon.png'), 'rb') as f:
    favicon = 'data:image/png;base64,' + base64.b64encode(f.read()).decode('ascii')
with open(os.path.join(BASE, 'logo.png'), 'rb') as f:
    logo = 'data:image/png;base64,' + base64.b64encode(f.read()).decode('ascii')
style    = read('style.css')
script   = '\n\n'.join(read(js) for js in JS_ORDER)

if '--debug' not in sys.argv:
    script = minify_js(script)

result = (template
    .replace('{{FAVICON}}', favicon)
    .replace('{{LOGO}}', logo)
    .replace('{{STYLE}}',  style)
    .replace('{{SCRIPT}}', script))
sys.stdout.write(result)
