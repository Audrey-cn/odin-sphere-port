#!/usr/bin/env python3
"""Minimal GDB RSP client for Vita3K's built-in gdbstub (port 2159).

Facts from vita3k/gdbstub/src/gdb.cpp (checked 2026-12):
  - `c`/`s` are deprecated no-ops; run with `vCont;c`, step with `vCont;s:<tid>`.
  - Registers come back big-endian hex; `g` needs a selected thread (`Hg<tid>`).
  - Breakpoints: `Z0,addr,kind`, kind 2/3 for Thumb (16/32-bit), 4 for ARM.
  - The stub accepts ONE connection per emulator process, then closes its
    listening socket. Restart Vita3K to reconnect.

Usage:
  python3 tools/vita3k_trace.py probe
  python3 tools/vita3k_trace.py threads
  python3 tools/vita3k_trace.py mem 0x81000000 64
  python3 tools/vita3k_trace.py bp 0x813F92B6 0x8146EAEA   # break + dump regs
  python3 tools/vita3k_trace.py selftest
"""
import json
import socket
import sys
import time

HOST, PORT = "127.0.0.1", 2159

ARM_REGS = ["r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9", "r10",
            "r11", "r12", "sp", "lr", "pc", "cpsr"]


def checksum(payload: str) -> str:
    return "%02x" % (sum(payload.encode("latin-1")) & 0xFF)


def decode_regs(hexstr):
    n = len(hexstr) // 8
    vals = [int(hexstr[i * 8:(i + 1) * 8], 16) for i in range(n)]
    return dict(zip(ARM_REGS, vals))


class RSP:
    def __init__(self, host=HOST, port=PORT, timeout=10):
        self.sock = socket.create_connection((host, port), timeout=timeout)
        self.sock.settimeout(timeout)
        self.buf = b""

    def _recv_packet(self):
        while True:
            start = self.buf.find(b"$")
            if start >= 0:
                end = self.buf.find(b"#", start)
                if end >= 0 and len(self.buf) >= end + 3:
                    payload = self.buf[start + 1:end].decode("latin-1")
                    csum = self.buf[end + 1:end + 3].decode("latin-1")
                    self.buf = self.buf[end + 3:]
                    if csum.lower() != checksum(payload):
                        self.sock.sendall(b"-")
                        continue
                    self.sock.sendall(b"+")
                    return payload
            b = self.sock.recv(4096)
            if not b:
                raise ConnectionError("stub closed connection")
            self.buf += b

    def cmd(self, payload):
        self.sock.sendall(("$%s#%s" % (payload, checksum(payload))).encode())
        while True:
            ack = self.sock.recv(1)
            if ack == b"-":
                raise RuntimeError("stub NAK: " + payload)
            if ack == b"+":
                break
            if not ack:
                raise ConnectionError("stub closed")
        return self._recv_packet()

    # ---- commands -----------------------------------------------------
    def qsupported(self):
        return self.cmd("qSupported:multiprocess-;xmlRegisters=arm")

    def threads(self):
        out, reply = [], self.cmd("qfThreadInfo")
        while reply.startswith("m"):
            out.extend(int(x, 16) for x in reply[1:].split(","))
            reply = self.cmd("qsThreadInfo")
        return out

    def select_thread(self, tid):
        return self.cmd("Hg%x" % tid)

    def regs_raw(self):
        return self.cmd("g")

    def mem(self, addr, length):
        return self.cmd("m%x,%x" % (addr, length))

    def set_bp(self, addr, kind=2):
        return self.cmd("Z0,%x,%d" % (addr, kind))

    def clear_bp(self, addr, kind=2):
        return self.cmd("z0,%x,%d" % (addr, kind))

    def cont(self):
        return self.cmd("vCont;c")

    def step(self, tid):
        return self.cmd("vCont;s:%x" % tid)

    def detach(self):
        return self.cmd("D")

    def close(self):
        try:
            self.detach()
        finally:
            self.sock.close()

    def regs(self):
        raw = self.regs_raw()
        if raw.startswith("E"):
            raise RuntimeError("g failed: " + raw)
        return decode_regs(raw)

    def read(self, addr, length):
        raw = self.mem(addr, length)
        if raw.startswith("E"):
            raise RuntimeError("m failed: " + raw)
        return bytes.fromhex(raw)


def pick_thread(r):
    """Select a guest thread; prefer a stopped/current one, else the first."""
    tids = r.threads()
    print("threads:", [hex(t) for t in tids])
    if not tids:
        return None
    r.select_thread(tids[0])
    return tids[0]


GUEST_MIN, GUEST_MAX = 0x81000000, 0xC0000000  # Vita RAM at 0x81000000; heap can sit far above modules


def dump_words(r, addr, nbytes=0x80):
    if not (GUEST_MIN <= addr < GUEST_MAX):
        return None
    try:
        return r.read(addr, nbytes).hex()
    except (RuntimeError, ConnectionError):
        return None


def trace(r, addrs, out_path, max_total=400, per_addr=60, dump_len=0x80, vtable_specs=()):
    """Set breakpoints, auto-continue, and log every stop with registers + memory."""
    tid = pick_thread(r)
    if tid is None:
        print("no guest threads", file=sys.stderr)
        return 1
    for spec in vtable_specs:
        addr, count = spec
        try:
            raw = r.read(addr, count * 4)
        except RuntimeError as e:
            print("vtable read failed at 0x%08x: %s" % (addr, e))
            continue
        words = [int.from_bytes(raw[i * 4:i * 4 + 4], "little") for i in range(count)]
        print("vtable 0x%08x: %s" % (addr, ["0x%08x" % w for w in words]))
        for w in words:
            # code pointers in eboot's RX segment; odd values are Thumb function symbols
            if 0x81000000 <= w <= 0x81800000:
                addrs.append(w & ~1)
    for a in addrs:
        print("bp 0x%08x -> %s" % (a, r.set_bp(a, 3)))
    counts = {a: 0 for a in addrs}
    total = 0
    f = open(out_path, "a")
    try:
        while total < max_total:
            stop = r.cont()
            if not stop.startswith("T"):
                print("unexpected stop reply %r" % stop)
                if not stop:
                    return 1
                continue
            t = tid
            if "thread:" in stop:
                t = int(stop.split("thread:")[1].split(";")[0], 16)
            r.select_thread(t)
            try:
                reg = r.regs()
            except RuntimeError as e:
                print("regs failed:", e)
                continue
            rec = {"t": time.strftime("%H:%M:%S"), "thread": t, "stop": stop,
                   "pc": reg["pc"], "lr": reg["lr"], "sp": reg["sp"],
                   "regs": {k: v for k, v in reg.items()}}
            for k in ("r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7"):
                addr = reg[k] & ~3
                words = dump_words(r, addr, dump_len)
                if words:
                    rec["mem_" + k] = {"addr": addr, "hex": words}
            f.write(json.dumps(rec) + "\n")
            f.flush()
            total += 1
            for a in addrs:
                if abs(reg["pc"] - a) <= 4:
                    counts[a] += 1
            print("[%d] pc=0x%08x lr=0x%08x" % (total, reg["pc"], reg["lr"]))
            if any(c >= per_addr for c in counts.values()):
                print("hit cap reached", counts)
                break
    except KeyboardInterrupt:
        print("interrupted", counts)
    finally:
        f.close()
        for a in addrs:
            try:
                r.clear_bp(a, 3)
            except Exception:
                pass
    return 0


def main(argv):
    if not argv or argv[0] == "selftest":
        assert checksum("qSupported") == "%02x" % (sum(b"qSupported") & 0xFF)
        regs = decode_regs("00000000" * 14 + "815D10AC" "81000000" "00000000")
        assert regs["pc"] == 0x81000000 and regs["lr"] == 0x815D10AC
        print("selftest PASS")
        return 0

    r = RSP()
    sub = argv[0]
    try:
        if sub == "probe":
            print("qSupported ->", r.qsupported())
            print("?          ->", r.stop_reason() if hasattr(r, "stop_reason") else r.cmd("?"))
            tid = pick_thread(r)
            if tid is not None:
                reg = r.regs()
                print("tid 0x%x: pc=0x%08x lr=0x%08x sp=0x%08x" % (tid, reg["pc"], reg["lr"], reg["sp"]))
        elif sub == "threads":
            print(r.threads())
        elif sub == "regs":
            tid = pick_thread(r)
            reg = r.regs()
            for k in ARM_REGS:
                print("%-5s = 0x%08x" % (k, reg[k]))
        elif sub == "mem":
            addr, n = int(argv[1], 16), int(argv[2])
            print(r.read(addr, n).hex())
        elif sub == "bp":
            addrs = [int(a, 16) for a in argv[1:]]
            tid = pick_thread(r)
            for a in addrs:
                # eboot is Thumb-2: kind 3 covers 32-bit Thumb instructions
                assert r.set_bp(a, 3) == "OK", a
            for a in addrs:
                stop = r.cont()
                print("stop:", stop)
                if not stop.startswith("T"):
                    break
                t = int(stop.split("thread:")[1].split(";")[0], 16) if "thread:" in stop else tid
                r.select_thread(t)
                reg = r.regs()
                print("tid=0x%x pc=0x%08x lr=0x%08x sp=0x%08x" % (t, reg["pc"], reg["lr"], reg["sp"]))
                for k in ("r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7", "r11", "r12"):
                    print("  %s=0x%08x" % (k, reg[k]))
        elif sub == "trace":
            args = argv[1:]
            out_path = "/tmp/vita3k_trace.jsonl"
            if "--out" in args:
                i = args.index("--out")
                out_path = args[i + 1]
                del args[i:i + 2]
            addrs = [int(a, 16) for a in args if not a.startswith("--vt=")]
            vts = [tuple(int(x, 16) if i == 0 else int(x) for i, x in enumerate(a[5:].split(",")))
                   for a in args if a.startswith("--vt=")]
            r.sock.settimeout(None)
            return trace(r, addrs, out_path, vtable_specs=vts)
        else:
            print(__doc__)
            return 2
    finally:
        r.close()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
