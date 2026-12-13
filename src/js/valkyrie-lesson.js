// FIRST_STAGE_04. The caller advances the generator once per simulation step.
// Training summons are independent of EnemyArrange's two rated waves.
function action(clip) {
  if (/^ATTACK[234]?$/.test(clip)) return 100;
  if (clip==="SLIDE") return 102;
  if (clip==="GUARD") return 17;
  if (clip==="DODGE" || clip==="AIR_DODGE") return 19;
  if (/^CHARGE[23]?$/.test(clip)) return 103;
  if (clip==="DASH_ATTACK" || clip==="DASH_ATTACK_END") return 105;
  if (clip==="UP_ATTACK") return 104;
  if (clip==="DOWN_ATTACK" || clip==="DOWN_ATTACK_END") return 106;
  // State 107 is just gliding. 108 runs G_ATTACK_1 through G_ATTACK_5.
  if (clip?.startsWith("GLIDE_ATTACK")) return 108;
  return 0;
}

function* drills(api,r) {
  let guarding=0;
  for (const row of r.drills) {
    const {hint,state,spawn}=row;
    let phase="action",since=0;
    for (let tick=1;;tick++) {
      const clip=api.clip(),current=action(clip);
      guarding=current===17 ? guarding+1 : 0;
      if (spawn && (phase==="action" || spawn.repeat) &&
          tick>spawn.after && !api.has(spawn.classId))
        api.spawn(spawn.classId,spawn.variant,spawn.side??0,spawn.height??0);

      const active=phase==="exit" || (phase==="action" && tick>(row.promptAfter??0));
      api.hint(active ? hint : null);
      if (phase==="action") {
        // queued combo buttons don't count until that ground attack is playing.
        const comboIndex=current===100 ? (Number(clip.slice(6))||1)-1 : -1;
        if (current===state && tick>(row.checkAfter??0) &&
            (state!==100 || comboIndex>=r.combo) && (state!==17 || guarding>r.guard)) {
          phase=state===17 || state===19 ? "wait" : "exit";
          since=tick;
        }
      } else if (phase==="exit") {
        if (current!==state && tick-since>(row.exitAfter??0)) {
          phase="wait";
          since=tick;
        }
      } else if (tick-since>row.wait) {
        if (!row.clear || !api.has(spawn.classId)) break;
        yield hint+":clear:"+spawn.classId;
        continue;
      }
      yield hint+":"+phase;
    }
    yield hint+":done";
  }
}

function* notices(api,...ids) {
  api.hint(null);
  for (const id of ids) yield* api.notice(id,...api.rules.notices[id]);
}

function* combat(api,r) {
  yield* drills(api,r);
  for (let t=1;t<=r.clearAfter || api.has(64) || api.has(65);t++) yield "334:clear";
  yield* notices(api,334);
  for (let t=0;t<r.battleAfter;t++) yield "battle:wait";
  api.battle();
  while (!api.won() && !api.lights()) yield "battle:lights";
  if (api.lights()) yield* notices(api,335,336);
  while (!api.won()) yield "battle:clear";
}

function* harvest(api,r) {
  const plant=()=>api.garden?.rows.find(p=>p.seed===r.seed && !p.done);
  const held=id=>!!api.inventory.carried[id];
  const fruit=()=>held(r.fruit) || api.hasDrop(r.fruit);
  // A won room can be reloaded midway through the lesson. Observe the
  // preserved plant, dropped fruit and actual bag before requesting recovery.
  let intro=false,restored=false,supplied=false;
  function replenish(received=0) {
    // Loose lights aren't persisted. Count those already inside this sapling.
    const deficit=r.phozons-received-api.powers.phozons-api.lights();
    if (deficit<=0) supplied=false;
    else if (!supplied) {
      api.restoreLights(deficit);
      supplied=true;
    }
  }
  while (!api.ate()) {
    if (!plant() && !fruit()) {
      if (!held(r.seed)) {
        const full=!api.inventory.space(api.inventory.item(r.seed));
        if (!restored && !full && !api.hasDrop(r.seed)) {
          api.restoreSeed();
          restored=true;
        }
        api.hint(null);
        yield full ? "seed:bag-full" : api.seed() ? "seed:recover" : "seed:pickup";
        continue;
      }
      if (!intro) {
        intro=true;
        for (let t=0;t<r.seedAfter;t++) yield "seed:wait";
        yield* notices(api,197,337,199,338);
        continue;
      }
      if (api.powers.phozons<r.phozons) {
        replenish();
        api.hint(null);
        yield "seed:absorb";
        continue;
      }
      api.hint(r.plantHint);
      yield "seed:plant";
      continue;
    }
    intro=true;
    restored=supplied=false;
    if (plant() && !fruit()) {
      yield* notices(api,206);
      const p=plant();
      while (!api.ate() && !fruit() && p && !p.done && p.phase!=="fruit") {
        replenish(p.received);
        api.hint(r.emitHint);
        yield "seed:grow";
      }
    }
    if (api.ate()) break;
    yield* notices(api,208);
    while (!api.ate() && (plant() || fruit())) {
      api.hint(r.eatHint);
      yield held(r.fruit) ? "fruit:eat" : fruit() ? "fruit:pickup" : "fruit:harvest";
    }
  }
  yield* notices(api,340,211);
}

export function* valkyrieLesson(api) {
  const r=api.rules;
  if (!api.won()) yield* combat(api,r);
  if (!api.ate()) yield* harvest(api,r);
  api.hint(null);
  api.unlock();
  for (let t=0;t<600;t++) yield "exit:open";
  api.hint(r.exitHint);
}
