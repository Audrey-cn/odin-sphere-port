// Find one inventory slot through visible categories. Works with distinct
// grades/remainders of a bottle, without relying on Object.keys ordering.
export async function selectSlot(ev,tap,wanted) {
  const seen=new Set();
  for (let n=0;n<100;n++) {
    const row=await ev(`(()=>{
      const box=document.querySelector("#itemRing");
      if (!box) throw Error("item ring closed");
      return {page:box.dataset.page,slot:box.dataset.slot,
        next:box.querySelector(".ring-next")?.textContent.trim()[0],
        title:box.querySelector(".ring-title")?.textContent,
        count:box.querySelectorAll(".ring-slot").length};
    })()`);
    if (row.slot===String(wanted)) return row.title;
    if (!row.count || seen.has(row.page)) break;
    seen.add(row.page);
    for (let i=1;i<row.count;i++) {
      await tap("ArrowRight");
      if (await ev("document.getElementById('itemRing').dataset.slot")===String(wanted))
        return ev("document.querySelector('#itemRing .ring-title').textContent");
    }
    if (!row.next) break;
    await tap((/^\d$/.test(row.next)?"Digit":"Key")+row.next);
  }
  throw Error("missing inventory slot "+wanted+" in "+seen.size+" pages");
}
