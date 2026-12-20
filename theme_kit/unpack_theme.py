# -*- coding: utf-8 -*-
"""把固件内全部 LZPI 贴图导出为 PNG，并做往返校验。用法: python unpack_theme.py <明文bin> <输出目录>"""
import json
import os
import sys

import lzpi_codec as C

src, outdir = sys.argv[1], sys.argv[2]
os.makedirs(outdir, exist_ok=True)
d = open(src, "rb").read()
idx = []
for e in C.scan(d):
    img = C.decode(d, e)
    name = f"{e.off:06X}_{e.w}x{e.h}_{e.cf}.png"
    img.save(os.path.join(outdir, name))
    ok = None
    try:
        ok = len(C.encode(img, e, d)) == e.slot
    except ValueError as ex:
        ok = str(ex)
    idx.append(dict(offset=hex(e.off), cf=e.cf, w=e.w, h=e.h, clen=e.clen, slot=e.slot, png=name, repack=ok))
json.dump(idx, open(os.path.join(outdir, "index.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print(len(idx), "张已导出;", "重压可放入原槽位:", sum(1 for i in idx if i["repack"] is True))
for i in idx:
    if i["repack"] is not True:
        print("  放不下:", i)
