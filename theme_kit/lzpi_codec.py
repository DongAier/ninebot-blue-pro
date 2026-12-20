# -*- coding: utf-8 -*-
"""LZPI 贴图编解码（M95C+ MK2 左屏固件 / EVA02）。
结构（已用 EVA02 实测验证）：
  "LZPI"(4) + cf(4: 0c020800=RGB565, 0c060800=32bit BGRA) + w(u16) + h(u16)
  + "\x89miniLZO\r\n\x1a\n"(12)
  + u32 hdr=0x24, u32 clen, u32 adler32(压缩数据), u32 dlen, u32 adler32(原始像素),
    u32 adler32(从 magic 起到 dlen 校验字段止的 32 字节), u32 保留×3
  + LZO1X 压缩数据(clen 字节)
"""
import re
import struct
import zlib

from PIL import Image

import lzo_py

MAGIC = b"\x89miniLZO\r\n\x1a\n"
BPP = {"0c020800": 2, "0c060800": 4}


class Entry:
    def __init__(self, off, cf, w, h, f):
        self.off, self.cf, self.w, self.h, self.f = off, cf, w, h, f
        self.clen = f[1]
        self.slot = 48 + f[1]

    def __repr__(self):
        return f"<LZPI {self.off:#x} {self.cf} {self.w}x{self.h} clen={self.clen}>"


def scan(d: bytes):
    res = []
    for m in re.finditer(b"LZPI", d):
        o = m.start()
        if d[o + 12:o + 24] != MAGIC:
            continue
        cf = d[o + 4:o + 8].hex()
        if cf not in BPP:
            continue
        w, h = struct.unpack("<HH", d[o + 8:o + 12])
        f = struct.unpack("<9I", d[o + 24:o + 60])
        if f[0] != 0x24 or f[3] != w * h * BPP[cf]:
            continue
        res.append(Entry(o, cf, w, h, f))
    return res


def decode(d: bytes, e: Entry) -> Image.Image:
    body = d[e.off + 48:e.off + 48 + e.clen]
    assert zlib.adler32(body) == e.f[2], "压缩数据 adler 不符"
    raw = lzo_py.decompress(body)
    assert len(raw) == e.f[3] and zlib.adler32(raw) == e.f[4], "原始数据校验不符"
    if BPP[e.cf] == 2:
        return Image.frombytes("RGB", (e.w, e.h), raw, "raw", "BGR;16").convert("RGBA")
    return Image.frombytes("RGBA", (e.w, e.h), raw, "raw", "BGRA")


def to_raw(img: Image.Image, e: Entry) -> bytes:
    img = img.convert("RGBA")
    assert img.size == (e.w, e.h), f"尺寸应为 {e.w}x{e.h}"
    if BPP[e.cf] == 2:
        import numpy as np
        a = np.asarray(img.convert("RGB"), dtype=np.uint16)
        v = ((a[..., 0] >> 3) << 11) | ((a[..., 1] >> 2) << 5) | (a[..., 2] >> 3)
        return v.astype("<u2").tobytes()
    return img.tobytes("raw", "BGRA")


def encode(img: Image.Image, e: Entry, orig: bytes) -> bytes:
    """返回与原槽位等长的字节串；放不下抛 ValueError。"""
    raw = to_raw(img, e)
    body = lzo_py.compress(raw)
    assert lzo_py.decompress(body) == raw
    if 48 + len(body) > e.slot:
        raise ValueError(f"压缩后 {48 + len(body)} > 槽位 {e.slot}")
    hdr_a = struct.pack("<IIIII", 0x24, len(body), zlib.adler32(body), len(raw), zlib.adler32(raw))
    chk = zlib.adler32(MAGIC + hdr_a)
    keep = orig[e.off + 24 + 24:e.off + 48]  # 保留的 3 个标志字
    out = bytearray(orig[e.off:e.off + 12])
    out += MAGIC + hdr_a + struct.pack("<I", chk) + keep + body
    out += bytes(e.slot - len(out))
    return bytes(out)
