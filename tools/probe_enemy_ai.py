#!/usr/bin/env python3
"""Export per-species enemy AI parameters from PATCH1 DbReg.drg.

Reads only local PCSG00524 files.  The values are the original program's
database parameters (RANGE_SS/S/M/L, IDLETIME_DEFAULT, MOVE_SPEED,
DASH_SPEED, QUICKMOVE_SPEED_X); a missing key is exported as null rather
than invented.  Class/variant -> species binding uses the baked manifests
(byClass + characters) and the MBS resource basename.  Unresolved or
ambiguous bindings go to "unmapped" and are never guessed.

Standard library only.  Capstone is not imported; the byte-for-byte
signature match below is the parsing dependency.
"""
import argparse
import json
import math
import os
import re
import struct
import sys
import tempfile
from hashlib import sha256
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = "odin-sphere-port/enemy-ai@1"
DBREGDB_REL = "cpk/Odin2_RE/DbReg/DbRegDb.drg"
PATCH_REL = "cpk/Odin2_PATCH1_RE/DbReg/DbReg.drg"
MANIFESTS = ("foes", "extra", "finale")
CHARACTERS_MANIFEST = "characters_manifest.json"

# Field -> candidate DbReg keys.  Most species use the first key; the
# second entry documents the original spelling in PENITENTE.
FIELDS = (
    ("ranges.ss", ("RANGE_SS",)),
    ("ranges.s", ("RANGE_S",)),
    ("ranges.m", ("RANGE_M",)),
    ("ranges.l", ("RANGE_L",)),
    ("idleTime", ("IDLETIME_DEFAULT",)),
    ("moveSpeed", ("MOVE_SPEED", "WALK_MOVEPSEED_X")),
    ("dashSpeed", ("DASH_SPEED",)),
    ("quickMove", ("QUICKMOVE_SPEED_X",)),
)

# Explicit, evidence-backed aliases.  They are used only when the kind or
# the MBS stem does not name a DbReg section exactly.
ALIASES = {
    "MAGE": ("SORCERER", "SORCERER section uses M_ (メイジ) keys; no MAGE section"),
    "SORSAL": ("SORCERER", "SORCERER section uses S_ (ソーサラー) keys; no SORSAL section"),
    "REDCAPS": ("GOBLIN", "GOBLIN section has R_ (レッドキャップ) keys; no REDCAPS section"),
    "FROGG": ("FROG", "no FROGG section; spelling variant of FROG"),
    "TOAD": ("FROG", "no TOAD section; 85:2 大青蛙 belongs to the FROG family"),
    "BEHOLDER": ("WIZARDEYE", "60:1 is named 巫師之眼L; no BEHOLDER section"),
    "WIZERDEYE": ("WIZARDEYE", "spelling variant of WIZARDEYE"),
    "VALKYIE": ("VALKYRIE", "spelling variant of VALKYRIE"),
    "OSWALD": ("OSWALDENEMY", "no OSWALD section; the boss section is OSWALDENEMY"),
    "VELBET": ("VELBETENEMY", "no VELBET section; the boss section is VELBETENEMY"),
    "MERCEDES": ("MERCEDESENEMY", "no MERCEDES section; the boss section is MERCEDESENEMY"),
}

# Variant-prefixed keys are used only when the kind names that variant and
# the DbReg notes document the prefix.
VARIANT_PREFIXES = (
    ("GOBLIN", "redcaps", "R_"),
    ("ELFKNIGHT", "paladin", "P_"),
    ("SORCERER", "mage", "M_"),
    ("SORCERER", "sorsal", "S_"),
)

# Sections that are not enemy species.  The five hero sections share names
# with boss kinds (boss_oswald -> OSWALD), but the boss parameters live in
# OSWALDENEMY / VELBETENEMY / MERCEDESENEMY; excluding the hero sections is
# required to reach those aliases.
NON_SPECIES_SECTIONS = frozenset({
    "PLAYER", "DEBUG", "LOCAL", "DROPITEM", "MANDRAGORA", "BUTTERFLY",
    "FAIRYMUSHROOM", "BREAKOBJFRAG", "SHADOW", "OBJECT", "EFFECT",
    "GWENDOLYN", "GWENDOLYN_D", "CORNELIUS", "MERCEDES", "OSWALD", "VELBET",
    "SHSTAGE", "CAMERA", "ALICE", "ABILITY", "BLOWDOWNVEC", "ENEMY",
    "ENEMYOPTIONTASK",
})


def require(condition, *message):
    if not condition:
        raise ValueError(message)


def sha256_file(path):
    return sha256(path.read_bytes()).hexdigest()


def compact_float(raw):
    """Shortest decimal that round-trips through float32."""
    value = struct.unpack("<f", raw)[0]
    require(math.isfinite(value), "non-finite DbReg value", raw.hex())
    require(struct.pack("<f", value) == raw, "not a float32", raw.hex())
    if value.is_integer():
        return int(value)
    for digits in range(1, 10):
        decimal = float(format(value, f".{digits}g"))
        if struct.pack("<f", decimal) == raw:
            return decimal
    return value


def parse_dbregdb(path):
    data = path.read_bytes()
    require(data[:4] == b"DRG\0", path, "missing DRG header")
    # The header is: u32 sections, u32 rows, u32 reserved, u32 section table,
    # u32 row table.  Unpack explicitly to keep the layout obvious.
    sections, rows, reserved, first, table = struct.unpack_from("<5I", data, 4)
    require(first + sections * 144 == table, path, "section table does not meet row table")
    require(table + rows * 208 == len(data), path, "row table does not fill file")
    result = {}
    for index in range(sections):
        offset = first + index * 144
        size, start = struct.unpack_from("<II", data, offset)
        name = data[offset + 80:offset + 112].split(b"\0", 1)[0].decode("ascii")
        require(name and name not in result, path, "bad or duplicate section", index)
        require(start + size <= rows, path, name, "row range")
        rows_raw = []
        keys = {}
        key_offsets = {}
        for row in range(start, start + size):
            row_offset = table + row * 208
            raw = data[row_offset + 4:row_offset + 8]
            key = data[row_offset + 16:row_offset + 80].split(b"\0", 1)[0].decode("ascii")
            require(key and key not in keys, path, name, "duplicate or empty key", key)
            keys[key] = raw
            key_offsets[key] = row - start
            rows_raw.append(raw)
        result[name] = {
            "start": start,
            "size": size,
            "rows": rows_raw,
            "keys": keys,
            "key_offsets": key_offsets,
            "signature": b"".join(rows_raw),
        }
    return result


def parse_patch(path):
    data = path.read_bytes()
    require(data[:4] == b"DRG\0", path, "missing DRG header")
    require((len(data) - 4) % 4 == 0, path, "value area is not float32-aligned")
    return data


def unique_base(signature, patch):
    if not signature:
        return None
    position = patch.find(signature)
    if position < 0 or patch.find(signature, position + 1) >= 0:
        return None
    if position < 4 or (position - 4) % 4:
        return None
    return (position - 4) // 4


def build_bases(sections, patch):
    """Anchor unique signatures; infer singleton sections from neighbours.

    Several one-row sections (VERDO, PENITENTE, ...) have signatures that
    occur dozens of times in the value area.  Their position is still
    derivable from the unchanged row delta of the surrounding anchored
    sections; the full signature is then re-checked at that position.
    Nothing is accepted unless the bytes match exactly.  Sections that
    cannot be placed (DEBUG/PLAYER have rows removed from the patch) are
    recorded as errors and only fail if a caller actually needs them.
    """
    value_count = (len(patch) - 4) // 4
    order = sorted((s["start"], name) for name, s in sections.items() if s["size"])
    anchored, deltas, errors = {}, [], {}
    for start, name in order:
        section = sections[name]
        base = unique_base(section["signature"], patch)
        if base is None:
            continue
        try:
            require(0 <= base <= value_count - section["size"],
                    name, "base out of range")
            require(patch[4 + 4 * base:4 + 4 * base + len(section["signature"])]
                    == section["signature"], name, "signature mismatch at personal base")
        except ValueError as error:
            errors[name] = str(error)
            continue
        anchored[name] = base
        deltas.append((start, base, start - base, name))
    require(anchored, "no unique DbReg signature found")

    bases = dict(anchored)
    for start, name in order:
        if name in bases:
            continue
        section = sections[name]
        before = [d for d in deltas if d[0] < start]
        after = [d for d in deltas if d[0] > start]
        delta_before = max(before, key=lambda d: d[0])[2] if before else None
        delta_after = min(after, key=lambda d: d[0])[2] if after else None
        candidates = [d for d in (delta_before, delta_after) if d is not None]
        try:
            require(candidates, name, "no anchored neighbour for singleton section")
            require(len(set(candidates)) == 1, name, "neighbour row deltas disagree",
                    delta_before, delta_after)
            delta = candidates[0]
            base = start - delta
            require(0 <= base <= value_count - section["size"],
                    name, "inferred base out of range")
            require(patch[4 + 4 * base:4 + 4 * base + len(section["signature"])]
                    == section["signature"], name, "inferred base signature mismatch")
        except ValueError as error:
            errors[name] = str(error)
            continue
        bases[name] = base
    return bases, errors


def load_json(path):
    try:
        return json.loads(path.read_bytes())
    except json.JSONDecodeError as error:
        raise ValueError((path, "invalid JSON", str(error)))
    except OSError as error:
        raise ValueError((path, "cannot read", str(error)))


def mbs_basename(raw):
    name = Path(raw).name
    if name.lower().endswith(".mbs"):
        name = name[:-4]
    if name.upper().startswith("RESD_"):
        name = name[5:]
    return name


def normalize(text):
    return re.sub(r"[^A-Z0-9]", "", text.upper())


def kind_stem(kind):
    for prefix in ("EXTRA_", "BOSS_"):
        if kind.upper().startswith(prefix):
            return kind[len(prefix):]
    return kind


def collect_mbs(web_root):
    """kind -> raw MBS basename, or a conflict marker."""
    records = {}

    def add(kind, raw):
        if not raw:
            return
        entry = records.setdefault(kind, {"raw": set(), "stem": set()})
        entry["raw"].add(mbs_basename(raw))
        entry["stem"].add(normalize(mbs_basename(raw)))

    for folder in MANIFESTS:
        path = web_root / folder / "manifest.json"
        require(path.is_file(), path, "missing manifest")
        payload = load_json(path)
        for character in payload.get("characters", []):
            require(isinstance(character, dict) and character.get("id"),
                    path, "character without id")
            add(character["id"], character.get("mbs"))

    path = web_root / CHARACTERS_MANIFEST
    require(path.is_file(), path, "missing characters_manifest")
    payload = load_json(path)
    for character in payload.get("characters", []):
        require(isinstance(character, dict) and character.get("id"),
                path, "character without id")
        add(character["id"], character.get("alternate_mbs") or character.get("source_mbs"))

    result, conflicts = {}, []
    for kind, entry in records.items():
        if len(entry["stem"]) == 1:
            result[kind] = (sorted(entry["raw"])[0], next(iter(entry["stem"])))
        else:
            conflicts.append({"kind": kind, "mbs": sorted(entry["raw"])})
    return result, conflicts


def resolve_species(kind, mbs_stem, sections):
    """Kind-exact, kind-alias, MBS-exact, MBS-alias.  No fuzzy matching."""
    kind_key = normalize(kind_stem(kind))
    if kind_key in sections:
        return kind_key, "kind-exact", None
    if kind_key in ALIASES and ALIASES[kind_key][0] in sections:
        target, basis = ALIASES[kind_key]
        return target, "kind-alias", {"from": kind_key, "to": target, "basis": basis}
    if mbs_stem and mbs_stem in sections:
        return mbs_stem, "mbs-exact", None
    if mbs_stem and mbs_stem in ALIASES and ALIASES[mbs_stem][0] in sections:
        target, basis = ALIASES[mbs_stem]
        return target, "mbs-alias", {"from": mbs_stem, "to": target, "basis": basis}
    return None, None, None


def prefix_for(species, kind):
    lowered = kind.lower()
    for section, token, prefix in VARIANT_PREFIXES:
        if species == section and token in lowered:
            return prefix
    return ""


def field_lookup(section_data, species, kind, candidates):
    prefixes = [prefix_for(species, kind)]
    prefixes += [""] if prefixes[0] else []
    for prefix in prefixes:
        for key in candidates:
            if prefix + key in section_data["key_index"]:
                return prefix + key
    return None


def section_values(name, sections, bases, base_errors, patch):
    require(name in sections, name, "DbReg section not found")
    section = sections[name]
    base = bases.get(name)
    require(base is not None, name, "DbReg section base not resolved",
            base_errors.get(name))
    values = {}
    for offset, raw in enumerate(section["rows"]):
        values[offset] = (compact_float(raw), base + offset)
    return {"name": name, "base": base, "values": values,
            "key_index": section["key_offsets"]}


def build_entries(data_root, web_root):
    dbregdb_path = data_root / DBREGDB_REL
    patch_path = data_root / PATCH_REL
    require(dbregdb_path.is_file(), dbregdb_path, "missing DbRegDb.drg")
    require(patch_path.is_file(), patch_path, "missing PATCH1 DbReg.drg")
    sections = parse_dbregdb(dbregdb_path)
    patch = parse_patch(patch_path)
    bases, base_errors = build_bases(sections, patch)
    valid_sections = {name for name in sections if name not in NON_SPECIES_SECTIONS}
    mbs_map, mbs_conflicts = collect_mbs(web_root)

    pairs = {}
    for folder in MANIFESTS:
        path = web_root / folder / "manifest.json"
        payload = load_json(path)
        by_class = payload.get("byClass")
        require(isinstance(by_class, dict), path, "missing byClass")
        for class_key, kind in by_class.items():
            require(re.match(r"^\d+:\d+$", class_key), path, "bad class key", class_key)
            require(isinstance(kind, str) and kind, path, "bad kind", class_key)
            key = (class_key, kind)
            pairs.setdefault(key, set()).add(folder)

    entries, unmapped = [], []
    for (class_key, kind), manifests in sorted(
            pairs.items(), key=lambda item: (
                int(item[0][0].split(":")[0]), int(item[0][0].split(":")[1]),
                item[0][1])):
        mbs_record = mbs_map.get(kind)
        conflict = next((c for c in mbs_conflicts if c["kind"] == kind), None)
        if mbs_record is None:
            unmapped.append({
                "classKey": class_key, "kind": kind,
                "reason": ("MBS resource name conflict" if conflict
                           else "kind not found in any characters list"),
                "candidates": conflict["mbs"] if conflict else [],
            })
            continue
        mbs, mbs_stem = mbs_record
        species, match, alias = resolve_species(kind, mbs_stem, valid_sections)
        if species is None:
            stem = normalize(kind_stem(kind)) or mbs_stem
            candidates = sorted(
                name for name in valid_sections
                if name.startswith(stem[:5]) or stem.startswith(name)
            )
            unmapped.append({
                "classKey": class_key, "kind": kind, "mbs": mbs,
                "reason": "species not unique: kind/MBS does not name a DbReg section",
                "candidates": candidates,
            })
            continue
        section = section_values(species, sections, bases, base_errors, patch)
        ranges = {"ss": None, "s": None, "m": None, "l": None}
        scalars = {"idleTime": None, "moveSpeed": None,
                   "dashSpeed": None, "quickMove": None}
        keys = {}
        for field, candidates in FIELDS:
            used = field_lookup(section, species, kind, candidates)
            if used is None:
                continue
            offset = section["key_index"][used]
            value = section["values"][offset][0]
            keys[field] = {"key": used, "index": section["base"] + offset}
            if field.startswith("ranges."):
                ranges[field.split(".", 1)[1]] = value
            else:
                scalars[field] = value
        entry = {
            "species": species,
            "classKey": class_key,
            "kind": kind,
            "ranges": ranges,
            "idleTime": scalars["idleTime"],
            "moveSpeed": scalars["moveSpeed"],
            "dashSpeed": scalars["dashSpeed"],
            "quickMove": scalars["quickMove"],
            "source": {
                "section": species,
                "patchIndex": section["base"],
                "mbs": mbs,
                "match": match,
                "manifests": sorted(manifests),
                "keys": keys,
            },
        }
        if alias:
            entry["source"]["alias"] = alias
        entries.append(entry)

    payload = {
        "schema": SCHEMA,
        "fps": 60,
        "sources": {
            "dbregdb": {"path": DBREGDB_REL, "sha256": sha256_file(dbregdb_path)},
            "patch": {"path": PATCH_REL, "sha256": sha256_file(patch_path)},
            "manifests": {
                folder: {"path": f"{folder}/manifest.json",
                         "sha256": sha256_file(web_root / folder / "manifest.json")}
                for folder in MANIFESTS
            },
            "characters": {"path": CHARACTERS_MANIFEST,
                           "sha256": sha256_file(web_root / CHARACTERS_MANIFEST)},
        },
        "entries": entries,
        "unmapped": unmapped,
    }
    stats = {
        "entries": len(entries),
        "classKeys": len({entry["classKey"] for entry in entries}),
        "species": len({entry["species"] for entry in entries}),
        "unmapped": len(unmapped),
    }
    return payload, stats


def write_payload(payload, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=target.parent, delete=False, encoding="utf-8") as tmp:
        json.dump(payload, tmp, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        tmp.write("\n")
    os.replace(tmp.name, target)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=ROOT / "data/dump")
    parser.add_argument("--web-root", type=Path, default=ROOT / "data/web")
    parser.add_argument("--verify", action="store_true",
                        help="rebuild and compare with enemy-ai.json; nonzero on mismatch")
    options = parser.parse_args(argv)
    target = options.web_root / "enemy-ai.json"
    try:
        payload, stats = build_entries(options.data_root, options.web_root)
    except (OSError, ValueError, KeyError) as error:
        print("ERROR:", error, file=sys.stderr)
        return 1
    if options.verify:
        if not target.is_file():
            print("ERROR: missing", target, file=sys.stderr)
            return 1
        try:
            actual = load_json(target)
        except ValueError as error:
            print("ERROR:", error, file=sys.stderr)
            return 1
        if actual != payload:
            print("ERROR: enemy-ai.json differs from DbReg/manifests", file=sys.stderr)
            expected_stats = {
                "entries": len(payload["entries"]),
                "classKeys": stats["classKeys"],
                "species": stats["species"],
                "unmapped": len(payload["unmapped"]),
            }
            actual_stats = {
                "entries": len(actual.get("entries", [])),
                "classKeys": len({e.get("classKey") for e in actual.get("entries", [])}),
                "species": len({e.get("species") for e in actual.get("entries", [])}),
                "unmapped": len(actual.get("unmapped", [])),
            }
            print("expected", expected_stats, file=sys.stderr)
            print("actual  ", actual_stats, file=sys.stderr)
            return 1
        print("OK", stats, target)
        return 0
    write_payload(payload, target)
    print("wrote", target, stats)
    return 0


if __name__ == "__main__":
    sys.exit(main())
