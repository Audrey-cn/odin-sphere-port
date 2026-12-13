// MBS 命中盒 → 世界坐标（docs/27 契约：同一动画段的 move/scale，y 向下取反）
export function boxesAt(hitbox, action, segIndex, animSeg, role, x, feet, flip, size = 1) {
  const seg = hitbox && hitbox.actions && hitbox.actions[action] &&
    hitbox.actions[action].segs[segIndex];
  if (!seg) return [];
  const mv = (animSeg && animSeg.move) || [0, 0, 0];
  const sc = (animSeg && animSeg.scale) || [1, 1];
  return seg.boxes.filter(b => b.role === role).map(b => {
    const [x1, y1, x2, y2] = b.aabb;
    const ax1 = x + flip * size * (mv[0] + sc[0] * x1), ax2 = x + flip * size * (mv[0] + sc[0] * x2);
    const wy1 = feet - size * (mv[1] + sc[1] * y1), wy2 = feet - size * (mv[1] + sc[1] * y2);
    return { x1: Math.min(ax1, ax2), x2: Math.max(ax1, ax2),
             y1: Math.min(wy1, wy2), y2: Math.max(wy1, wy2), b02: b.b02 };
  });
}

// 受击侧：hurt 分区 + b02=1 的 body 盒（docs/27 §2.1 body 盒是实体碰撞体）
export function hurtBoxes(hitbox, action, segIndex, animSeg, x, feet, flip, size = 1) {
  const body = boxesAt(hitbox, action, segIndex, animSeg, "hurt", x, feet, flip, size);
  // Merged tracks use the full type. Only the legacy pack encoded bodies as hits.
  if (animSeg?.times) return body;
  return body.concat(boxesAt(hitbox, action, segIndex, animSeg, "hit", x, feet, flip, size)
      .filter(b => b.b02 === 1));
}

export function union(boxes) {
  if (!boxes || !boxes.length) return null;
  let out = { ...boxes[0] };
  for (const b of boxes) {
    out.x1 = Math.min(out.x1, b.x1); out.x2 = Math.max(out.x2, b.x2);
    out.y1 = Math.min(out.y1, b.y1); out.y2 = Math.max(out.y2, b.y2);
  }
  return out;
}
