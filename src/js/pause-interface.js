// The loaded BYOG Interface rig owns all texture coordinates and colors.
// Only new runtime poses and layout transforms are synthesized here.
const CONTROL_FRAME="MULTI_F_7_2";
const keyAtZero=track=>track?.keys?.findLast(([t])=>t<=0);
const trackPoses=(rig,clip)=>rig.clips[clip]?.tracks?.[0]?.keys?.map(([,n])=>rig.poses[n])??[];
function bounds(quads) {
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for (const q of quads) for (const [x,y] of q?.dst??[]) {
    left=Math.min(left,x);right=Math.max(right,x);
    top=Math.min(top,y);bottom=Math.max(bottom,y);
  }
  if ([left,right,top,bottom].every(Number.isFinite) && right>left && bottom>top)
    return {left,right,top,bottom};
}
const span=q=>bounds([q]);
const mid=b=>(b.left+b.right)/2;

export function synthesizeInputRibbons(rig) {
  const option=trackPoses(rig,"LIST_G1").find(q=>q?.length>=10);
  const equip=trackPoses(rig,"LIST_B1").find(q=>q?.length>=13);
  if (!option || !equip) return false;
  if (Object.hasOwn(rig.clips,"LIST_I1")) return true;
  // Pose indices from the original Interface: OPTION's I/N/P/T and
  // EQUIPMENT's U. Reuse each glyph's UVs, texture, color, height and width.
  const glyphs=[option[7],option[9],option[5],equip[6],option[6]];
  const glyphBounds=glyphs.map(span);
  const optBounds=option.slice(4,10).map(span);
  const story=trackPoses(rig,"LIST_F1").find(q=>q?.length>=9);
  const anchor=bounds(story?.slice(4,9)??[])??bounds(option.slice(4,10));
  const chromeAnchor=span(option[0]);
  if (!anchor || !chromeAnchor || glyphBounds.some(b=>!b) || optBounds.some(b=>!b)) return false;
  const gaps=optBounds.slice(1).map((b,i)=>b.left-optBounds[i].right).sort((a,b)=>a-b);
  const gap=Math.max(0,gaps[Math.floor(gaps.length/2)]);
  const width=glyphBounds.reduce((n,b)=>n+b.right-b.left,0)+gap*(glyphs.length-1);
  let x=mid(anchor)-width/2;
  const letters=glyphs.map((q,i)=>{
    const b=glyphBounds[i],dx=x-b.left;
    x+=b.right-b.left+gap;
    return {...q,dst:q.dst.map(([u,v])=>[u+dx,v])};
  });
  const source=Array.from({length:13},(_,i)=>rig.clips["LIST_G"+i]);
  // Without the states pause actually uses we cannot present a native tab.
  if ([1,3,4,6].some(i=>!source[i]?.tracks?.[0]?.keys?.length)) return false;
  const converted=new Map();
  function pose(index) {
    if (converted.has(index)) return converted.get(index);
    const source=rig.poses[index];
    const frame=span(source?.[0]);
    // Keep blank/outline-only authored frames blank. The glow does not
    // live here; subsequent tracks are passed through unchanged.
    if (!frame || source.length<=4) return index;
    const dx=mid(frame)-mid(chromeAnchor), id=rig.poses.length;
    rig.poses.push([...source.slice(0,4),...letters.map(q=>({...q,
      dst:q.dst.map(([u,v])=>[u+dx,v])}))]);
    converted.set(index,id);
    return id;
  }
  // Called after the normal LIST tween fixup, so OPTION keys are already
  // in renderer order. Share native glow tracks without double-normalizing.
  source.forEach((clip,i)=>{
    const lead=clip?.tracks?.[0];
    if (lead?.keys?.length) rig.clips["LIST_I"+i]={...clip,tracks:[
      {...lead,keys:lead.keys.map(([t,n,ink])=>[t,pose(n),ink])},...clip.tracks.slice(1)]};
  });
  return true;
}

export function nativeControlsFrame(rig) {
  const tracks=rig.clips[CONTROL_FRAME]?.tracks;
  const quads=(tracks??[]).flatMap(track=>rig.poses[keyAtZero(track)?.[1]]??[]);
  return bounds(quads);
}

export function fitControlsFrame(bounds,area,canvas) {
  if (!bounds || !area?.width || !area.height || !canvas.width || !canvas.height) return null;
  const xScale=800/canvas.width,yScale=450/canvas.height;
  const sx=area.width*xScale/(bounds.right-bounds.left);
  const sy=area.height*yScale/(bounds.bottom-bounds.top);
  return ["Interface",CONTROL_FRAME,0,
    (area.left-canvas.left)*xScale-400-bounds.left*sx,
    (area.top-canvas.top)*yScale-225-bounds.top*sy,sx,sy];
}
