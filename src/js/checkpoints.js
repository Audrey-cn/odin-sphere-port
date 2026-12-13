// Each round owns a separate, zero-based table. Entering its first nonzero
// checkpoint activates the start as well. Visited rooms persist in the save.
export function activePoints(entries,route,chapter,visited) {
  const points=new Set();
  let start;
  for (const [id,entry] of Object.entries(entries||{})) {
    const n=Number(id);
    if (route.scenes[n]?.chapter!==chapter) continue;
    if (entry.index===0) start=n;
    else if (visited.has(n)) points.add(n);
  }
  if (points.size && start!=null) points.add(start);
  return points;
}

const dirs={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
export function nextPoint(points,route,from,code) {
  const [x,y]=route.scenes[from].anchor;
  const [dx,dy]=dirs[code]||[0,0];
  let best,cost=Infinity;
  for (const n of [...points].sort((a,b)=>a-b)) {
    if (n===from) continue;
    const [a,b]=route.scenes[n].anchor;
    const distance=Math.hypot(a-x,b-y);
    if (!distance) continue;
    const dot=((a-x)*dx+(b-y)*dy)/distance;
    if (dot<0) continue;
    const value=distance*(dot<.707107?2:distance<150 && dot>.927155 ? .5 : 1);
    if (value<cost) {best=n;cost=value;}
  }
  return best;
}

// The map owns the input while selecting a checkpoint. Opening or cancelling
// the cursor must not send the same button through to the world map.
export function pointSelector({route,node,points,entries,messages,redraw,transfer,sound}) {
  const button=document.createElement("button");
  button.dataset.travelPoint="";
  const cancel=document.createElement("button");
  cancel.dataset.travelPoint="";
  cancel.hidden=true;
  cancel.textContent="K　取消";
  const options=document.getElementById("options");
  options.append(button,cancel);
  let selected=null;
  const label=messages[815].replace("@#(22)","P　");
  button.textContent=label;
  function choose(n) {
    if (n!==node && !points.has(n)) return;
    if (n===selected) {
      if (n===node) {sound("cancel");return;}
      sound("confirm");
      transfer(n,entries[n].id);
      return;
    }
    sound(selected===null?"confirm":"select");
    selected=n;
    options.dataset.travelPoint=String(n);
    button.textContent=n===node?"↑ ↓ ← →　移動游標":"C"+entries[n].index+"　F　移動";
    cancel.hidden=false;
    const world=options.querySelector("[data-world]");
    if (world) world.hidden=true;
    redraw();
  }
  function stop() {
    if (selected===null) return;
    selected=null;
    delete options.dataset.travelPoint;
    button.textContent=label;
    cancel.hidden=true;
    const world=options.querySelector("[data-world]");
    if (world) world.hidden=false;
    redraw();
  }
  function begin() {choose(node);}
  button.onclick=()=>{button.blur();selected===null?begin():choose(selected);};
  cancel.onclick=()=>{cancel.blur();sound("cancel");stop();};
  function key(code) {
    if (selected===null) {
      if (code!=="KeyP") return false;
      begin();
    } else if (dirs[code]) {
      const next=nextPoint(points,route,selected,code);
      if (next!=null) choose(next);
    } else if (["Escape","KeyK","KeyP","KeyM","Backspace"].includes(code)) {
      sound("cancel");stop();
    } else if (["Enter","Space","KeyJ","KeyF"].includes(code)) choose(selected);
    return true;
  }
  return {button,cancel,choose,stop,key,get selected(){return selected;}};
}
