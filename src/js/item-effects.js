import * as THREE from "../vendor/three.module.js";

// THROW / DUMP potion effects.
//
// Evidence (docs/133 static disassembly of eboot.bin):
//  - dispatch is by item id (TBH 0x812a50d4), not by subtype (A)
//  - parameter row comes from the 30×144 bottle table 0x81822ba8, columns
//    row+0x1c+12*grade (9 grades × 3 float), read at 0x812a4fbc..0x812a4fda (A)
//  - 376/377/393 write int(seconds*60) to +0x1120+0xc and it is decremented
//    every frame by 0x8125b584 (A). 376/377 take column 1, 393 column 0.
//  - 394 count = 8 + int(8*range/100), 396 count = 10 + int(10*distance/100) (A)
//  - 378 stores HP absorb and count at +0x1220+0xc/+0x10, read at 0x812e8bc6 (A−)
//  - 387 stores effect percent at +0x121c (A)
//  - "power" columns land at +0xd44 = value*0.01 and are exposed by the virtual
//    getter at vtable+0x64 (0x812cd86d) as an attack/force scalar (A−). The
//    final damage formula is not disassembled yet, so the web maps the scalar
//    through POWER_TO_HP and marks it TODO(对齐).
//  - 403's duration column is not read in its case (negative result) and 404
//    is a placeholder; neither is implemented.
//
// Web-only gameplay durations/values are marked 网页适配 in the snapshot so a
// test or document never mistakes them for original behaviour.

const POWER_TO_HP = 2;      // TODO(对齐): +0xd44 getter caller damage formula
const WEB_POISON_SECONDS = 6;   // poison smoke object lifetime is not in docs/133
const WEB_OOZE_SECONDS = 6;     // 403 summon duration unknown (negative result)
const WEB_MORPH_SECONDS = 5;    // 387 stores only an effect percentage
const WEB_STUN_SECONDS = 1.5;   // 393 light lasts 120 s; blind length is unproven

export const THROW_POTIONS = {
  376: "fire", 377: "cyclone", 378: "drain", 387: "morph",
  393: "flash", 394: "poison", 396: "volcano", 403: "ooze",
};

function glowTexture(hex) {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  const r = (hex >> 16) & 255, gg = (hex >> 8) & 255, b = hex & 255;
  const grad = g.createRadialGradient(32, 26, 2, 32, 32, 31);
  grad.addColorStop(0, "rgba(255,255,255,0.95)");
  grad.addColorStop(0.45, `rgba(${r},${gg},${b},0.65)`);
  grad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// docs/133 §2 / §4: build the runtime specification from the grade row.
// Returns null for id 404 or a row that documents itself as unreadable.
export function potionSpec(id, values) {
  if (!THROW_POTIONS[id]) return null;
  const row = Array.isArray(values) ? values.map(Number) : [];
  const power = Math.max(0, (row[0] || 0) / 100);     // +0xd44 (A−)
  const seconds = Math.max(0, row[1] || 0);
  switch (id) {
    case 376:
      return {id, kind: "fire", power, lifeFrames: Math.round(seconds * 60),
        halfW: 120, height: 160, tick: .8, damage: Math.max(1, Math.round(power * POWER_TO_HP / 2)),
        source: {seconds: "A", power: "A-"}};
    case 377:
      return {id, kind: "cyclone", power, lifeFrames: Math.round(seconds * 60),
        halfW: 110, height: 210, tick: .5, damage: Math.max(1, Math.round(power * POWER_TO_HP / 2)),
        lift: true, source: {seconds: "A", power: "A-"}};
    case 378:
      return {id, kind: "drain", absorb: Math.round(row[0] || 0), count: Math.round(row[1] || 0),
        radius: 150, source: {absorb: "A-", count: "A-"}};
    case 387:
      return {id, kind: "morph", percent: Math.round(row[0] || 0), radius: 170,
        morphSeconds: WEB_MORPH_SECONDS, source: {percent: "A", seconds: "B"}};
    case 393:
      return {id, kind: "flash", power, lightFrames: Math.round((row[0] || 0) * 60),
        stunSeconds: WEB_STUN_SECONDS, source: {lightFrames: "A", power: "A-", stun: "B"}};
    case 394: {
      const count = 8 + Math.trunc(8 * (row[1] || 0) * .01);     // A
      return {id, kind: "poison", power, count, lifeFrames: WEB_POISON_SECONDS * 60,
        halfW: 70 + count * 7, height: 150, tick: 1, damage: Math.max(1, Math.round(power * POWER_TO_HP / 2)),
        source: {count: "A", life: "B", power: "A-"}};
    }
    case 396: {
      const count = 10 + Math.trunc(10 * (row[1] || 0) * .01);   // A
      return {id, kind: "volcano", power, count, spread: 60 + 6 * (row[1] || 0),
        lifeFrames: 40, damage: Math.max(1, Math.round(power * POWER_TO_HP)),
        source: {count: "A", power: "A-"}};
    }
    case 403:
      return {id, kind: "ooze", count: 2, lifeFrames: WEB_OOZE_SECONDS * 60,
        halfW: 58, height: 30, slow: .4, tick: .6, damage: 0,
        source: {count: "A", life: "B"}};
    default:
      return null;
  }
}

export class ItemEffects {
  constructor(scene, hooks) {
    this.scene = scene;
    this.hooks = hooks || {};
    this.group = new THREE.Group();
    this.group.name = "potion-effects";
    scene.add(this.group);
    this.textures = new Map();
    this.projectiles = [];
    this.zones = [];
    this.bursts = [];
    this.frame = 0;
    this.stats = {casts: 0, launched: 0, landed: 0, ticks: 0, hits: 0, visuals: 0, clears: 0};
    this.last = null;
    this.seq = 0;
  }

  tex(hex) {
    if (!this.textures.has(hex)) this.textures.set(hex, glowTexture(hex));
    return this.textures.get(hex);
  }

  color(kind) {
    return {fire: 0xff8a2a, cyclone: 0x9fd8ff, poison: 0x86e04a,
      volcano: 0xff4a1a, ooze: 0x8a6a2a, flash: 0xfff4c0, drain: 0x5fe8ff,
      morph: 0xe07aff}[kind] ?? 0xffffff;
  }

  mesh(kind, x, y, w, h, opacity = 1) {
    const material = new THREE.MeshBasicMaterial({
      map: this.tex(this.color(kind)), color: this.color(kind), transparent: true,
      opacity, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    m.position.set(x, y, 0);
    m.scale.set(w, h, 1);
    m.renderOrder = 120;
    this.group.add(m);
    this.stats.visuals++;
    return m;
  }

  dropMesh(m) {
    if (!m) return;
    this.group.remove(m);
    m.geometry.dispose();
    m.material.dispose();
  }

  ground(x) {
    return this.hooks.ground ? this.hooks.ground(x) : 0;
  }

  // mode THROW: ballistic vial from the hand. mode DUMP: poured at the feet.
  cast(item, mode, origin) {
    const spec = potionSpec(item.id, item.values);
    if (!spec) return false;
    const {x, facing} = origin;
    this.stats.casts++;
    this.last = {...spec, mode, x, facing, grade: item.grade, values: item.values.slice()};
    if (mode === "DUMP") {
      const gx = x + facing * 12;
      this.trigger(spec, gx, this.ground(gx), facing);
      return true;
    }
    this.launch(item, spec, origin);
    return true;
  }

  launch(item, spec, {x, y, facing}) {
    const bounds = this.hooks.bounds?.() || {x1: -Infinity, x2: Infinity};
    const p = {
      id: item.id, spec, dir: item.dir, clip: item.idle,
      x, y, vx: facing * 600, vy: -300, facing, age: 0, land: false,
      actor: null, token: {},
      box() { return {x1: this.x - 18, x2: this.x + 18, y1: this.y - 18, y2: this.y + 18}; },
    };
    p.vx = facing * 600;
    p.bounds = bounds;
    // 81334a2a..(docs/128): (10*facing,-5) per frame and 0.7 per frame²; the
    // web uses the same px/s-units as the hero physics (×60, ×3600).
    this.stats.launched++;
    this.projectiles.push(p);
    const token = p.token;
    Promise.resolve(this.hooks.spawnRig?.(item.dir, item.idle, x, y))
      .then(actor => {
        if (!actor || p.token !== token || p.land) { actor?.actor?.dispose(); return; }
        p.actor = actor.actor;
        p.actor.group.position.set(p.x, p.y, 0);
      })
      .catch(err => console.warn("potion bottle", err));
    return p;
  }

  landProjectile(p, x, y) {
    if (p.land) return;
    p.land = true;
    p.token = null;
    p.actor?.dispose(); p.actor = null;
    this.stats.landed++;
    if (this.hooks.shatter) this.hooks.shatter(x, y);
    this.trigger(p.spec, x, this.ground(x), p.facing);
  }

  trigger(spec, x, floor, facing) {
    const life = Math.max(1, spec.lifeFrames || 60);
    switch (spec.kind) {
      case "fire": case "cyclone": case "poison": case "ooze": {
        // docs/133: poison and volcano counts are object counts, not pixels;
        // the web spreads them over the recorded half width.
        const zone = {
          spec, x, floor, facing, age: 0, life, next: 0, kind: spec.kind,
          halfW: spec.halfW, height: spec.height, damage: spec.damage,
          tick: spec.tick, props: [],
        };
        if (spec.kind === "ooze") {
          for (let i = 0; i < (spec.count || 2); i++) {
            const ox = x + (i ? 34 : -34);
            const props = {x: ox, floor: this.ground(ox), halfW: spec.halfW, height: spec.height};
            zone.props.push({...props, mesh: this.mesh("ooze", ox, props.floor + 14, props.halfW * 2, 34, .7)});
          }
        } else if (spec.kind === "poison") {
          // docs/133: 394 spawns 8 + int(8*range) discrete smoke objects. Keep
          // that object count and spread them across the recorded range.
          const n = Math.max(1, spec.count || 1);
          const step = (spec.halfW * 2) / n;
          for (let i = 0; i < n; i++) {
            const ox = x - spec.halfW + step * (i + .5);
            const floorY = this.ground(ox);
            zone.props.push({x: ox, floor: floorY, halfW: Math.max(30, step * 1.4), height: spec.height,
              mesh: this.mesh("poison", ox, floorY + spec.height / 2, step * 1.6, spec.height, .8)});
          }
        } else {
          const w = spec.halfW * 2;
          zone.props.push({x, floor, halfW: spec.halfW, height: spec.height,
            mesh: this.mesh(spec.kind, x, floor + spec.height / 2, w, spec.height, .85)});
        }
        this.zones.push(zone);
        break;
      }
      case "volcano": {
        const count = Math.max(1, spec.count || 1);
        const span = Math.min(720, spec.spread || 300);
        const step = span / count;
        const hit = new Set();
        for (let i = 0; i < count; i++) {
          const ex = x + facing * (step * i + step / 2);
          const floorY = this.ground(ex);
          this.bursts.push({
            spec, x: ex, floor: floorY, facing, age: 0, life: spec.lifeFrames,
            damage: spec.damage, hit, kind: "volcano",
            mesh: this.mesh("volcano", ex, floorY + 90, 96, 190, .9),
          });
        }
        break;
      }
      case "flash": {
        const viewW = this.hooks.viewW?.() || 900;
        for (const e of this.hooks.enemies?.() || []) {
          if (e.hp <= 0 || e.state === "DEAD") continue;
          if (this.hooks.cameraX && Math.abs(e.x - this.hooks.cameraX()) > viewW) continue;
          this.hooks.status?.(e, {stun: spec.stunSeconds});
        }
        if (this.hooks.flash) this.hooks.flash(.55);
        this.bursts.push({
          spec, x, floor, facing, age: 0, life: Math.min(spec.lightFrames, 90),
          kind: "flash", damage: 0, hit: new Set(),
          mesh: this.mesh("flash", x, floor + 140, 260, 260, .9),
        });
        break;
      }
      case "drain": {
        const radius = spec.radius || 150;
        const hit = new Set();
        for (const e of this.hooks.enemies?.() || [])
          if (e.hp > 0 && e.state !== "DEAD" && Math.abs(e.x - x) <= radius) hit.add(e);
        for (const e of hit) this.hooks.strike?.(e, 1, x);
        this.stats.hits += hit.size;
        this.hooks.heal?.(spec.absorb || 0);
        this.hooks.phozons?.(x, floor + 80, spec.count || 0);
        this.bursts.push({
          spec, x, floor, facing, age: 0, life: 90, kind: "drain",
          damage: 0, hit, mesh: this.mesh("drain", x, floor + 90, 170, 190, .8),
        });
        break;
      }
      case "morph": {
        const radius = spec.radius || 170;
        for (const e of this.hooks.enemies?.() || [])
          if (e.hp > 0 && e.state !== "DEAD" && Math.abs(e.x - x) <= radius)
            this.hooks.status?.(e, {morph: spec.morphSeconds});
        this.bursts.push({
          spec, x, floor, facing, age: 0, life: 80, kind: "morph",
          damage: 0, hit: new Set(), mesh: this.mesh("morph", x, floor + 100, 200, 200, .85),
        });
        break;
      }
    }
    return true;
  }

  update(dt) {
    this.frame += dt * 60;
    const bounds = this.hooks.bounds?.() || {x1: -Infinity, x2: Infinity};
    // Thrown bottles.
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      if (p.land) {
        this.projectiles.splice(i, 1);
        continue;
      }
      p.age += dt;
      p.vy -= 2400 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.actor?.group.position.set(p.x, p.y, 0);
      // Contact with any live hurt box lands the vial early.
      const box = p.box();
      let contact = false;
      for (const e of this.hooks.enemies?.() || []) {
        if (e.hp <= 0 || e.state === "DEAD") continue;
        const hb = e.hitbox();
        if (box.x2 >= hb.x1 && box.x1 <= hb.x2 && box.y2 >= hb.y1 && box.y1 <= hb.y2) {
          contact = true;
          break;
        }
      }
      const floor = this.ground(p.x);
      if (contact || p.y <= floor + 6 || p.age > 3 ||
          p.x < bounds.x1 + 10 || p.x > bounds.x2 - 10) {
        this.landProjectile(p, Math.max(bounds.x1 + 20, Math.min(bounds.x2 - 20, p.x)),
          contact ? p.y : floor);
      }
    }
    // Continuous zones.
    for (let i = this.zones.length - 1; i >= 0; i--) {
      const z = this.zones[i];
      z.age += dt * 60;
      const alive = z.age < z.life;
      for (const prop of z.props) {
        const fade = alive ? Math.min(1, z.age / 8) * (0.8 + 0.2 * Math.sin(z.age * .4)) : 0;
        prop.mesh.material.opacity = Math.max(0, fade * .85);
      }
      if (z.age >= z.next) {
        z.next += (z.tick || .8) * 60;
        this.stats.ticks++;
        const hit = new Set();
        for (const prop of z.props) {
          for (const e of this.hooks.enemies?.() || []) {
            if (e.hp <= 0 || e.state === "DEAD" || hit.has(e)) continue;
            if (Math.abs(e.x - prop.x) > prop.halfW) continue;
            const hb = e.hitbox();
            if (hb.y2 < prop.floor - 30 || hb.y1 > prop.floor + prop.height) continue;
            hit.add(e);   // one tick per enemy even when smoke objects overlap
            if (z.damage > 0) {
              this.hooks.strike?.(e, z.damage, prop.x);
              this.stats.hits++;
            }
            if (z.spec.lift) this.hooks.status?.(e, {lift: .2});
            if (z.spec.slow) this.hooks.status?.(e, {slow: z.spec.slow * 3, factor: .4});
            if (z.spec.kind === "poison") this.hooks.status?.(e, {stun: .2});
          }
        }
      }
      if (!alive) {
        for (const prop of z.props) this.dropMesh(prop.mesh);
        this.zones.splice(i, 1);
      }
    }
    // One-shot bursts (volcano pillars, flash light, drain, morph).
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.age += dt * 60;
      const fade = Math.max(0, 1 - b.age / b.life);
      b.mesh.material.opacity = fade * .9;
      if (b.kind === "volcano" && b.age < 3 && b.damage > 0) {
        for (const e of this.hooks.enemies?.() || []) {
          if (e.hp <= 0 || e.state === "DEAD" || b.hit.has(e)) continue;
          if (Math.abs(e.x - b.x) > 42) continue;
          const hb = e.hitbox();
          if (hb.y2 < b.floor - 30 || hb.y1 > b.floor + 170) continue;
          b.hit.add(e);
          this.hooks.strike?.(e, b.damage, b.x);
          this.stats.hits++;
        }
      }
      if (b.age >= b.life) {
        this.dropMesh(b.mesh);
        this.bursts.splice(i, 1);
      }
    }
  }

  snapshot() {
    return {
      frame: Math.round(this.frame),
      stats: {...this.stats},
      last: this.last ? {...this.last} : null,
      projectiles: this.projectiles.map(p => ({id: p.id, x: Math.round(p.x), y: Math.round(p.y), age: +p.age.toFixed(2)})),
      zones: this.zones.map(z => ({id: z.spec.id, kind: z.kind, x: Math.round(z.x),
        age: Math.round(z.age), life: z.life, damage: z.damage, halfW: z.halfW,
        count: z.props.length, meshes: z.props.map(p => Math.round(p.mesh.material.opacity * 100) / 100)})),
      bursts: this.bursts.map(b => ({id: b.spec.id, kind: b.kind, x: Math.round(b.x), age: Math.round(b.age), life: b.life})),
      visuals: this.group.children.length,
      enemies: (this.hooks.enemies?.() || []).map(e => ({kind: e.kind, x: Math.round(e.x), hp: e.hp,
        state: e.state, morph: +(e.morphT || 0).toFixed(2), stun: +(e.stunT || 0).toFixed(2),
        slow: +(e.slowT || 0).toFixed(2)})),
    };
  }

  clear() {
    for (const p of this.projectiles) { p.token = null; p.actor?.dispose(); }
    this.projectiles.length = 0;
    for (const z of this.zones) for (const prop of z.props) this.dropMesh(prop.mesh);
    this.zones.length = 0;
    for (const b of this.bursts) this.dropMesh(b.mesh);
    this.bursts.length = 0;
    this.frame = 0;
    this.stats.clears++;
  }

  dispose() {
    this.clear();
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
    this.scene.remove(this.group);
  }
}
