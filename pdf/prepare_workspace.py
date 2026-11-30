"""Build the standalone reader from maintained source files."""
from pathlib import Path
import base64
import re
root = Path(__file__).parent
read = lambda name: (root / name).read_text(encoding='utf-8')

def top_level_blocks(css):
    """Yield (selector, body) for each top-level rule, honouring nested braces."""
    css = re.sub(r'/\*.*?\*/', '', css, flags=re.S)
    i, n = 0, len(css)
    while i < n:
        j = css.find('{', i)
        if j < 0:
            return
        depth, k = 1, j + 1
        while depth:
            depth += {'{': 1, '}': -1}.get(css[k], 0)
            k += 1
        yield css[i:j].strip(), css[j:k]
        i = k

def pdfjs_text_layer_css():
    """The reader only uses PDF.js TextLayer; inline that rule instead of the whole 160 KB viewer sheet."""
    blocks = [sel + body for sel, body in top_level_blocks(read('vendor/pdfjs/web/pdf_viewer.css')) if sel == '.textLayer']
    assert blocks, 'PDF.js .textLayer rule not found'
    return blocks[0]

def minify_css(css):
    """Whitespace/comment minifier that never touches string contents or required spaces in values."""
    out, i, n = [], 0, len(css)
    while i < n:
        ch = css[i]
        if ch in '"\'':
            j = i + 1
            while j < n and css[j] != ch:
                j += 2 if css[j] == '\\' else 1
            out.append(css[i:j + 1]); i = j + 1; continue
        if css.startswith('/*', i):
            i = css.find('*/', i + 2) + 2; continue
        if ch.isspace():
            while i < n and css[i].isspace():
                i += 1
            prev = out[-1][-1] if out and out[-1] else ''
            nxt = css[i] if i < n else ''
            if prev in '{};,' or nxt in '{};' or not prev or not nxt:
                continue
            out.append(' '); continue
        out.append(ch); i += 1
    return ''.join(out).replace(';}', '}')

js = '\n'.join(read(name) for name in ('reader-core.js', 'reader-zoom.js', 'reader-search-layout.js', 'touch.js', 'controls.js', 'image-export-core.js', 'image-export.js', 'workspace.js', 'page-navigator.js'))
js += "\nif(new URLSearchParams(location.search).get('perf')==='1')import('./tests/perf-probe.js').then(m=>m.installPdfPerfProbe({panes,renderQueue}));\n"
(root / 'app.js').write_text(js, encoding='utf-8')
shell = read('shell.html')
for part in ('toolbar', 'main', 'search', 'overlays'):
    shell = shell.replace('<!-- READER_' + part.upper() + ' -->', read('reader-' + part + '.html'))
for name in ('vendor/pdfjs/web/pdf_viewer.css', 'reader.css', 'workspace.css', 'design-system.css'):
    css = pdfjs_text_layer_css() if name.startswith('vendor/') else read(name)
    if name == 'design-system.css':
        data = base64.b64encode((root / 'fonts/nunito-latin.woff2').read_bytes()).decode('ascii')
        css = css.replace("url('fonts/nunito-latin.woff2')", "url('data:font/woff2;base64," + data + "')")
    shell = shell.replace('<link rel="stylesheet" href="' + name + '">', '<style>' + minify_css(css) + '</style>')
shell = shell.replace('<script type="module" src="app.js"></script>', '<script type="module">\n' + js + '\n</script>')
(root / 'index.html').write_text(shell, encoding='utf-8')
print(f'Built standalone index.html ({len(shell.encode()) // 1024} KB) and app.js.')
