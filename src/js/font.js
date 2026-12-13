// SD_Font 图集 → 运行时文本（docs/29 契约：glyph_map.json 的 charmap cell）
export async function loadFont(V = "") {
  const map = await (await fetch("../../data/web/font/glyph_map.json" + V,
    { cache: "no-store" })).json();
  const img = new Image();
  // decode() can wait for a compositor frame indefinitely in a hidden tab.
  await new Promise((resolve,reject) => {
    img.onload = resolve;
    img.onerror = () => reject(Error("SD_Font.png"));
    img.src = "../../data/web/font/SD_Font.webp" + V;
  });
  return { map, img };
}

const cellW = f => f.map.metrics.cell[0];
const lineH = f => f.map.metrics.line_height;

export function textWidth(font, text, scale = 1) {
  let w = 0;
  for (const ch of text) {
    const g = font.map.charmap[ch];
    w += (g ? g.adv : cellW(font)) * scale;
  }
  return w;
}

export function wrapLines(font, text, maxW, scale = 1) {
  const out = [];
  for (const para of String(text).split("\n")) {
    let line = "";
    for (const ch of para) {
      if (textWidth(font, line + ch, scale) > maxW && line) { out.push(line); line = ch; }
      else line += ch;
    }
    out.push(line);
  }
  return out;
}

// 返回占用高度；缺字用系统字体兜底，保证可读
export function drawText(ctx, font, text, x, y, scale = 1) {
  const lh = lineH(font) * scale;
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.font = `${Math.round(lineH(font) * scale * 0.85)}px serif`;
  ctx.fillStyle = "#e8d8ff";
  let cy = y, cx = x;
  for (const ch of text) {
    if (ch === "\n") { cy += lh; cx = x; continue; }
    const g = font.map.charmap[ch];
    if (!g) {
      ctx.fillText(ch, cx, cy + font.map.metrics.baseline * scale);
      cx += cellW(font) * scale;
      continue;
    }
    ctx.drawImage(font.img, g.x, g.y, g.w, g.h,
      cx, cy, g.w * scale, g.h * scale);
    cx += g.adv * scale;
  }
  ctx.restore();
  return cy - y + lh;
}
