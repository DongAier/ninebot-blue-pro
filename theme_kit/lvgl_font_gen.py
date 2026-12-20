# -*- coding: utf-8 -*-
"""纯 Python + Pillow 的 LVGL v8 4bpp 平滑抗锯齿字体生成器。
生成的二进制结构严格对齐固件中的 lv_font_t (0x0C0C9D75 / 0x0C0C9D29)。"""
import struct
from PIL import Image, ImageDraw, ImageFont

GET_GLYPH_DSC_VA = 0x0C0C9D75
GET_GLYPH_BMP_VA = 0x0C0C9D29


def _align4(buf: bytearray) -> None:
    while len(buf) % 4 != 0:
        buf.append(0)


def build_lvgl_font_4bpp(
    ttf_path: str,
    px_size: int,
    base_va: int,
    start_char: int = 0x20,
    end_char: int = 0x7E,
    line_height_override: int | None = None,
    base_line_override: int | None = None,
) -> tuple[bytes, int]:
    """编译 ASCII 范围 [start_char, end_char] 的 4bpp 抗锯齿 LVGL v8 字体。
    返回 (blob_bytes, lv_font_t_va)。"""
    font = ImageFont.truetype(ttf_path, px_size)
    ascent, descent = font.getmetrics()
    line_height = line_height_override if line_height_override is not None else (ascent + descent)
    base_line = base_line_override if base_line_override is not None else descent

    bmp_data = bytearray()
    # gid 0 保留项
    glyph_dscs: list[tuple[int, int, int, int, int, int]] = [(0, 0, 0, 0, 0, 0)]

    for cp in range(start_char, end_char + 1):
        ch = chr(cp)
        adv_px = font.getlength(ch)
        adv_fp4 = min(4095, max(0, round(adv_px * 16)))

        # 用临时画布渲染单个字符（anchor="ls" 让基线精准落在 baseline_y）
        cw = max(8, int(px_size * 2) + 8)
        ch_h = max(8, int(px_size * 2) + 8)
        origin_x = 4
        baseline_y = int(px_size * 1.4)

        img = Image.new("L", (cw, ch_h), 0)
        dr = ImageDraw.Draw(img)
        dr.text((origin_x, baseline_y), ch, fill=255, font=font, anchor="ls")

        bbox = img.getbbox()
        if bbox is None:
            glyph_dscs.append((0, adv_fp4, 0, 0, 0, 0))
            continue

        x0, y0, x1, y1 = bbox
        bw, bh = x1 - x0, y1 - y0
        crop = img.crop(bbox)
        pixels = list(crop.getdata())

        # 4bpp MSB-first 紧凑打包（不按行补齐）
        bidx = len(bmp_data)
        assert bidx < (1 << 20), "bitmap_index 溢出 20 bit"
        n_pix = len(pixels)
        for i in range(0, n_pix, 2):
            hi = pixels[i] >> 4
            lo = (pixels[i + 1] >> 4) if (i + 1 < n_pix) else 0
            bmp_data.append((hi << 4) | lo)

        ofs_x = max(-128, min(127, x0 - origin_x))
        # LVGL ofs_y: 字形底边相对基线的偏移（基线以上为正，以下为负）
        ofs_y = max(-128, min(127, baseline_y - y1))
        glyph_dscs.append((bidx, adv_fp4, bw, bh, ofs_x, ofs_y))

    blob = bytearray()

    # 1. glyph_bitmap
    bmp_va = base_va + len(blob)
    blob += bmp_data
    _align4(blob)

    # 2. glyph_dsc (每项 8 字节)
    gdsc_va = base_va + len(blob)
    for bidx, adv_fp4, bw, bh, ox, oy in glyph_dscs:
        w0 = (bidx & 0xFFFFF) | ((adv_fp4 & 0xFFF) << 20)
        blob += struct.pack("<IBBbb", w0, bw, bh, ox, oy)
    _align4(blob)

    # 3. cmaps (1 项 FORMAT0_TINY, 严格 20 字节)
    cmaps_va = base_va + len(blob)
    count = end_char - start_char + 1
    blob += struct.pack(
        "<IHHIIHBx",
        start_char,
        count,
        1,   # glyph_id_start
        0,   # unicode_list
        0,   # glyph_id_ofs_list
        0,   # list_length
        2,   # LV_FONT_FMT_TXT_CMAP_FORMAT0_TINY
    )
    assert len(blob) % 4 == 0

    # 4. lv_font_fmt_txt_dsc_t (严格 24 字节，末尾 +20 为 cache=0 指针)
    fmt_dsc_va = base_va + len(blob)
    # bitfield: cmap_num:9 | bpp:4 | kern_classes:1 | bitmap_format:2
    flags = (1 & 0x1FF) | (4 << 9) | (0 << 14)
    blob += struct.pack("<IIIIHHI", bmp_va, gdsc_va, cmaps_va, 0, 0, flags, 0)
    assert len(blob) % 4 == 0

    # 5. lv_font_t (严格 28 字节，含末尾 user_data=0)
    font_va = base_va + len(blob)
    blob += struct.pack(
        "<IIhhBBBBIII",
        GET_GLYPH_DSC_VA,
        GET_GLYPH_BMP_VA,
        line_height,
        base_line,
        0,     # subpx
        254,   # underline_position (-2 as u8)
        1,     # underline_thickness
        0,     # pad
        fmt_dsc_va,
        0,     # fallback
        0,     # user_data
    )
    _align4(blob)
    return bytes(blob), font_va
