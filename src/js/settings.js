// System options belong to the browser profile, independently of story saves.
const storageKey="odin.settings.1";
const defaults={attack:"KeyJ",jump:"Space",skill:"KeyC",guard:"KeyK",rage:"KeyR",dodge:"KeyL",
  absorb:"KeyV",emit:"KeyB",bag:"KeyI",list:"KeyQ",map:"KeyM"};
const actions=Object.keys(defaults);
const pageDefaults={pageLeft:"KeyQ",pageRight:"KeyE"};
const pageActions=Object.keys(pageDefaults);
const directions={KeyW:"ArrowUp",KeyA:"ArrowLeft",KeyS:"ArrowDown",KeyD:"ArrowRight"};
const initial={bgm:100,se:100,voice:100,drama:100,output:"STEREO",hud:true,radar:true,
  minimap:true,category:7,message:0,gauges:0,tips:true,exp:true,fixedCamera:false,dropThrough:false,simpleMap:false,
  // Web-only comfort settings (docs/135). Browser-scoped, not story scoped.
  vibration:true,padStrength:60,inputMode:"keyboard"};
export const preferences={...initial};
let binding={...defaults};
let pages={...pageDefaults};
const canonical=new Set(Object.values(defaults));
function valid(key,value) {
  if (!Object.hasOwn(initial,key)) return false;
  if (key==="output") return value==="MONO" || value==="STEREO";
  if (key==="inputMode") return value==="keyboard" || value==="touch" || value==="gamepad";
  if (key==="category") return Number.isInteger(value) && value>=0 && value<=7;
  if (key==="message") return Number.isInteger(value) && value>=0 && value<=4;
  if (key==="gauges") return Number.isInteger(value) && value>=0 && value<=3;
  if (typeof initial[key]==="boolean") return typeof value==="boolean";
  return Number.isInteger(value) && value>=0 && value<=100;
}
function allowed(code) {
  return typeof code==="string" && (code==="Space" || /^(Key[A-Z]|Digit[0-9])$/.test(code) && !/^Key[WASDFPT]$/.test(code));
}
// The skill list and previous page share Q in different contexts. Never
// take away an existing item command or a fixed shop/world menu shortcut.
function pageAllowed(code) {
  return allowed(code) && !/^(Space|Key[CIJKLMX])$/.test(code) &&
    !actions.some(a=>a!=="list" && binding[a]===code);
}
function resolvePages() {
  for (const action of pageActions) if (!pageAllowed(pages[action])) {
    const candidates=[pageDefaults[action],"KeyU","KeyO",...Array.from({length:10},(_,i)=>"Digit"+i)];
    pages[action]=candidates.find(k=>pageAllowed(k) && !Object.values(pages).includes(k));
  }
}
try {
  const saved=JSON.parse(localStorage.getItem(storageKey));
  if (saved) {
    for (const k of Object.keys(initial)) if (valid(k,saved[k])) preferences[k]=saved[k];
    // Preserve all existing assignments, including profiles that already
    // bound R to something else before the berserk command was available.
    if (saved.keys && typeof saved.keys==="object" && !Object.hasOwn(saved.keys,"rage")) {
      const used=Object.values(saved.keys);
      saved.keys.rage=[defaults.rage,...Object.values(defaults)].find(code=>!used.includes(code));
    }
    const keys=actions.map(a=>saved.keys?.[a]);
    if (keys.every(allowed) && new Set(keys).size===actions.length)
      binding=Object.fromEntries(actions.map(a=>[a,saved.keys[a]]));
    const {pageLeft,pageRight}=saved.pages||{};
    if (allowed(pageLeft) && allowed(pageRight) && pageLeft!==pageRight) pages={pageLeft,pageRight};
    resolvePages();
  }
} catch { /* A disabled or damaged settings store must not block startup. */ }
function persist() {
  try {localStorage.setItem(storageKey,JSON.stringify({...preferences,keys:binding,pages}));} catch {}
}
export const keySettings={
  get keys(){return [...actions,...pageActions].map(action=>({action,code:binding[action]??pages[action]}));},
  bind(action,code) {
    if (pageActions.includes(action)) {
      if (!pageAllowed(code)) return false;
      const other=pageActions.find(a=>pages[a]===code);
      if (other) pages[other]=pages[action];
      pages[action]=code;
      persist();
      return true;
    }
    if (!Object.hasOwn(defaults,action) || !allowed(code)) return false;
    const other=actions.find(a=>binding[a]===code);
    if (other) binding[other]=binding[action];
    binding[action]=code;
    resolvePages();
    persist();
    return true;
  },
  reset(){binding={...defaults};pages={...pageDefaults};persist();return true;}
};
export function setPreference(key,value) {
  if (!valid(key,value)) return false;
  preferences[key]=value;
  persist();
  return true;
}
export function controlCode(code) {
  const action=actions.find(a=>binding[a]===code);
  if (action) return defaults[action];
  // A freed physical key must not also invoke its old default action.
  return canonical.has(code) ? null : code;
}
export function actionKey(action) {
  return (binding[action]??pages[action]).replace(/^(Key|Digit)/,"");
}
export const menuDirection=code=>directions[code]??code;
export const pageCode=code=>code===pages.pageLeft?"KeyQ":code===pages.pageRight?"KeyE":null;
// Only translate physical keyboard events. Pads and pointer targets already
// emit logical commands. Don't resurrect an old Q or E after a rebind.
export function panelCode(code,paging,remap) {
  const page=paging && pageCode(code);
  if (page) return page;
  const key=remap?controlCode(code):code;
  return paging && (key==="KeyQ" || key==="KeyE") ? null : menuDirection(key);
}

// v2.0 quality lives in its own module (single storage key `odin.quality.1`),
// re-exported here so pause/settings code can treat it as a browser preference
// without splitting the state between two stores.
export {getQuality, setQuality, subscribe as subscribeQuality} from "./quality.js";
