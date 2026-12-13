#!/usr/bin/env python3
"""Read RE gauge parameters from the game instructions and the aligned DRG."""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/"tools"))
from bake_finale import IMAGE
from probe_movement import number, registry, require


def gauges(dump, image):
    """Addresses are relative to the 81000000 text base. See docs/66."""
    require(hashlib.sha256(image).hexdigest() == IMAGE, "unknown executable")
    db = {i:(name, value) for _, _, i, name, value, _ in registry(dump)}

    def halfwords(address):
        return struct.unpack_from("<HH", image, address+0x10e0)

    def imm(address, high=False):
        # Register zero loads, including the rotated immediates of MOVS.W.
        a, b = halfwords(address)
        require(b & 0x8f00 == 0, hex(address), "expected r0")
        n = (a & 0x400) << 1 | (b & 0x7000) >> 4 | (b & 255)
        if a & 0xfbf0 == (0xf2c0 if high else 0xf240):
            return (a & 15) << 12 | n
        require(not high and a & 0xfbff == 0xf05f and n >= 0x400,
                hex(address), "expected rotated MOVS.W")
        v, shift = 128 | (n & 127), n >> 7
        return ((v >> shift) | (v << (32-shift))) & 0xffffffff

    def value(address, name):
        index = imm(address)
        key, v = db[index]
        require(key == name, hex(address), hex(index), key, name)
        return v

    def speed(address):
        # VMOV.F32 s16, #imm8. The mode-0 path replaces the default.
        a, b = halfwords(address)
        require(a & 0xfff0 == 0xeeb0 and b & 0xfff0 == 0x8a00, hex(address))
        n = (a & 15) << 4 | (b & 15)
        exponent = (124 if n & 64 else 128) | ((n >> 4) & 3)
        return number(struct.pack("<I", (n & 128) << 24 | exponent << 23 | (n & 15) << 19))

    bases = set()
    for pc in (0x3ca50a,0x3ca532,0x3ca54e,0x3ca568,0x3ca58e):
        op, _ = halfwords(pc)
        require(op >> 8 == 0x25, hex(pc), "expected MOVS r5")
        bases.add(op & 255)
    require(len(bases) == 1, "PP bases differ")
    normal = speed(0x18ff76)
    require(normal == db[0x136][1], "default recovery vs registry")
    cap = number(struct.pack("<I", imm(0x327160, True) << 16))
    scale = number(struct.pack("<I", imm(0x3cac8e) | imm(0x3cac92, True) << 16))
    low = value(0x30cb74, "CHARGESHOT_CRAWLER_POW_CONSUME")
    require(imm(0x30cb74) == imm(0x30cc46), "charge shot variants")
    for i, trigger in enumerate(("TIME", "DAMAGE", "GUARD", "DODGE", "GETPHOZON", "EAT")):
        require(db[0x138+i] == ("POWGAUGE_RECOVERY_ON_"+trigger, 1),
                "unexpected POW recovery switch", trigger)
    return dict(
        ppBase=bases.pop(), ppCap=cap,
        powMax=value(0x322244, "OH_GAUGE_DEFAULT_MAX"),
        powWait=value(0x322a70, "OH_GAUGE_RECOVERY_TIMING"),
        powRecovery=[speed(0x18ff9c), normal, normal, normal],
        powScale=scale,
        powDamagePercent=value(0x32261e, "POWGAUGE_RECOVERY_ON_DAMAGE_RATE"),
        powDamage=value(0x32265c, "POWGAUGE_RECOVERY_ON_DAMAGE_VAL"),
        powGuard=value(0x3226e4, "POWGAUGE_RECOVERY_ON_GUARD_VAL"),
        powDodge=value(0x32281e, "POWGAUGE_RECOVERY_ON_DODGE_VAL"),
        powEat=value(0x32286e, "POWGAUGE_RECOVERY_ON_EAT_VAL"),
        phozonPP=number(struct.pack("<I", imm(0x1ad5c6))),
        phozonHP=value(0x18f702, "PHOZON_HP_RECOVER"),
        phozonTicks=value(0x3272a2, "POWGAUGE_RECOVERY_ON_GETPHOZON_EFFECTTIME"),
        phozonBoostPercent=value(0x322c78, "POWGAUGE_RECOVERY_ON_GETPHOZON_EFFECTRATE"),
        mercedes=dict(shot=value(0x30c1cc, "SHOT_RAPID_POW_CONSUME"), lowShot=low,
                      criticalPP=value(0x32e4b0, "MECEDES_CRITICAL_PP_HEAL"),
                      phozonHPPercent=value(0x327212, "PHOZON_HP_RECOVER_SHOOTING"),
                      flight=value(0x308a5e, "SHOT_FLIGHT_POW_CONSUME")))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--data-root", type=Path, default=ROOT/"data/dump")
    args = cli.parse_args()
    print(json.dumps(gauges(args.data_root, (args.data_root/"vpk/eboot.bin").read_bytes()), indent=2))
