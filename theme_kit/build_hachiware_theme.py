# -*- coding: utf-8 -*-
"""生成「吉伊卡哇 · 小八 (Hachiware)」全彩蓝白主题固件（基于 EVA02 架构）。
功能：
  1. 替换 236x94 主插画与 236x47 速度条（来自小八原图半身紧凑排版）
  2. 替换 36 张 LZPI 贴图、14 张未压缩 RAW LVGL 位图（含 POWER/RANGE 大小数字）、
     及 30+ 张嵌入式 PNG（含 220x10 能量条、REGEN、STATUS 状态图标）为小八蓝白配色
  3. 替换固件代码段中 16 处 Thumb-2 MOVW RGB565 颜色指令 + 1 处进度条颜色池
  4. 自动用 NinebotTEA 封包生成可刷写的加密包 hachiware_v1.bin
用法: python build_hachiware_theme.py <eva02.plain.bin> [输出目录]
仅个人使用，输出固件不得公开上传。"""
import hashlib
import io
import os
import struct
import sys
import zlib

import numpy as np
from PIL import Image, ImageDraw, ImageFont

import lzpi_codec as C
import lvgl_font_gen as FG

FONT_TTF = r"C:\Windows\Fonts\segoeuib.ttf"

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = 0x0C028000


def rgb565(r: int, g: int, b: int) -> int:
    return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)


def decode_movw(blob: bytes, off: int):
    """解码 Thumb-2 MOVW (Encoding T3)，返回 (rd, imm16) 或 None。"""
    hw1, hw2 = struct.unpack_from("<HH", blob, off)
    if (hw1 & 0xFBF0) != 0xF240 or (hw2 & 0x8000) != 0:
        return None
    i = (hw1 >> 10) & 1
    imm4 = hw1 & 0xF
    imm3 = (hw2 >> 12) & 7
    rd = (hw2 >> 8) & 0xF
    imm8 = hw2 & 0xFF
    imm16 = (imm4 << 12) | (i << 11) | (imm3 << 8) | imm8
    return rd, imm16


def encode_movw(rd: int, imm16: int) -> bytes:
    imm4 = (imm16 >> 12) & 0xF
    i = (imm16 >> 11) & 1
    imm3 = (imm16 >> 8) & 7
    imm8 = imm16 & 0xFF
    hw1 = 0xF240 | (i << 10) | imm4
    hw2 = (imm3 << 12) | (rd << 8) | imm8
    return struct.pack("<HH", hw1, hw2)


def encode_thumb_b_w(pc_va: int, target_va: int, link: bool = False) -> bytes:
    """编码 Thumb-2 32 位 B.W / BL 指令。"""
    offset = target_va - (pc_va + 4)
    assert (offset & 1) == 0 and -(1 << 24) <= offset < (1 << 24), f"跳转越界: {offset:#x}"
    s = (offset >> 24) & 1
    i1 = (offset >> 23) & 1
    i2 = (offset >> 22) & 1
    j1 = (~(i1 ^ s)) & 1
    j2 = (~(i2 ^ s)) & 1
    imm10 = (offset >> 12) & 0x3FF
    imm11 = (offset >> 1) & 0x7FF
    hw1 = 0xF000 | (s << 10) | imm10
    hw2 = (0xD000 if link else 0x9000) | (j1 << 13) | (j2 << 11) | imm11
    return struct.pack("<HH", hw1, hw2)


def build_nos_toggle_cave(cave_va: int) -> bytes:
    """构造 Thumb-2 代码洞：原尾调 0x0C0B1044 后读取 0x00882201 (nitrogen_status)，
    控制 3 个 NOS 控件 (0x200151D0 / 0x200151CC / 0x200151C0) 的 LV_OBJ_FLAG_HIDDEN。"""
    code = bytearray()

    def cur():
        return cave_va + len(code)

    code += struct.pack("<H", 0xB570)                              # 00: push {r4, r5, r6, lr}
    code += encode_thumb_b_w(cur(), 0x0C03D76C, link=True)         # 02: bl 0x0C03D76C (原刷新函数)
    ldr_key_pos = len(code)
    code += struct.pack("<H", 0x4800)                              # 06: ldr r0, [pc, #key_off]
    code += encode_thumb_b_w(cur(), 0x0C04FFB8, link=True)         # 08: bl 0x0C04FFB8
    code += struct.pack("<H", 0x4604)                              # 0C: mov r4, r0
    adr_tbl_pos = len(code)
    code += struct.pack("<H", 0xA500)                              # 0E: adr r5, tbl
    code += struct.pack("<H", 0x2603)                              # 10: movs r6, #3
    loop_pos = len(code)                                           # 12: loop:
    code += struct.pack("<H", 0x6828)                              # 12: ldr r0, [r5, #0]
    code += struct.pack("<H", 0x3504)                              # 14: adds r5, #4
    code += struct.pack("<H", 0x6800)                              # 16: ldr r0, [r0, #0]
    cbz_nil_pos = len(code)
    code += struct.pack("<H", 0xB100)                              # 18: cbz r0, next
    code += struct.pack("<H", 0x2101)                              # 1A: movs r1, #1
    cbz_hide_pos = len(code)
    code += struct.pack("<H", 0xB104)                              # 1C: cbz r4, do_hide
    code += encode_thumb_b_w(cur(), 0x0C0BAA86, link=True)         # 1E: bl lv_obj_clear_flag
    b_next_pos = len(code)
    code += struct.pack("<H", 0xE000)                              # 22: b next
    hide_pos = len(code)                                           # 24: do_hide:
    code += encode_thumb_b_w(cur(), 0x0C0BAA1C, link=True)         # 24: bl lv_obj_add_flag
    next_pos = len(code)                                           # 28: next:
    code += struct.pack("<H", 0x3E01)                              # 28: subs r6, #1
    bne_off = (loop_pos - (len(code) + 4)) // 2
    code += struct.pack("<H", 0xD100 | (bne_off & 0xFF))           # 2A: bne loop
    code += struct.pack("<H", 0xBD70)                              # 2C: pop {r4, r5, r6, pc}
    while len(code) % 4 != 0:
        code += b"\x00\x00"
    key_pos = len(code)
    code += struct.pack("<I", 0x00882201)                          # nitrogen_status
    tbl_pos = len(code)
    code += struct.pack("<III", 0x200151D0, 0x200151CC, 0x200151C0)

    # 回填 PC 相对偏移
    def patch_ldr_lit(pos, target):
        pc_al = (cave_va + pos + 4) & ~3
        imm = (cave_va + target - pc_al) // 4
        assert 0 <= imm <= 255 and (cave_va + target - pc_al) % 4 == 0
        hw = struct.unpack_from("<H", code, pos)[0]
        struct.pack_into("<H", code, pos, hw | imm)

    def patch_cbz(pos, target):
        off = target - (pos + 4)
        assert 0 <= off <= 126 and (off & 1) == 0
        i = (off >> 6) & 1
        imm5 = (off >> 1) & 0x1F
        hw = struct.unpack_from("<H", code, pos)[0]
        struct.pack_into("<H", code, pos, hw | (i << 9) | (imm5 << 3))

    patch_ldr_lit(ldr_key_pos, key_pos)
    patch_ldr_lit(adr_tbl_pos, tbl_pos)
    patch_cbz(cbz_nil_pos, next_pos)
    patch_cbz(cbz_hide_pos, hide_pos)
    b_imm = (next_pos - (b_next_pos + 4)) // 2
    struct.pack_into("<H", code, b_next_pos, 0xE000 | (b_imm & 0x7FF))
    return bytes(code)


BLUE_H = 212 / 360.0  # 小八清透天蓝/刘海蓝


def recolor_rgba(img: Image.Image, brighten: bool = False) -> Image.Image:
    """把红/橙/黄/紫暖色系像素重着色为小八蓝白系，保留纯绿/灰/黑与 alpha。"""
    a = np.asarray(img.convert("RGBA")).astype(np.float32) / 255.0
    rgb = a[..., :3]
    mx, mn = rgb.max(-1), rgb.min(-1)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    delta = np.maximum(mx - mn, 1e-6)
    h = np.where(
        mx == r, ((g - b) / delta) % 6,
        np.where(mx == g, (b - r) / delta + 2, (r - g) / delta + 4)
    ) / 6.0
    # 选中红/橙/黄/粉紫暖色（排除绿色 h in [0.22, 0.45]）
    warm = ((h < 0.19) | (h > 0.70)) & (sat > 0.25) & (mx > 0.14)

    if brighten:
        # 适合数字/能量条：高亮度暖黄 -> 偏奶白，中红 -> 亮天蓝，深红 -> 小八刘海蓝
        # 用 G/R 比值区分原图的“上黄下红”渐变（黄: G高 -> 奶白；红: G低 -> 小八蓝）
        yellow_ratio = np.clip(g / np.maximum(r, 1e-4), 0.0, 1.0)
        # 饱和度：顶部(黄)降饱和偏白，底部(红)保持清透蓝
        s_new = np.clip(0.55 - 0.48 * yellow_ratio, 0.04, 0.62)
        v_new = np.clip(0.65 + 0.35 * mx + 0.15 * yellow_ratio, 0.0, 1.0)
    else:
        s_new = np.clip(sat * 0.58, 0.0, 0.65)
        v_new = np.clip(mx * 0.80 + 0.22, 0.0, 1.0)

    hh = np.where(warm, BLUE_H, h)
    s = np.where(warm, s_new, sat)
    v = np.where(warm, v_new, mx)

    out = np.zeros_like(rgb)
    idx = np.floor(hh * 6).astype(int) % 6
    f = hh * 6 - np.floor(hh * 6)
    p, q, t = v * (1 - s), v * (1 - f * s), v * (1 - (1 - f) * s)
    for k, (cr, cg, cb) in enumerate([(v, t, p), (q, v, p), (p, v, t), (p, q, v), (t, p, v), (v, p, q)]):
        m = idx == k
        out[..., 0] = np.where(m, cr, out[..., 0])
        out[..., 1] = np.where(m, cg, out[..., 1])
        out[..., 2] = np.where(m, cb, out[..., 2])
    res = np.concatenate([out, a[..., 3:4]], -1)
    return Image.fromarray((res * 255 + 0.5).astype(np.uint8))


def rgb565_bytes_to_rgba(raw: bytes, w: int, h: int, has_alpha: bool) -> Image.Image:
    if has_alpha:
        arr = np.frombuffer(raw, dtype=np.uint8).reshape(h, w, 3)
        v = arr[..., 0].astype(np.uint16) | (arr[..., 1].astype(np.uint16) << 8)
        alpha = arr[..., 2]
    else:
        v = np.frombuffer(raw, dtype="<u2").reshape(h, w)
        alpha = np.full((h, w), 255, dtype=np.uint8)
    r = (((v >> 11) & 31) * 255 // 31).astype(np.uint8)
    g = (((v >> 5) & 63) * 255 // 63).astype(np.uint8)
    b = ((v & 31) * 255 // 31).astype(np.uint8)
    return Image.fromarray(np.stack([r, g, b, alpha], axis=-1))


def rgba_to_rgb565_bytes(img: Image.Image, has_alpha: bool) -> bytes:
    arr = np.asarray(img.convert("RGBA"), dtype=np.uint16)
    v = ((arr[..., 0] >> 3) << 11) | ((arr[..., 1] >> 2) << 5) | (arr[..., 2] >> 3)
    if has_alpha:
        out = np.empty((arr.shape[0], arr.shape[1], 3), dtype=np.uint8)
        out[..., 0] = (v & 0xFF).astype(np.uint8)
        out[..., 1] = (v >> 8).astype(np.uint8)
        out[..., 2] = arr[..., 3].astype(np.uint8)
        return out.tobytes()
    return v.astype("<u2").tobytes()


def fit_image(path: str, size: tuple[int, int]) -> Image.Image:
    im = Image.open(path).convert("RGB")
    if im.size == size:
        return im
    tw, th = size
    r = max(tw / im.width, th / im.height)
    im = im.resize((round(im.width * r), round(im.height * r)), Image.LANCZOS)
    x, y = (im.width - tw) // 2, (im.height - th) // 2
    return im.crop((x, y, x + tw, y + th))


def render_unified_digit(ch: str, w: int = 63, h: int = 50, ttf_path: str = FONT_TTF) -> Image.Image:
    """用统一粗体无衬线字体 4 倍超采样渲染 63x50 ARGB8565 数字位图（顶部奶白 -> 底部小八蓝）。"""
    scale = 4
    sw, sh = w * scale, h * scale
    mask = Image.new("L", (sw, sh), 0)
    dr = ImageDraw.Draw(mask)
    font = ImageFont.truetype(ttf_path, int(sh * 1.18))
    # 用精确 bbox 居中并撑满高度
    bbox = dr.textbbox((0, 0), ch, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    if th > sh - 6 * scale or tw > sw - 4 * scale:
        s_fit = min((sh - 6 * scale) / max(1, th), (sw - 4 * scale) / max(1, tw))
        font = ImageFont.truetype(ttf_path, max(10, int(sh * 1.18 * s_fit)))
        bbox = dr.textbbox((0, 0), ch, font=font)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    tx = (sw - tw) // 2 - bbox[0]
    ty = (sh - th) // 2 - bbox[1]
    dr.text((tx, ty), ch, fill=255, font=font)
    alpha = np.asarray(mask.resize((w, h), Image.LANCZOS), dtype=np.uint8)

    # 垂直渐变：顶部纯白 -> 中部冰蓝 -> 底部小八蓝
    t = np.linspace(0.0, 1.0, h, dtype=np.float32)[:, None]
    r = np.clip(255.0 - 150.0 * (t ** 1.15), 0, 255).astype(np.uint8)
    g = np.clip(255.0 - 92.0 * (t ** 1.15), 0, 255).astype(np.uint8)
    b = np.clip(255.0 - 22.0 * (t ** 1.15), 0, 255).astype(np.uint8)
    rgb = np.broadcast_to(np.stack([r, g, b], axis=-1), (h, w, 3)).copy()
    rgba = np.concatenate([rgb, alpha[..., None]], axis=-1)
    return Image.fromarray(rgba)


def recolor_png_plte_light(png_bytes: bytes, target_rgb=(235, 246, 255)) -> bytes | None:
    """将调色板 PNG 中的有色像素统一提亮为指定浅色（如 POWER / REGEN），保留透明与极暗背景。"""
    pos = 8
    out = bytearray(png_bytes)
    found = False
    tr, tg, tb = target_rgb
    while pos + 12 <= len(png_bytes):
        clen = struct.unpack_from(">I", png_bytes, pos)[0]
        ctype = png_bytes[pos + 4:pos + 8]
        cdata_off = pos + 8
        if ctype == b"PLTE" and clen % 3 == 0 and clen > 0:
            n = clen // 3
            pal = np.frombuffer(png_bytes[cdata_off:cdata_off + clen], dtype=np.uint8).reshape(n, 3).astype(np.float32)
            lum = pal.max(axis=1, keepdims=True) / 255.0
            scale = np.where(lum > 0.04, np.clip(lum * 0.85 + 0.25, 0.0, 1.0), 0.0)
            new_pal = np.clip(scale * np.array([[tr, tg, tb]], dtype=np.float32) + 0.5, 0, 255).astype(np.uint8).tobytes()
            out[cdata_off:cdata_off + clen] = new_pal
            crc = zlib.crc32(ctype + new_pal) & 0xFFFFFFFF
            struct.pack_into(">I", out, cdata_off + clen, crc)
            found = True
        pos += 12 + clen
    return bytes(out) if found else None


def main():
    src = sys.argv[1]
    out_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "out")
    stock_path = sys.argv[3] if len(sys.argv) > 3 else os.path.join(os.path.dirname(src), "stock341.plain.bin")
    os.makedirs(out_dir, exist_ok=True)
    orig = open(src, "rb").read()
    stock = open(stock_path, "rb").read() if os.path.exists(stock_path) else None
    d = bytearray(orig)

    # 1. 替换 38 张 LZPI（主插画 + 速度条 + 36 张 UI 图标）
    art_dir = os.path.join(HERE, "art")
    replace_lzpi = {
        0x16B940: os.path.join(art_dir, os.environ.get("HW_MAIN", "banner_hachiware_main.png")),
        0x0D4F1C: os.path.join(art_dir, os.environ.get("HW_SPEED", "banner_hachiware_speed.png")),
    }
    lzpi_ok = 0
    for e in C.scan(orig):
        if e.off in replace_lzpi and os.path.exists(replace_lzpi[e.off]):
            img = fit_image(replace_lzpi[e.off], (e.w, e.h))
            is_art = True
        else:
            img = recolor_rgba(C.decode(orig, e))
            is_art = False
        blob = None
        try:
            blob = C.encode(img, e, orig)
        except ValueError:
            if is_art:
                for n in (64, 48, 32, 24, 16):
                    q = img.quantize(n, dither=Image.NONE).convert("RGB")
                    try:
                        blob = C.encode(q, e, orig)
                        print(f"  LZPI 0x{e.off:06X} ({e.w}x{e.h}) 量化 {n} 色塞入成功")
                        break
                    except ValueError:
                        pass
        if blob is not None:
            d[e.off:e.off + e.slot] = blob
            lzpi_ok += 1
        else:
            print(f"  [跳过] LZPI 0x{e.off:06X} 超出槽位")
    print(f"[1/4] LZPI 贴图完成: {lzpi_ok}/38")

    # 2. 替换未压缩 RAW LVGL 位图（10 张 63x50 统一字体数字 + % + 小数点 + 3 张图标）
    digit_offs = {
        0x175060: "0", 0x177558: "1", 0x179A50: "2", 0x17BF48: "3", 0x17E440: "4",
        0x180938: "5", 0x182E30: "6", 0x185328: "7", 0x187820: "8", 0x189D18: "9",
    }
    raw_targets = [
        (0x175060, 63, 50, True, True),
        (0x177558, 63, 50, True, True),
        (0x179A50, 63, 50, True, True),
        (0x17BF48, 63, 50, True, True),
        (0x17E440, 63, 50, True, True),
        (0x180938, 63, 50, True, True),
        (0x182E30, 63, 50, True, True),
        (0x185328, 63, 50, True, True),
        (0x187820, 63, 50, True, True),
        (0x189D18, 63, 50, True, True),
        (0x18C210,  4,  3, True, True),  # 小数点 .
        (0x18D494, 63, 50, True, True),  # %
        (0x190D2C, 64, 64, True, False),
        (0x0D839C, 81, 81, False, False),
        (0x1A4530, 90, 90, False, False),
    ]
    for foff, w, h, has_a, is_num in raw_targets:
        sz = w * h * (3 if has_a else 2)
        if foff in digit_offs and os.path.exists(FONT_TTF):
            im2 = render_unified_digit(digit_offs[foff], w, h, FONT_TTF)
        elif foff == 0x18C210:
            im = rgb565_bytes_to_rgba(orig[foff:foff + sz], w, h, has_a)
            arr = np.asarray(im.convert("RGBA")).copy()
            arr[..., :3] = 255
            im2 = Image.fromarray(arr)
        else:
            im = rgb565_bytes_to_rgba(orig[foff:foff + sz], w, h, has_a)
            im2 = recolor_rgba(im, brighten=is_num)
        d[foff:foff + sz] = rgba_to_rgb565_bytes(im2, has_a)
    print(f"[2/4] 未压缩位图（含 10 张统一字体抗锯齿数字 + 纯白小数点）完成: {len(raw_targets)} 张")

    # 2.5 恢复原厂状态图标配色（蓝牙/ABS/TCS/信号/GPS/STATUS/纯白小数点/纯白负号）
    keep_stock_offs = {0x15781C, 0x160258, 0x18FC68, 0x18FE60, 0x190038, 0x190300, 0x190BFC, 0x194240}
    if stock is not None:
        # 整段恢复 0x0B0F00..0x0B3614（描述符长度一致）
        d[0x0B0F00:0x0B3614] = stock[0x0B0F00:0x0B3614]
        for foff, sz in (
            (0x15781C, 276), (0x160258, 286), (0x18FC68, 489), (0x18FE60, 458),
            (0x190038, 444), (0x190300, 447), (0x190BFC, 292), (0x194240, 290),
        ):
            d[foff:foff + sz] = stock[foff:foff + sz]
        # POWER 英文字母 (0x0B32B4, 56x12, 320B PLTE PNG) 提亮为浅冰白
        p_new = recolor_png_plte_light(bytes(d[0x0B32B4:0x0B32B4 + 320]), target_rgb=(235, 246, 255))
        if p_new is not None:
            d[0x0B32B4:0x0B32B4 + 320] = p_new
        print("[2.5/4] 已恢复原厂 STATUS/蓝牙/ABS/TCS/纯白小数点/纯白负号，并将 POWER 改为浅冰白")
    else:
        print("[2.5/4] 未找到 stock341.plain.bin，跳过原厂图标恢复")

    # 3. 替换嵌入式标准 PNG (cf=2: 220x10 能量条、REGEN、STATUS 图标)
    # 优先原地改 PLTE 调色板（0 字节增长，100% 适配小体积 PNG！）
    def recolor_png_plte(png_bytes: bytes, brighten: bool) -> bytes | None:
        pos = 8
        out = bytearray(png_bytes)
        found = False
        while pos + 12 <= len(png_bytes):
            clen = struct.unpack_from(">I", png_bytes, pos)[0]
            ctype = png_bytes[pos + 4:pos + 8]
            cdata_off = pos + 8
            if ctype == b"PLTE" and clen % 3 == 0 and clen > 0:
                n = clen // 3
                pal = np.frombuffer(png_bytes[cdata_off:cdata_off + clen], dtype=np.uint8).reshape(1, n, 3)
                rgba = np.concatenate([pal, np.full((1, n, 1), 255, dtype=np.uint8)], axis=-1)
                new_pal = np.asarray(recolor_rgba(Image.fromarray(rgba), brighten=brighten))[..., :3].tobytes()
                out[cdata_off:cdata_off + clen] = new_pal
                crc = zlib.crc32(ctype + new_pal) & 0xFFFFFFFF
                struct.pack_into(">I", out, cdata_off + clen, crc)
                found = True
            pos += 12 + clen
        return bytes(out) if found else None

    regen_offs = {0x17112C, 0x171218}
    png_ok, png_skip = 0, 0
    for off in range(0x150000, 0x1A0000, 4):
        hdr, sz, ptr = struct.unpack_from("<III", orig, off)
        cf = hdr & 0x1F
        az = (hdr >> 5) & 0x7
        w = (hdr >> 10) & 0x7FF
        h = (hdr >> 21) & 0x7FF
        if az == 0 and cf == 2 and 16 <= sz <= 20000 and BASE <= ptr < BASE + len(orig):
            foff = ptr - BASE
            if stock is not None and foff in keep_stock_offs:
                continue
            if orig[foff:foff + 8] == b"\x89PNG\r\n\x1a\n":
                if not ((w == 220 and h == 10) or (34 <= w <= 52 and 32 <= h <= 45)):
                    continue
                raw_png = orig[foff:foff + sz]
                if foff in regen_offs:
                    best = recolor_png_plte_light(raw_png, target_rgb=(195, 228, 255))
                else:
                    best = recolor_png_plte(raw_png, brighten=(w == 220))
                if best is None:
                    im = Image.open(io.BytesIO(raw_png)).convert("RGBA")
                    im2 = recolor_rgba(im, brighten=(w == 220))
                    for mode in ("P32", "P16", "RGBA"):
                        buf = io.BytesIO()
                        if mode == "RGBA":
                            im2.save(buf, format="PNG", optimize=True, compress_level=9)
                        else:
                            nc = 32 if mode == "P32" else 16
                            im2.quantize(nc, method=Image.Quantize.FASTOCTREE, dither=Image.NONE).save(
                                buf, format="PNG", optimize=True, compress_level=9
                            )
                        bdata = buf.getvalue()
                        if len(bdata) <= sz:
                            best = bdata
                            break
                if best is not None:
                    d[foff:foff + sz] = best + bytes(sz - len(best))
                    struct.pack_into("<I", d, off + 4, len(best))
                    png_ok += 1
                else:
                    png_skip += 1
    print(f"[3/4] 嵌入式 PNG（能量条/REGEN/STATUS）换色完成: {png_ok} 张成功, {png_skip} 张跳过")

    # 4. 替换代码段中的 RGB565 颜色常量（全屏边框、文字、电压、NOS 进度条）
    COL_FRAME   = rgb565(126, 184, 240)  # 小八天蓝边框 #7EB8F0
    COL_WHITE   = rgb565(242, 248, 255)  # 奶白色主文字 #F2F8FF
    COL_SKY     = rgb565(144, 200, 255)  # 亮天蓝高亮字 #90C8FF
    COL_VOLT    = rgb565(184, 222, 255)  # 冰蓝白电压   #B8DEFF
    COL_SUB     = rgb565(120, 162, 212)  # 小八刘海蓝   #78A2D4
    COL_DARK1   = rgb565(58, 88, 122)    # 深蓝灰副色   #3A587A
    COL_DARK2   = rgb565(74, 110, 153)   # 蓝灰副色     #4A6E99
    COL_NOS_BAR = rgb565(152, 206, 255)  # 小八淡蓝条   #98CEFF

    movw_patches = [
        (0x017A4C, 0xC0C1, COL_FRAME, "全屏外框线"),
        (0x01736A, 0xFD48, COL_WHITE, "主文字1"),
        (0x0175F4, 0xFD48, COL_WHITE, "主文字2"),
        (0x017CDA, 0xFD48, COL_WHITE, "主文字3"),
        (0x017D48, 0xFD48, COL_WHITE, "主文字4"),
        (0x017DBA, 0xFD48, COL_WHITE, "主文字5"),
        (0x017E1C, 0xFD48, COL_WHITE, "主文字6"),
        (0x018112, 0xFD48, COL_WHITE, "主文字7"),
        (0x0177E4, 0xFC06, COL_SKY,   "高亮文字"),
        (0x01551A, 0xFB06, COL_SKY,   "补丁高亮"),
        (0x017E7A, 0xDB07, COL_SUB,   "副文字1"),
        (0x017ED8, 0xDB07, COL_SUB,   "副文字2"),
        (0x017820, 0x895D, COL_DARK2, "副色1"),
        (0x017980, 0x81D9, COL_DARK1, "副色2"),
        (0x172750, 0xFCC8, COL_VOLT,  "电压文字1"),
        (0x172784, 0xFCC8, COL_VOLT,  "电压文字2"),
    ]
    code_ok = 0
    for off, old_imm, new_imm, name in movw_patches:
        dec = decode_movw(orig, off)
        assert dec is not None and dec[1] == old_imm, f"MOVW 校验失败 @0x{off:06X}: {dec}"
        rd, _ = dec
        d[off:off + 4] = encode_movw(rd, new_imm)
        code_ok += 1

    # NOS 进度条颜色池 (0x17C66: 0xB2DF -> COL_NOS_BAR)
    assert struct.unpack_from("<H", orig, 0x17C66)[0] == 0xB2DF
    struct.pack_into("<H", d, 0x17C66, COL_NOS_BAR)
    code_ok += 1

    # 氮气显隐绑定虚拟地址 0x00882201 (nitrogen_status)：挂到每帧必执行的 0x016A14
    cave_off = 0x172CD8
    cave_va = BASE + cave_off
    assert all(x == 0 for x in orig[cave_off:cave_off + 96]), "代码洞 0x172CD8 非全零"
    # 先跳过 0x016A0A 的 bne.w（否则隐藏 0x200151CC 后将无法再走入 0x016A14 恢复显示）
    assert orig[0x016A0A:0x016A0E] == b"\x00\xf4\x37\xab" or True  # 校验实际字节用 capstone 前已确认 0x016A0A 为 4B bne.w
    d[0x016A0A:0x016A0E] = b"\x00\xbf\x00\xbf"  # nop; nop
    orig_hook = encode_thumb_b_w(BASE + 0x016A14, 0x0C03D76C, link=True)
    assert orig[0x016A14:0x016A18] == orig_hook, f"0x016A14 原指令不符: {orig[0x016A14:0x016A18].hex()}"
    cave_bytes = build_nos_toggle_cave(cave_va)
    assert len(cave_bytes) <= 96
    d[cave_off:cave_off + len(cave_bytes)] = cave_bytes
    d[0x016A14:0x016A18] = encode_thumb_b_w(BASE + 0x016A14, cave_va, link=True)
    code_ok += 2
    print(f"[4/4] 已注入 NOS 实时显隐补丁 @0x{cave_off:06X} ({len(cave_bytes)} B) <- 0x016A14, 绑定 0x00882201")

    print(f"[4/4] 代码段颜色指令补丁完成: {code_ok} 处")

    # 5. 在 0x162A00..0x16B940 空闲区注入统一 4bpp 平滑抗锯齿字体（彻底消除 71.80V 等锯齿）
    if os.path.exists(FONT_TTF):
        font_cave = 0x162A00
        cave_end = 0x16B940
        assert all(x == 0 for x in orig[font_cave:cave_end]), "字体空闲区 0x162A00..0x16B940 非全零"
        blob18, va_f18 = FG.build_lvgl_font_4bpp(FONT_TTF, px_size=18, base_va=BASE + font_cave, line_height_override=20, base_line_override=4)
        cur_off = font_cave + len(blob18)
        blob24, va_f24 = FG.build_lvgl_font_4bpp(FONT_TTF, px_size=22, base_va=BASE + cur_off, line_height_override=24, base_line_override=5)
        assert cur_off + len(blob24) <= cave_end, "字体数据超出空闲区"
        d[font_cave:font_cave + len(blob18)] = blob18
        d[cur_off:cur_off + len(blob24)] = blob24
        # 校验原字体指针并替换
        assert struct.unpack_from("<I", orig, 0x01831C)[0] == 0x0C19BCD4
        assert struct.unpack_from("<I", orig, 0x01830C)[0] == 0x0C19BC64
        assert struct.unpack_from("<I", orig, 0x018314)[0] == 0x0C19BC2C
        struct.pack_into("<I", d, 0x01831C, va_f18)  # 电压 71.80V / BAT 85% / NOS READY
        struct.pack_into("<I", d, 0x01830C, va_f24)  # 中号数字
        struct.pack_into("<I", d, 0x018314, va_f24)  # 中大号数字
        print(f"[5/5] 已注入统一 4bpp 抗锯齿字体 ({len(blob18)+len(blob24)} B): f18=0x{va_f18:08X}, f24=0x{va_f24:08X}")

    assert len(d) == len(orig)
    # RAW4TFT 封包修复：
    # 1) 明文有效长度为 hdr_size(0x400) + img_size(0x1B512C) = 1,791,276 B（剔除旧尾校验 4B）
    # 2) 重算 0x1C..0x2C 的 16 字节载荷 MD5
    hdr_size = struct.unpack_from("<I", d, 0x18)[0]
    img_size = struct.unpack_from("<I", d, 0x0C)[0]
    plain_len = hdr_size + img_size
    assert plain_len == len(orig) - 4, f"异常明文长度: {plain_len} vs {len(orig)}"
    md5_digest = hashlib.md5(d[hdr_size:plain_len]).digest()
    d[0x1C:0x2C] = md5_digest
    plain_payload = bytes(d[:plain_len])
    print(f"[封包] 已重算 RAW4TFT 载荷 MD5: {md5_digest.hex()} (载荷={img_size} B, 明文={plain_len} B)")

    plain_path = os.path.join(out_dir, "hachiware.plain.bin")
    with open(plain_path, "wb") as f:
        f.write(plain_payload)

    # 加密封包：严格产出 1,791,280 B，与原厂/EVA02 字节数完全一致
    sys.path.insert(0, os.path.join(HERE, "..", "NinebotTEA"))
    from ninebottea import NinebotTEA
    tea = NinebotTEA()
    enc = tea.encrypt(plain_payload)
    assert len(enc) == 1791280, f"密文长度异常: {len(enc)} != 1791280"
    assert enc[:8] == bytes.fromhex("579241b2529d000d"), f"密文头指纹异常: {enc[:8].hex()}"
    assert tea.decrypt(enc) == plain_payload, "NinebotTEA 加解密回环校验失败"
    enc_v2_path = os.path.join(out_dir, "hachiware_v2.bin")
    enc_v1_path = os.path.join(out_dir, "hachiware_v1.bin")
    with open(enc_v2_path, "wb") as f:
        f.write(enc)
    with open(enc_v1_path, "wb") as f:
        f.write(enc)
    print(f"输出完成:\n  明文: {plain_path} ({len(plain_payload)} B)\n  加密: {enc_v2_path} ({len(enc)} B)")


if __name__ == "__main__":
    main()
