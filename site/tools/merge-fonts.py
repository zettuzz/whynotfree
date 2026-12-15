# Merge the latin + vietnamese subsets of Be Vietnam Pro into one woff2 per weight (run once; output goes to site/src/fonts).
# python site/tools/merge-fonts.py
import os
from fontTools.ttLib import TTFont
from fontTools.merge import Merger, Options

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, 'engine', 'fonts')
OUT = os.path.join(ROOT, 'site', 'src', 'fonts')
os.makedirs(OUT, exist_ok=True)
for w in (400, 800):
    parts = [os.path.join(SRC, f'be-vietnam-pro-{s}-{w}-normal.woff2') for s in ('latin', 'vietnamese')]
    tmp = []
    for i, p in enumerate(parts):
        f = TTFont(p); f.flavor = None
        t = os.path.join(OUT, f'_tmp{i}.ttf'); f.save(t); tmp.append(t)
    m = Merger(options=Options(drop_tables=['vhea', 'vmtx']))
    font = m.merge(tmp)
    font.flavor = 'woff2'
    dst = os.path.join(OUT, f'be-vietnam-pro-{w}.woff2')
    font.save(dst)
    for t in tmp: os.remove(t)
    print(dst, os.path.getsize(dst))
