#!/usr/bin/env python3
"""text_probe.py — 探测 odin-sphere-port 的 .txt / .fms 文本容器（纯标准库）。

识别容器、编码与记录边界，导出结构化 JSON（条目序号 / 文本 / 控制码）。
用法:
    python3 -I tools/text_probe.py data/dump/cpk/Odin2_OR [--out data/work/text]
    python3 -I tools/text_probe.py FILE.txt FILE.fms

实测格式见 docs/10-文本格式笔记.md:
  .txt  A: 0x40 头, count@0x10       B: 0x30 头, count@0x00   （CP932, NUL 分隔）
  .fms  FMSB: 0x20 头, count@0x14    ZERO: 0x10 头, count@0x04  （UTF-8, NUL 分隔）
"""
import argparse
import json
import os
import re
import struct
import sys

KANA = re.compile(r'[ぁ-ヿ]')
CJK = re.compile(r'[㐀-鿿]')
HALF_KANA = re.compile(r'[｡-ﾟ]')
TOKEN = re.compile(r'@[A-Za-z](?:\([^)]*\))?')
WORD = struct.Struct('<I')

# 编码候选的内部优先级：同分时 UTF-8 优先（结构性多字节比猜测可靠）
_PRIORITY = {'utf-8': 0, 'cp932': 1, 'shift_jis': 2, 'utf-16-le': 3, 'utf-16-be': 4}


def _u32(b, off):
    return WORD.unpack_from(b, off)[0] if off + 4 <= len(b) else 0


def _zero_words(b, start, end):
    return all(_u32(b, i) == 0 for i in range(start, end, 4))


def _plausibility(s):
    """按字符分布给解码结果打分：假名/汉字加分，半角片假名与控制符扣分。"""
    if not s:
        return 0.0, {}
    printable = sum(1 for c in s if c.isprintable() or c in '\r\n\t')
    stats = {
        'hira_kana': len(KANA.findall(s)),
        'cjk': len(CJK.findall(s)),
        'half_kana': len(HALF_KANA.findall(s)),
        'printable': round(printable / len(s), 3),
    }
    score = 4 * stats['hira_kana'] + 2 * stats['cjk'] + 10 * stats['printable']
    score -= 6 * stats['half_kana']
    score -= 5 * sum(1 for c in s if ord(c) < 0x20 and c not in '\r\n\t')
    return score, stats


def _utf8_prefix(data):
    """解出 UTF-8 可读前缀，返回 (text, 丢弃的尾部字节数)；无效开头返回 (None, 0)。"""
    try:
        return data.decode('utf-8'), 0
    except UnicodeDecodeError as e:
        if e.start == 0:
            return None, 0
        try:
            return data[:e.start].decode('utf-8'), len(data) - e.start
        except UnicodeDecodeError:
            return None, 0


def _cand_key(cand):
    """同分时：低优先级数字、较小 head skip 胜出。"""
    return (cand[0], -cand[1], -cand[2])


def detect_encoding(data, recover_head=False):
    """返回 dict: encoding/text/evidence/head_skipped/tail_skipped。

    只用「严格解码通过 + 字符分布」判定，不做盲猜。recover_head 允许跳过
    开头最多 16 字节（PATCH1_RE 文本文件整体前移 16 字节的实测变体）。
    """
    nul_ratio = data.count(0) / max(1, len(data))
    best = None  # (score, priority, skip, enc, text, tail)
    if data[:3] == b'\xef\xbb\xbf':
        try:
            return {'encoding': 'utf-8-sig', 'text': data.decode('utf-8-sig'),
                    'evidence': 'utf-8 BOM', 'head_skipped': 0, 'tail_skipped': 0}
        except UnicodeDecodeError:
            pass
    if data[:2] in (b'\xff\xfe', b'\xfe\xff'):
        enc = 'utf-16-le' if data[:2] == b'\xff\xfe' else 'utf-16-be'
        try:
            text = data[2:].decode(enc)
            return {'encoding': enc, 'text': text,
                    'evidence': enc + ' BOM', 'head_skipped': 0, 'tail_skipped': 0}
        except UnicodeDecodeError:
            pass

    max_skip = 16 if recover_head else 0
    for skip in range(max_skip + 1):
        text, tail = _utf8_prefix(data[skip:])
        if text is None:
            continue
        score, stats = _plausibility(text)
        coverage = len(text) / max(1, len(data) - skip)
        cand = (score + 20 * coverage, _PRIORITY['utf-8'], skip, 'utf-8', text, tail, stats)
        if best is None or _cand_key(cand) > _cand_key(best):
            best = cand
    for enc in ('cp932', 'shift_jis'):
        try:
            text = data.decode(enc)
        except UnicodeDecodeError:
            continue
        score, stats = _plausibility(text)
        cand = (score + 20, _PRIORITY[enc], 0, enc, text, 0, stats)
        if best is None or _cand_key(cand) > _cand_key(best):
            best = cand
    if data[:2] in (b'\xff\xfe', b'\xfe\xff') or nul_ratio >= 0.2:
        for enc in ('utf-16-le', 'utf-16-be'):
            try:
                text = data.decode(enc)
            except (UnicodeDecodeError, ValueError):
                continue
            score, stats = _plausibility(text)
            cand = (score + 20, _PRIORITY[enc], 0, enc, text, 0, stats)
            if best is None or _cand_key(cand) > _cand_key(best):
                best = cand
    if best is None:
        raise ValueError('no encoding decodes strictly (utf-8/cp932/shift_jis/utf-16)')
    _, _, skip, enc, text, tail, stats = best
    evidence = '%s strict%s, hira/kana=%d, cjk=%d, half_kana=%d, printable=%.3f' % (
        enc, (' (head+%d)' % skip) if skip else '', stats['hira_kana'],
        stats['cjk'], stats['half_kana'], stats['printable'])
    return {'encoding': enc, 'text': text, 'evidence': evidence,
            'head_skipped': skip, 'tail_skipped': tail}


def _split_records(text, count, label):
    parts = text.split('\x00')
    while parts and parts[-1] == '':
        parts.pop()
    if len(parts) != count:
        raise ValueError('%s: count=%d but NUL split=%d' % (label, count, len(parts)))
    return parts


def _entries(parts):
    out = []
    for i, p in enumerate(parts):
        out.append({'index': i, 'speaker': None, 'text': p,
                    'control_tokens': TOKEN.findall(p)})
    return out


def parse_fms(b):
    if b[:4] == b'FMSB':
        variant, hlen, cnt = 'FMSB', 0x20, _u32(b, 0x14)
        size_ok = (len(b) - 48 == _u32(b, 0x04))
    elif b[:4] == b'\x00\x00\x00\x00' and _u32(b, 8) == 3:
        variant, hlen, cnt = 'ZERO', 0x10, _u32(b, 4)
        size_ok = None
    else:
        raise ValueError('unknown .fms container magic %r' % b[:4])
    if not cnt or cnt > (len(b) - hlen) // 4:
        raise ValueError('implausible fms count %d' % cnt)
    table = b[hlen:hlen + cnt * 4]
    if any(table):
        raise ValueError('fms per-entry table is not all-zero as expected')
    start = hlen + cnt * 4
    fe = b.rfind(b'FEOC')
    if fe < start:
        raise ValueError('FEOC footer not found after text')
    text = b[start:fe]
    dec = detect_encoding(text)
    parts = _split_records(dec['text'], cnt, variant)
    return {'kind': 'fms', 'variant': variant, 'encoding': dec['encoding'],
            'encoding_evidence': dec['evidence'], 'count': cnt,
            'text_start': start, 'feoc_offset': fe, 'size_field_ok': size_ok,
            'header': {'count_offset': 0x14 if variant == 'FMSB' else 4,
                       'header_len': hlen, 'version_at': 0x18 if variant == 'FMSB' else 8},
            'entries': _entries(parts)}


def parse_txt_table(b):
    """A: 0x40 头 count@0x10；B: 0x30 头 count@0x00。返回 None 表示不是表。"""
    u0, u10 = _u32(b, 0), _u32(b, 0x10)
    if u10 and _zero_words(b, 0, 0x10) and _zero_words(b, 0x14, 0x40):
        layout, hlen, cnt = 'A', 0x40, u10
    elif u0 and _zero_words(b, 4, 0x30):
        layout, hlen, cnt = 'B', 0x30, u0
    else:
        return None
    if cnt > len(b) - hlen + 1:
        return None
    dec = detect_encoding(b[hlen:])
    parts = _split_records(dec['text'], cnt, 'txt-' + layout)
    return {'kind': 'txt_table', 'variant': layout, 'encoding': dec['encoding'],
            'encoding_evidence': dec['evidence'], 'count': cnt,
            'text_start': hlen,
            'header': {'count_offset': 0x10 if layout == 'A' else 0x00, 'header_len': hlen},
            'entries': _entries(parts)}


def parse_txt_doc(b):
    dec = detect_encoding(b, recover_head=True)
    return {'kind': 'txt_doc', 'variant': None, 'encoding': dec['encoding'],
            'encoding_evidence': dec['evidence'], 'count': None,
            'head_skipped': dec['head_skipped'], 'tail_skipped': dec['tail_skipped'],
            'header': None, 'text': dec['text'], 'entries': []}


def probe(path):
    b = open(path, 'rb').read()
    ext = os.path.splitext(path)[1].lower()
    if ext == '.fms':
        rec = parse_fms(b)
    elif ext == '.txt':
        rec = parse_txt_table(b) or parse_txt_doc(b)
    else:
        raise ValueError('unsupported extension %s' % ext)
    rec.update({'file': path, 'size': len(b)})
    return rec


def _summary(rec):
    head = '%s  %s/%s  %s  ' % (rec['file'], rec['kind'], rec['variant'] or '-', rec['encoding'])
    if rec['kind'] == 'txt_doc':
        return head + 'doc %d bytes (head-%d, tail-%d)' % (
            len(rec['text']), rec['head_skipped'], rec['tail_skipped'])
    return head + '%d entries' % rec['count']


def _iter_files(paths):
    for p in paths:
        if os.path.isdir(p):
            for root, _, names in os.walk(p):
                for n in sorted(names):
                    if os.path.splitext(n)[1].lower() in ('.txt', '.fms'):
                        yield os.path.join(root, n)
        else:
            yield p


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('paths', nargs='+', help='文件或目录')
    ap.add_argument('--out', help='JSON 输出根目录（镜像输入相对路径）')
    ap.add_argument('--quiet', action='store_true')
    args = ap.parse_args(argv)

    roots = [p for p in args.paths if os.path.isdir(p)]
    stats = {'files': 0, 'errors': 0, 'entries': 0, 'kinds': {}, 'encodings': {}}
    for path in _iter_files(args.paths):
        try:
            rec = probe(path)
            if args.out:
                if roots:
                    rel = os.path.relpath(path, os.path.commonpath(roots))
                else:  # 单文件输入时带上所属目录名，避免同名文件互相覆盖
                    rel = os.path.join(os.path.basename(os.path.dirname(path)), os.path.basename(path))
                dest = os.path.join(args.out, rel + '.json')
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with open(dest, 'w', encoding='utf-8') as f:
                    json.dump(rec, f, ensure_ascii=False, indent=1)
            stats['files'] += 1
            stats['entries'] += rec['count'] or 0
            stats['kinds'][rec['kind'] + ('/' + rec['variant'] if rec['variant'] else '')] = \
                stats['kinds'].get(rec['kind'] + ('/' + rec['variant'] if rec['variant'] else ''), 0) + 1
            stats['encodings'][rec['encoding']] = stats['encodings'].get(rec['encoding'], 0) + 1
            if not args.quiet:
                print(_summary(rec))
        except Exception as e:  # 单文件失败不影响其余文件
            stats['errors'] += 1
            print('ERROR %s: %s' % (path, e), file=sys.stderr)
    print('\n== summary ==')
    print('files %d  entries %d  errors %d' % (stats['files'], stats['entries'], stats['errors']))
    print('kinds', stats['kinds'])
    print('encodings', stats['encodings'])
    return 1 if stats['errors'] else 0


if __name__ == '__main__':
    sys.exit(main())
