// hitbox 契约自检：不需要浏览器，验证 s5 盒的坐标变换与翻转（覆盖所有已导出角色）
import { readdirSync, readFileSync } from "node:fs";
import { boxesAt, hurtBoxes, union } from "../src/js/hitbox.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const root = new URL("../", import.meta.url);
const ids = readdirSync(new URL("data/web/", root))
  .filter(id => { try { readFileSync(new URL(`data/web/${id}/hitbox.json`, root)); return true; } catch (e) { return false; } });
for (const pack of ["heroes", "foes"]) {
  const manifest = readJsonDisk(new URL(`data/web/${pack}/manifest.json`, root));
  ids.push(...manifest.characters.map(c => c.dir));
}
let n = 0, bad = 0, flipOk = true;
for (const id of ids) {
  const hb = readJsonDisk(new URL(`data/web/${id}/hitbox.json`, root));
  const anim = readJsonDisk(new URL(`data/web/${id}/${id.split("/").at(-1)}.json`, root));
  for (const [action, act] of Object.entries(hb.actions)) {
    const segs = anim.anims[action] && anim.anims[action].segs;
    if (!segs || segs.length !== act.segs.length) {
      console.log(`FAIL ${id}/${action}: anim segs ${segs ? segs.length : 0} != hitbox ${act.segs.length}`);
      bad++;
      continue;
    }
    for (const hs of act.segs) {
      const seg = segs[hs.i];
      if (!seg || (seg.times && (hs.f !== seg.f ||
          hurtBoxes(hb, action, hs.i, seg, 0, 0, 1).length !== hs.boxes.filter(b => b.role === "hurt").length))) {
        console.log("FAIL merged segment", id, action, hs.i); bad++;
        continue;
      }
      const boxes = (x, y, flip, size) => ["hit", "hurt"].flatMap(role =>
        boxesAt(hb, action, hs.i, seg, role, x, y, flip, size));
      const mirror = boxes(100, 250, -1, .5);
      for (const [i, b] of boxes(0, 0, 1, 1).entries()) {
        const m = mirror[i];
        if (!m || ![m.x1 - 100 + b.x2/2, m.x2 - 100 + b.x1/2,
                    m.y1 - 250 - b.y1/2, m.y2 - 250 - b.y2/2].every(v => Math.abs(v) < 1e-6)) {
          console.log("FAIL scale/mirror", id, action, hs.i); flipOk = false; bad++;
        }
        n++;
        if (!(b.x1 <= b.x2 && b.y1 <= b.y2) || ![b.x1, b.x2, b.y1, b.y2].every(Number.isFinite)) {
          console.log("FAIL box", id, action, hs.i, JSON.stringify(b)); bad++;
        }
      }
    }
  }
  // 翻转：取第一个非空攻击盒，x 区间应镜像
  let a = null, b = null;
  for (const [action, act] of Object.entries(hb.actions)) {
    for (const hs of act.segs) {
      const seg = anim.anims[action].segs[hs.i];
      a = union(boxesAt(hb, action, hs.i, seg, "hit", 100, 0, 1));
      b = union(boxesAt(hb, action, hs.i, seg, "hit", 100, 0, -1));
      if (a) break;
    }
    if (a) break;
  }
  if (a && (!b || Math.abs((a.x1 - 100) + (b.x2 - 100)) > 1e-6)) {
    console.log("FAIL flip mirror", id, JSON.stringify(a), JSON.stringify(b)); flipOk = false; bad++;
  }
  let hurtN = 0;
  for (const [action, act] of Object.entries(hb.actions)) {
    for (const hs of act.segs) {
      hurtN += hurtBoxes(hb, action, hs.i, anim.anims[action].segs[hs.i], 0, 0, 1).length;
    }
  }
  if (!hurtN) { console.log("FAIL hurt boxes missing", id); bad++; }
}
console.log(`hitbox_check: chars=${ids.length} boxes=${n} bad=${bad} flip_ok=${flipOk}`);
process.exit(bad ? 1 : 0);
