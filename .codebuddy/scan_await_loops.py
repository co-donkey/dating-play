# -*- coding: utf-8 -*-
"""扫描 js 文件中「循环块内含 await」的位置，用于定位串行慢循环"""
import re, os, io

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGETS = [
    'pages/index/index.js', 'utils/cloud.js', 'utils/warmBuddyLocal.js',
    'utils/poiLocal.js', 'utils/welcomeVideo.js', 'utils/backupInfo.js',
    'utils/cityCatalog.js', 'utils/table.js', 'utils/venueInfo.js', 'utils/poi.js',
    'pages/gymmap/gymmap.js', 'pages/register/register.js', 'app.js'
]
LOOP = re.compile(r'^\s*(for|while)\s*\(')
AWAIT = re.compile(r'\bawait\b')

for rel in TARGETS:
    p = os.path.join(ROOT, rel)
    if not os.path.exists(p):
        continue
    lines = io.open(p, encoding='utf-8').read().split('\n')
    hits = []
    for i, line in enumerate(lines):
        if not LOOP.match(line):
            continue
        # 粗略跟踪花括号深度，找到该循环块结束
        depth = line.count('{') - line.count('}')
        j = i + 1
        body = []
        while j < len(lines) and depth > 0 and j < i + 60:
            body.append(lines[j])
            depth += lines[j].count('{') - lines[j].count('}')
            j += 1
        aw = [(i + 1 + k, b.strip()[:110]) for k, b in enumerate(body) if AWAIT.search(b)]
        if aw:
            hits.append((i + 1, line.strip()[:100], aw[:3]))
    if hits:
        print('=== ' + rel + ' ===')
        for ln, head, aw in hits:
            print('  L%d %s' % (ln, head))
            for al, at in aw:
                print('      await L%d: %s' % (al, at))
