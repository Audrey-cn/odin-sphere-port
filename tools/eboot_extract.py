#!/usr/bin/env python3
"""SCE SELF (PSV eboot.bin) -> static-analysis ELF32/ARM.

Corrected layout (2026-12, validated against strings, vtables and the
PT_SCE_RELA tables):

  * The real ELF header is at SELF file 0x1000 (header_len).  A stale shadow
    copy sits at 0xA0; it must NOT be used for segment mapping.
  * Segment file position = ELF_BASE + p_offset:
        seg1  RX  0x81000000  file 0x10E0    size 0x7FF004
        seg2  RW  0x81800000  file 0x800100  size 0x07A1A0
        rela1      --        file 0x87A2A0  size 0x3F50DC
        rela2      --        file 0xC6F380  size 0x14238
  * vaddr <-> file:
        seg1: vaddr = 0x81000000 + (file - 0x10E0)
        seg2: vaddr = 0x81800000 + (file - 0x800100)
  * e_entry is an ELF-file offset: entry file 0x5D20EC, vaddr 0x815D100C.

Usage:
    python3 tools/eboot_extract.py [--out data/work/placement/eboot_rebuilt.elf]
                                   [--selftest] [--objdump]
"""
import hashlib
import struct
import subprocess
import sys

ELF_BASE = 0x1000
OUT_OFF = 0x1000


def vaddr_of(file):
    if 0x10E0 <= file < 0x8000E4:
        return 0x81000000 + (file - 0x10E0)
    if 0x800100 <= file < 0x87A2A0:
        return 0x81800000 + (file - 0x800100)
    return None


def find_elf_base(d):
    o = d.find(b'\x7fELF', 0x100)
    if o < 0:
        sys.exit('no ELF header after SELF header')
    return o


def parse(d):
    base = find_elf_base(d)
    e_entry = struct.unpack_from('<I', d, base + 0x18)[0]
    e_phoff = struct.unpack_from('<I', d, base + 0x1c)[0]
    e_phnum = struct.unpack_from('<H', d, base + 0x2c)[0]
    segs = []
    for i in range(e_phnum):
        o = base + e_phoff + i * 32
        t, off, va, pa, fs, ms, fl, al = struct.unpack_from('<8I', d, o)
        segs.append(dict(type=t, p_offset=off, vaddr=va, filesz=fs,
                         memsz=ms, flags=fl, align=al, file=base + off))
    loads = [s for s in segs if s['type'] == 1]
    entry_file = base + e_entry
    entry = loads[0]['vaddr'] + (entry_file - loads[0]['file'])
    return base, e_entry, segs, loads, entry, entry_file


def build_elf(d, loads, entry):
    body, phdrs = b'', []
    for s in loads:
        pos = OUT_OFF + len(body)
        body += d[s['file']:s['file'] + s['filesz']]
        phdrs.append((1, pos, s['vaddr'], 0, s['filesz'], s['memsz'],
                      s['flags'], s['align']))
        body += b'\0' * (-len(body) % 0x20)
    hdr = b'\x7fELF\x01\x01\x01' + b'\0' * 9
    hdr += struct.pack('<HHIIIIIHHHHHH', 2, 40, 1, entry, 0x34, 0, 0x05000000,
                       0x34, 0x20, len(phdrs), 0, 0, 0)
    head = hdr + b''.join(struct.pack('<8I', *p) for p in phdrs)
    return head + b'\0' * (OUT_OFF - len(head)) + body


def selftest(d, base, segs, entry, entry_file):
    ok = True

    def check(c, msg):
        nonlocal ok
        print(('PASS ' if c else 'FAIL ') + msg)
        ok &= bool(c)

    check(base == ELF_BASE, 'real ELF at 0x1000 (shadow at 0xA0 ignored)')
    check(segs[0]['file'] == 0x10E0 and segs[0]['vaddr'] == 0x81000000,
          'seg1 file 0x10E0 vaddr 0x81000000')
    check(segs[1]['file'] == 0x800100 and segs[1]['vaddr'] == 0x81800000,
          'seg2 file 0x800100 vaddr 0x81800000')
    check(segs[2]['file'] == 0x87A2A0, 'rela1 file 0x87A2A0')
    check(segs[3]['file'] == 0xC6F380, 'rela2 file 0xC6F380')
    check(entry_file == 0x5D20EC and entry == 0x815D100C,
          f'entry file 0x{entry_file:x} vaddr 0x{entry:x}')
    check(d[entry_file:entry_file + 4] == b'\x00\x00\xe0\xe3',
          'entry stub is ARM mvn r0,#0')
    f = 0x10E0 + (0x81664440 - 0x81000000)
    check(d[f:f + 12] == b'Os2SceneMan\x00',
          'Os2SceneMan string vaddr 0x81664440 -> file 0x665520')
    f = 0x10E0 + (0x81667A70 - 0x81000000)
    check(d[f:f + 12] == b'Os2StageMan\x00',
          'Os2StageMan string vaddr 0x81667A70 -> file 0x668B50')
    check(d[0x3E4A52:0x3E4A56] == bytes.fromhex('44f24041'),
          'constructor MOVW r1,#0x4440 at 0x3E4A52')
    check(d[0x3E4A5A:0x3E4A5E] == bytes.fromhex('c8f26611'),
          'constructor MOVT r1,#0x8166 at 0x3E4A5A')
    r1 = struct.unpack_from('<3I', d, 0x87A2A0)
    r2 = struct.unpack_from('<3I', d, 0xC6F380)
    check(r1 == (0x23002F00, 0x005D2560, 0x12),
          f'rela1 first entry {[hex(x) for x in r1]}')
    check(r2 == (0x00010200, 0x006381BC, 0x8),
          f'rela2 first entry {[hex(x) for x in r2]}')
    return ok


def main():
    path = 'data/dump/vpk/eboot.bin'
    out = 'data/work/placement/eboot_rebuilt.elf'
    args = sys.argv[1:]
    if '--out' in args:
        out = args[args.index('--out') + 1]
    d = open(path, 'rb').read()
    base, e_entry, segs, loads, entry, entry_file = parse(d)
    print(f'ELF base 0x{base:x}; {len(segs)} phdrs; e_entry 0x{e_entry:08x} '
          f'-> file 0x{entry_file:x} -> vaddr 0x{entry:08x}')
    elf = build_elf(d, loads, entry)
    for i, s in enumerate(segs):
        b = d[s['file']:s['file'] + s['filesz']]
        print(f'phdr{i}: type 0x{s["type"]:08x} file 0x{s["file"]:08x} '
              f'vaddr 0x{s["vaddr"]:08x} size 0x{s["filesz"]:x} '
              f'sha256 {hashlib.sha256(b).hexdigest()}')
    import os
    os.makedirs(os.path.dirname(out), exist_ok=True)
    open(out, 'wb').write(elf)
    print(f'wrote {out} ({len(elf)} B)')
    rc = 0
    if '--selftest' in args:
        rc = 0 if selftest(d, base, segs, entry, entry_file) else 1
    if '--objdump' in args:
        cmd = ['xcrun', 'llvm-objdump', '-d', '--triple=armv7',
               '--no-show-raw-insn',
               f'--start-address=0x{entry - 0x20:08x}',
               f'--stop-address=0x{entry + 0x40:08x}', out]
        print(' '.join(cmd))
        print(subprocess.run(cmd, capture_output=True, text=True).stdout)
    sys.exit(rc)


if __name__ == '__main__':
    main()
