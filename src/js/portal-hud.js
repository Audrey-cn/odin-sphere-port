// Source tracks and placement are documented in docs/102. Keep the clock
// on gameplay steps, including during fixed-step play and after a pause.
export function signTracks(marker,level) {
  if (marker.event) return [0,1,2];
  const target=marker.destination;
  if (target?.rest) return [0,7,16];
  if (!target?.battle) return [0,15,16];
  const stars=Math.min(5,Math.max(1,target.stars));
  const base=stars===5 && !target.boss?5:target.mid?3:1;
  return [0,base+Number(level<=target.level),7+stars,...(target.level>=10?[13]:[]),14,16];
}

export function tickSigns(signs,state,params) {
  if (!params) return;
  for (const m of signs) {
    const far=(m.event || !m.flags || m.flags===5) && Math.abs(m.anchorX-state.x)>params.distance;
    if (far) m.alpha=Math.max(0,(m.alpha||0)-1/params.fadeOut);
    else m.alpha=Math.min(1,(m.alpha||0)+1/params.fadeIn);
  }
}

export function portalRenderer(data,atlas) {
  if (data.schema!=="odin-sphere-port/portal-art@1") throw Error("portal art schema");
  const {scenes,clips,sprites,params}=data;
  const {dx,dy}=params;
  function draw(ctx,layers,opacity=1) {
    if (!layers) return;
    for (const [key,x,y,sx,sy,a,blend,angle] of layers) {
      const [u,v,w,h,ox,oy,res]=sprites[key];
      ctx.save();
      ctx.translate(x,y);
      if (angle) ctx.rotate(angle);
      ctx.scale(sx,sy);
      ctx.globalAlpha=opacity*a;
      ctx.globalCompositeOperation=blend===1?"lighter":blend===2?"multiply":"source-over";
      ctx.drawImage(atlas,u,v,w,h,ox,oy,w/res,h/res);
      ctx.restore();
    }
  }
  function paint(ctx,model,scale) {
    const {state,signs,sceneId,blocked,level,loop}=model;
    const defs=scenes[sceneId?.toLowerCase()];
    if (!signs) return;
    ctx.save();
    ctx.translate(innerWidth/2,innerHeight/2);
    ctx.scale(scale,scale);
    ctx.translate(-state.camX,state.camY);
    for (const m of signs) {
      m.hit=null;
      const src=defs?.[m.portalId||m.id];
      const type=m.event ? m.id==="item-box"?"check":"talk" : src?.type;
      const age=Math.max(0,(window.__dbg?.steps||0)-m.start);
      const y=(Number.isFinite(m.y)?-m.y:m.height)+(src?.checkDH||0);
      const anchor=m.anchorX+(src?.checkDX||0);
      if (!Number.isFinite(y) || Math.abs(m.x-state.camX)>state.viewW/2+400 ||
          Math.abs(y-state.camY)>state.viewH/2+600) continue;
      if (blocked || !clips[type] || (src?.hide && (!m.gate || m.lock)) || !m.alpha) continue;
      let x=anchor+(type===1?dx:type===2?-dx:0);
      if (!loop && !m.event) x=Math.max(state.bounds.x1+dx,Math.min(state.bounds.x2-dx,x));
      ctx.save();
      const top=-y-(m.event?225:dy);
      ctx.translate(x,top);
      // Project the same world-space placard used for this frame. Preserve a
      // labelled button if the player can reach a door outside the viewport.
      const px=innerWidth/2+(x-state.camX)*scale;
      const py=innerHeight/2+(top+state.camY-(m.event?20:31))*scale;
      if (m.alpha>.15 && px>20 && px<innerWidth-20 && py>20 && py<innerHeight-20) {
        m.hit={x:px,y:py,width:Math.max(64,136*scale),height:Math.max(44,86*scale)};
      }
      const n=m.destination?.level||0;
      for (const track of signTracks(m,level)) {
        const t=track===13?Math.floor(n/10):track===14?n%10:age%60;
        draw(ctx,clips[type][track][t],m.alpha);
      }
      ctx.restore();
    }
    ctx.restore();
  }
  return {params,paint};
}
