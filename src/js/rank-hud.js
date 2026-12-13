// Refined COMBO, STAGEMAP and STAGECLEAR. Coordinates use the 960×540 HUD.
const grades = "SABCD";
const clamp = x => Math.max(0, Math.min(1, x));
const f = Math.fround;

export function createRankHud(data, image) {
  const {frames, params:p, motion:m, timeline, thresholds} = data;
  if (!m || thresholds?.length!==4 || !frames?.["COUNTER_S:0"])
    throw Error("重新生成战斗评价素材需要运行 tools/bake_ranks.py");
  const icons = new Map();
  let clock, displayed, hits, first, last;

  function reset() {
    clock = -1;
    displayed = hits = first = last = 0;
  }
  reset();

  // Use simulation frames. Repainting a paused screen cannot advance the gauge.
  function update(live) {
    if (live.elapsed < clock) reset();
    const dt = live.elapsed - clock;
    clock = live.elapsed;
    if (hits !== live.hits) {
      if (!hits) first = clock;
      last = clock;
      hits = live.hits;
    }
    // The first paint may follow a batch of simulation ticks or an atlas
    // load. Recover the two different tween origins from the battle state.
    if (hits && Number.isFinite(live.chainAge)) first = clock-live.chainAge;
    if (hits && Number.isFinite(live.chainLeft)) last = clock+live.chainLeft-p.CHAIN_BREAK_TIME;
    for (let i=0; i<dt && displayed!==live.score; i++) {
      const diff = f(live.score-displayed);
      const delta = Math.min(Math.abs(diff), m.maxStep, Math.max(m.rate, f(Math.abs(diff)*m.rate)));
      const next = f(displayed + Math.sign(diff)*delta);
      if (next===displayed) break;
      displayed = next;
    }
  }

  function sprite(ctx, name, x=0, y=0, scale=1, alpha=1) {
    if (alpha<=0) return;
    const [u,v,w,h,dx,dy,res] = frames[name];
    const saved = ctx.globalAlpha;
    ctx.globalAlpha = saved*clamp(alpha);
    ctx.drawImage(image,u,v,w,h,x+dx*scale,y+dy*scale,w*scale/res,h*scale/res);
    ctx.globalAlpha = saved;
  }

  function gauge(ctx, score) {
    // All eight ScoreParam tables place the five grades 250 points apart.
    const step = thresholds[3];
    const level = Math.min(4, Math.floor(score/step));
    const rank = grades[4-level], key = "RANKGAUGE_"+rank;
    const progress = 100*clamp((score-level*step)/step);
    const keys = timeline[key][0].keys;
    let index = 0;
    while (index+1 < keys.length && keys[index+1].start<=progress) index++;
    ctx.save();
    ctx.translate(p.MAP_POS_X, p.MAP_POS_Y);
    ctx.globalAlpha *= p.MAP_RANK_GAUGE_ALPHA;
    sprite(ctx,key);
    if (index) {
      ctx.globalCompositeOperation = "lighter";
      sprite(ctx,key+":"+index);
      ctx.globalCompositeOperation = "source-over";
    }
    sprite(ctx,"LV_"+rank,0,0,.38);
    ctx.restore();
  }

  function chain(ctx) {
    if (!hits) return;
    const t = clamp((clock-first)*m.step);
    ctx.save();
    ctx.translate(p.COMBO_POS_X+m.x*t*t,p.COMBO_POS_Y+m.y*t*t);
    const age = clock-first;
    const key = "N_GAUGE_CHAIN";
    const intro = timeline[key][0].keys;
    const a = clamp(age/intro[0].frames);
    sprite(ctx,key+":flash",0,0,1,(1-a)*a);
    sprite(ctx,age>=intro[2].start && age<intro[3].start ? key+":shift" : key,0,0,1,a);
    ctx.translate(m.digitX,m.digitY);
    ctx.rotate(m.angle);
    const b = clamp((clock-last)/timeline.N_GAUGE_CHAIN_1[0].keys[0].frames);
    for (let n=hits, i=0; n>0 && i<3; n=Math.floor(n/10),i++) {
      const digit = "N_GAUGE_CHAIN_1:"+n%10;
      // Preserve the left edge as the key narrows to the stable glyph.
      const [u,v,w,h,dx,dy,res] = frames[digit];
      const flash = frames[digit+":flash"];
      const width = b*w/res+(1-b)*flash[2]/flash[6];
      const saved = ctx.globalAlpha;
      ctx.globalAlpha *= b;
      ctx.drawImage(image,u,v,w,h,dx+i*m.spacing,dy,width,h/res);
      ctx.globalAlpha = saved;
    }
    ctx.restore();
  }

  function counter(ctx, number, x, y, small=false) {
    const value = String(number);
    const prefix = small ? "COUNTER_S:" : "COUNTER_B:";
    const separation = small ? p.RANKTHRE_SIZE_X : p.SCORE_SIZE_X;
    const anchor = small ? (value.length-1)/2 : value.length-1;
    for (let i=0; i<value.length; i++) {
      sprite(ctx,prefix+value[i],x+(anchor-i)*separation,y);
    }
  }

  function label(ctx, text, x, y, size, align="center", color="#fff6d8") {
    ctx.font = 'bold '+size+'px Georgia,"Songti SC",serif';
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    ctx.fillStyle = color;
    ctx.fillText(text,x,y);
  }

  function preload(items) {
    for (const {icon} of items) {
      if (!icon || icons.has(icon)) continue;
      const bitmap = new Image();
      bitmap.src = new URL("../../data/web/"+icon,import.meta.url);
      icons.set(icon,bitmap);
    }
  }

  function rewards(ctx, rows, x, y, span, size) {
    const step = Math.min(size+6, span/Math.max(1,rows.length));
    for (let i=0; i<rows.length; i++) {
      const item = rows[i];
      const cx = x+(i-(rows.length-1)/2)*step;
      const icon = icons.get(item.icon);
      if (icon?.naturalWidth) {
        const scale = Math.min(size,step)/Math.max(icon.naturalWidth,icon.naturalHeight);
        const w=icon.naturalWidth*scale, h=icon.naturalHeight*scale;
        ctx.drawImage(icon,cx-w/2,y-h/2,w,h);
      } else if ((!item.icon || icon?.complete) && item.name) {
        label(ctx,item.name,cx,y,12);
      }
      if (item.count>1 || item.kind==="coin") label(ctx,"×"+item.count,cx,y+size*.64,13);
    }
  }

  function result(ctx, final, t) {
    // The scene projection uses an 800×448 safe area. The artwork extends
    // past the logical right edge so the folio covers the display bleed.
    ctx.scale(960/800,960/800);
    const key = "N_RESULT_2:";
    const items = final.items || [];
    const prizes = items.filter(item=>item.kind!=="coin" && !final.coins.some(c=>c.id===item.id));
    const coins = final.coins.map(c=>({...items.find(item=>item.id===c.id),...c,kind:"coin"}));
    const stage = "N_RESULT_BACK";
    // Interpolate the two sliding background layers relative to their baked
    // endpoints. Both have distinct authored delays and a short overshoot.
    for (const [i,track] of timeline[stage].entries()) {
      const {keys} = track;
      const j = keys.findIndex(row=>t<row.start+row.frames);
      const a = keys[j<0 ? keys.length-1 : j];
      if (a.key===1) continue;
      const b = j>=0 && keys[j+1] || a;
      const u = a.interp ? clamp((t-a.start)/a.frames) : 0;
      const k = a.scale[0]+(b.scale[0]-a.scale[0])*u;
      const x = a.move[0]+(b.move[0]-a.move[0])*u-keys[keys.length-1].move[0]*k;
      sprite(ctx,stage+":"+i,x,0,k);
    }
    if (t<83) {
      ctx.save();
      ctx.globalCompositeOperation="lighter";
      sprite(ctx,stage+":glint",0,0,1,Math.min(clamp((t-12)/4),clamp((82-t)/30)));
      ctx.restore();
    }
    if (t<40) return;
    for (const i of [0,1,2,4]) {
      const track = timeline.N_RESULT[i].keys;
      const end = track.findIndex(row=>!row.interp && row.start>0);
      const at = track[end].start;
      const ease = clamp((t-at+14)/10);
      const x = (1-ease)*300-5*clamp((at-t)/4);
      sprite(ctx,key+i,x,0,1,ease);
    }
    const secs=Math.floor(final.elapsed/60);
    const two=n=>String(n).padStart(2,"0");
    if (t>=64) label(ctx,two(Math.floor(secs/60))+":"+two(secs%60),337,-132,19,"right");
    if (t>=74) label(ctx,final.values[0],337,-111,19,"right");
    if (t>=94) {
      counter(ctx,final.score,p.POS_X+p.SCORE_POS_X_MAINPAGE,p.SCORE_POS_Y_MAINPAGE);
      // Four minimum values sit between the five baked badges.
      for (let i=0; i<thresholds.length; i++)
        counter(ctx,thresholds[i],p.POS_X+1.2*(p.RANK_LIST_POS_X+i*p.RANK_LIST_SIZE_X),
                1.2*p.RANK_LIST_POS_Y,true);
      const rank="LV_"+final.rank;
      const progress=clamp((t-95)/timeline[rank][0].keys[0].frames);
      const scale=p.RANK_SCALE*(1+.25*(1-progress));
      sprite(ctx,rank,p.POS_X,p.RANK_POS_Y,scale,progress);
      const alpha=clamp((t-105)/4);
      sprite(ctx,key+5,0,0,1,alpha);
      sprite(ctx,key+(6+final.index),0,0,1,clamp((t-115)/4));
      if (t>=109) rewards(ctx,prizes,p.POS_X+p.REWARD_ITEM_POS_X,p.REWARD_ITEM_POS_Y-18,138,35);
      if (t>=119) rewards(ctx,coins,289,p.BONUS_COIN_POS_Y,146,28);
      if (t>=119) label(ctx,"确认",337,202,16,"right");
    }
  }

  function draw(ctx, live, final, age) {
    ctx.save();
    ctx.translate(480,270);
    if (final) {
      preload(final.items||[]);
      if (age>=180) result(ctx,final,age-180);
    } else if (live) {
      update(live);
      gauge(ctx,displayed);
      chain(ctx);
    }
    ctx.restore();
  }
  return {draw, reset};
}
