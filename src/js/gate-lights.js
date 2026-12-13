// Gate effects use the scene as the destination of their blend operations.
// A transparent 2D overlay cannot multiply the wall or add the light behind
// the characters. Keep one atlas and a reusable mesh pool across rooms.
import * as THREE from "../vendor/three.module.js";

export function gateLights(scene,{gates,sprites,scenes},image) {
  const texture=new THREE.Texture(image);
  texture.flipY=false;
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.needsUpdate=true;
  const pool=[],geometry=new Map();
  function quad(key) {
    if (geometry.has(key)) return geometry.get(key);
    const [u,v,w,h,ox,oy,res]=sprites[key];
    const geo=new THREE.PlaneGeometry(w/res,h/res);
    geo.translate(ox+w/res/2,-oy-h/res/2,0);
    const uv=geo.getAttribute("uv");
    for(let i=0;i<4;i++) uv.setXY(i,(u+w*uv.getX(i))/image.width,(v+h*(1-uv.getY(i)))/image.height);
    geometry.set(key,geo);
    return geo;
  }
  function layer(i,key,blend) {
    const geo=quad(key);
    let slot=pool[i];
    if (!slot) {
      const mesh=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({
        map:texture,transparent:true,side:THREE.DoubleSide,forceSinglePass:true,
        depthWrite:false,depthTest:false
      }));
      mesh.renderOrder=-5000+i;
      mesh.name="gate-light";
      scene.add(mesh);
      slot=pool[i]=mesh;
    }
    slot.visible=true;
    slot.geometry=geo;
    const mat=slot.material;
    if (mat.userData.mode!==blend) {
      mat.userData.mode=blend;
      mat.blending=blend===1?THREE.AdditiveBlending:blend===2?THREE.CustomBlending:THREE.NormalBlending;
      // The atlas stores the inverse of the subtractive plate. With
      // premultiplied alpha the result is dst * ((1-a) + a * inverse).
      mat.premultipliedAlpha=blend===2;
      if (blend===2) {
        mat.blendSrc=THREE.DstColorFactor;
        mat.blendDst=THREE.OneMinusSrcAlphaFactor;
        mat.blendSrcAlpha=THREE.OneFactor;
        mat.blendDstAlpha=THREE.OneMinusSrcAlphaFactor;
      }
      mat.needsUpdate=true;
    }
    return slot;
  }
  return (markers,sceneId,now)=>{
    let count=0;
    const definitions=scenes[sceneId?.toLowerCase()];
    for (const m of markers) {
      const src=definitions?.[m.id];
      const id=m.flags===3?218:m.flags===2 || src?.warp?217:null;
      if (!id || !Number.isFinite(m.y)) continue;
      const age=Math.max(0,now-m.start);
      const x=m.anchorX+(src?.checkDX||0), y=-m.y+(src?.checkDH||0);
      for (const {frames,loop} of gates[id]) {
        const n=frames.length;
        const at=age<n?age:loop<0?-1:loop+(age-loop)%(n-loop);
        if (at<0) continue;
        for (const [key,dx,dy,sx,sy,alpha,blend,angle=0] of frames[at]) {
          const mesh=layer(count++,key,blend);
          mesh.position.set(x+dx,y-dy,0);
          mesh.scale.set(sx,sy,1);
          mesh.rotation.z=-angle;
          mesh.material.opacity=alpha;
          mesh.material.color.setHex(m.dormant?0x505050:0xffffff);
        }
      }
    }
    for(let i=count;i<pool.length;i++) pool[i].visible=false;
  };
}
