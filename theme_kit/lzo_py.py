# -*- coding: utf-8 -*-
"""纯 Python 实现的 LZO1X 解压 / 压缩（输出流与 minilzo 解压器兼容）。
压缩器为简易贪心 + 3 字节哈希，不追求极致压缩率，只保证正确。"""


def decompress(src: bytes, max_out: int = 1 << 24) -> bytes:
    src = bytes(src)
    ip = 0
    out = bytearray()
    t = src[0]
    if t > 17:
        ip = 1
        n = t - 17
        out += src[ip:ip + n]
        ip += n
        state = 4 if n >= 4 else n
    else:
        state = 0
    while True:
        t = src[ip]
        ip += 1
        if t < 16:
            if state == 0:
                if t == 0:
                    n = 15
                    while src[ip] == 0:
                        n += 255
                        ip += 1
                    n += src[ip]
                    ip += 1
                    t = n
                n = t + 3
                out += src[ip:ip + n]
                ip += n
                state = 4
                continue
            elif state < 4:
                dist = 1 + (t >> 2) + (src[ip] << 2)
                ip += 1
                length = 2
            else:
                dist = 2049 + (t >> 2) + (src[ip] << 2)
                ip += 1
                length = 3
            lit = t & 3
        elif t >= 64:
            dist = 1 + ((t >> 2) & 7) + (src[ip] << 3)
            ip += 1
            length = (t >> 5) + 1
            lit = t & 3
        elif t >= 32:
            l = t & 31
            if l == 0:
                l = 31
                while src[ip] == 0:
                    l += 255
                    ip += 1
                l += src[ip]
                ip += 1
            length = l + 2
            b0, b1 = src[ip], src[ip + 1]
            ip += 2
            dist = 1 + (b0 >> 2) + (b1 << 6)
            lit = b0 & 3
        else:
            l = t & 7
            if l == 0:
                l = 7
                while src[ip] == 0:
                    l += 255
                    ip += 1
                l += src[ip]
                ip += 1
            length = l + 2
            b0, b1 = src[ip], src[ip + 1]
            ip += 2
            x = ((t & 8) << 11) + (b0 >> 2) + (b1 << 6)
            if x == 0:
                return bytes(out)  # EOF 标记
            dist = 16384 + x
            lit = b0 & 3
        if dist > len(out):
            raise ValueError("LZO: 距离越界")
        for _ in range(length):
            out.append(out[-dist])
        if lit:
            out += src[ip:ip + lit]
            ip += lit
        state = lit
        if len(out) > max_out:
            raise ValueError("LZO: 输出过大")


def _ext_len(base_max: int, length: int, out: bytearray):
    """长度扩展编码：length 已减去 base_max。"""
    n = length
    while n > 255:
        out.append(0)
        n -= 255
    out.append(n)


CHAIN = 96


def compress(data: bytes) -> bytes:
    data = bytes(data)
    n = len(data)
    out = bytearray()
    table = {}
    i = 0
    lit_start = 0
    prev_lit_pos = -1  # 上一条匹配指令中承载"尾随字面量数"的字节位置
    have_prev = False

    def flush_literals(upto, final=False):
        nonlocal prev_lit_pos, have_prev
        L = upto - lit_start
        if L == 0:
            return
        if have_prev and L <= 3:
            out[prev_lit_pos] |= L
            out.extend(data[lit_start:upto])
            return
        if not have_prev and len(out) == 0 and L <= 238:
            out.append(L + 17)
        elif L <= 18:
            out.append(L - 3)
        else:
            out.append(0)
            _ext_len(0, L - 18, out)
        out.extend(data[lit_start:upto])

    while i < n - 3:
        key = data[i:i + 3]
        lst = table.setdefault(key, [])
        best_len = 0
        cand = -1
        lim = n - i
        for c in reversed(lst[-CHAIN:]):
            if i - c > 49151:
                break
            m = 3
            while m < lim and data[c + m] == data[i + m]:
                m += 1
            if m > best_len or (m == best_len and False):
                best_len, cand = m, c
                if m >= 273:
                    break
        lst.append(i)
        ok = False
        if best_len >= 3:
            dist = i - cand
            if dist <= 2048 and best_len <= 8:
                kind = 2
                ok = True
            elif dist <= 16384:
                kind = 3
                ok = True
            elif best_len >= 4:
                kind = 4
                ok = True
        if not ok:
            i += 1
            continue
        flush_literals(i)
        m = best_len
        if kind == 2:
            d = dist - 1
            out.append(((m - 1) << 5) | ((d & 7) << 2))
            prev_lit_pos = len(out) - 1
            out.append(d >> 3)
        elif kind == 3:
            d = dist - 1
            if m - 2 <= 31:
                out.append(32 | (m - 2))
            else:
                out.append(32)
                _ext_len(31, m - 2 - 31, out)
            out.append((d & 63) << 2)
            prev_lit_pos = len(out) - 1
            out.append(d >> 6)
        else:
            x = dist - 16384
            if m - 2 <= 7:
                out.append(16 | ((x >> 14) << 3) | (m - 2))
            else:
                out.append(16 | ((x >> 14) << 3))
                _ext_len(7, m - 2 - 7, out)
            out.append((x & 63) << 2)
            prev_lit_pos = len(out) - 1
            out.append((x >> 6) & 255)
        have_prev = True
        for j in range(i + 1, min(i + m, n - 3)):
            table.setdefault(data[j:j + 3], []).append(j)
        i += m
        lit_start = i
    flush_literals(n)
    out += b"\x11\x00\x00"
    return bytes(out)


if __name__ == "__main__":
    import os, random
    random.seed(1)
    for k in range(200):
        L = random.randint(0, 5000)
        base = bytes(random.choice([0, 1, 2, 255]) for _ in range(random.randint(1, 50)))
        d = (base * (L // len(base) + 1))[:L]
        d = bytearray(d)
        for _ in range(random.randint(0, 30)):
            if d:
                d[random.randrange(len(d))] = random.randrange(256)
        d = bytes(d) + os.urandom(random.randint(0, 40))
        assert decompress(compress(d)) == d, k
    print("lzo_py 自测通过")

