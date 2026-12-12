// hitbox 契约自检：不需要浏览器，验证 s5 盒的坐标变换与翻转
import { readFileSync } from "node:fs";
import { boxesAt, union } from "../src/js/hitbox.js";

const root = new URL("../", import.meta.url);
let n = 0, bad = 0, flipOk = true;
for (const id of ["gwen", "elfknight"]) {
const hb = JSON.parse(readFileSync(new URL(`data/web/${id}/hitbox.json`, root)));
const anim = JSON.parse(readFileSync(new URL(`data/web/${id}/${id}.json`, root)));
for (const [action, act] of Object.entries(hb.actions)) {
  const segs = anim.anims[action] && anim.anims[action].segs;
  if (!segs || segs.length !== act.segs.length) {
    console.log(`FAIL ${id}/${action}: anim segs ${segs ? segs.length : 0} != hitbox ${act.segs.length}`);
    bad++;
    continue;
  }
  for (const hs of act.segs) {
    const seg = segs[hs.i];
    for (const role of ["hit", "hurt"]) {
      const boxes = boxesAt(hb, action, hs.i, seg, role, 0, 0, 1);
      for (const b of boxes) {
        n++;
        if (!(b.x1 <= b.x2 && b.y1 <= b.y2) || ![b.x1, b.x2, b.y1, b.y2].every(Number.isFinite)) {
          console.log("FAIL box", id, action, hs.i, role, JSON.stringify(b)); bad++;
        }
      }
    }
  }
}
// 翻转：同一盒的 x 区间应镜像
const a = union(boxesAt(hb, "ATTACK", 0, anim.anims.ATTACK.segs[0], "hit", 100, 0, 1));
const b = union(boxesAt(hb, "ATTACK", 0, anim.anims.ATTACK.segs[0], "hit", 100, 0, -1));
if (!a || !b || Math.abs((a.x1 - 100) + (b.x2 - 100)) > 1e-6) {
  console.log("FAIL flip mirror", id, JSON.stringify(a), JSON.stringify(b)); flipOk = false; bad++;
}
}
console.log(`hitbox_check: boxes=${n} bad=${bad} flip_ok=${flipOk}`);
process.exit(bad ? 1 : 0);

