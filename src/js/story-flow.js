// Pure scheduling only. The caller owns saving, the book, combat and skip input.
function checked(flow) {
  if (flow?.schema !== "odin-sphere-port/story-flow@1") throw Error("剧情流程版本不兼容");
  return flow;
}

export function storyQueue(flow,hero,chapter,group="start") {
  const book=checked(flow).books[hero];
  if (!book?.chapters || !Number.isInteger(chapter) || chapter<0 || chapter>7)
    throw RangeError("无效的剧情卷或章节");
  if (group==="prologue" || group==="afterTutorial")
    return chapter<=1 ? [...book[group]] : [];
  if (!chapter || !["start","boss","end","outro"].includes(group))
    throw RangeError("无效的剧情分组");
  const current=book.chapters[chapter-1];
  if (group==="outro") return [...current.end];
  if (group==="end") return [...current.end,...(book.chapters[chapter]?.start || [])];
  return [...current[group]];
}

// The normal F6_2 script tests its condition *after* F6_2_1 sets flag 740.
// Supply the cumulative story record, including that first scene. A title
// held in common by different players may have distinct clips under one flag.
export function completeEnding(flow,seenIds) {
  const groups=checked(flow).finale.completeFlags;
  if (!groups || Object.keys(groups).length!==30) throw Error("结局记录不完整");
  const seen=new Set(seenIds);
  return Object.values(groups).every(ids=>ids.some(id=>seen.has(id)));
}

// choices are the heroes in the order selected, including this encounter.
// "credits" and "complete" are separate script entries. Do not infer the
// staff-roll unlock from a correct sequence in just one playthrough.
export function finaleQueue(flow,choices,group) {
  const f=checked(flow).finale;
  if (!Array.isArray(choices) || choices.length>f.battles.length ||
      (f.uniqueHeroes && new Set(choices).size!==choices.length) ||
      choices.some(hero=>!flow.books[hero]?.chapters))
    throw RangeError("无效的终焉出场角色");
  if (group==="prologue") return [...f.prologue];
  if (group==="before" || group==="after") {
    if (!choices.length) return [];
    return [f.battles[choices.length-1][group][choices.at(-1)]];
  }
  if (!["ending","credits","complete","curtain"].includes(group))
    throw RangeError("无效的终焉分组");
  if (choices.length!==f.battles.length) return [];
  const fulfilled=choices.every((hero,n)=>hero===f.prophecy[n]);
  if (group==="ending") return [...(fulfilled ? f.ending : f.failed)];
  return fulfilled ? [...f[group]] : [];
}
