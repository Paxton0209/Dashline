// Export-flow acceptance: search → open → export size → Copy SVG → clipboard
// outcomes → stale-promise isolation → focus return. Clipboard, execCommand and
// the stored preference are stubbed deterministically before page scripts run;
// waits are event/state driven, never fixed sleeps.
//
// DASHLINE_URL      development server (default http://127.0.0.1:8864)
// DASHLINE_ENGINES  comma list (default chromium,webkit,firefox)
const pw=require('playwright'),assert=require('assert');
const URL=process.env.DASHLINE_URL||'http://127.0.0.1:8864';
const ENGINES=(process.env.DASHLINE_ENGINES||'chromium,webkit,firefox').split(',').map(s=>s.trim()).filter(Boolean);
if(!ENGINES.length||ENGINES.some(name=>!['chromium','webkit','firefox'].includes(name)))
  throw new Error('DASHLINE_ENGINES must select chromium, webkit or firefox');
const GLOVEBOX='vehicle/glovebox',SWAP='general/swap',STORED_PX=32;

// Runs in the page before any product script.
function installStubs(storedPx){
  // Keep automated copy tests silent, even on a workstation with audio enabled.
  for(const name of ['AudioContext','webkitAudioContext'])
    Object.defineProperty(window,name,{value:undefined,configurable:true});
  const state={mode:'resolve',execMode:'true',writes:[],pending:[],exec:[]};
  Object.defineProperty(window,'__clip',{value:state,configurable:true});
  const denied=()=>new DOMException('Write permission denied.','NotAllowedError');
  const clipboard={writeText(text){
    text=String(text);state.writes.push(text);
    if(state.mode==='resolve')return Promise.resolve();
    if(state.mode==='reject')return Promise.reject(denied());
    let entry;
    const promise=new Promise((resolve,reject)=>{entry={text,resolve:()=>resolve(),reject:()=>reject(denied())};});
    entry.promise=promise;state.pending.push(entry);return promise;
  }};
  // 'missing' models an insecure context where navigator.clipboard is undefined.
  Object.defineProperty(navigator,'clipboard',{configurable:true,get:()=>state.mode==='missing'?undefined:clipboard});
  const nativeExec=Document.prototype.execCommand;
  Document.prototype.execCommand=function(command,...rest){
    if(String(command).toLowerCase()!=='copy')return nativeExec.call(this,command,...rest);
    const buffer=[...document.querySelectorAll('textarea')].find(t=>t.readOnly);
    state.exec.push({value:buffer?buffer.value:null,selected:buffer?buffer.value.slice(buffer.selectionStart,buffer.selectionEnd):null});
    if(state.execMode==='throw')throw new DOMException('Copy blocked.','SecurityError');
    return state.execMode==='true';
  };
  try{if(!localStorage.getItem('dsi4'))localStorage.setItem('dsi4',JSON.stringify({px:storedPx}));}catch(_){}
}

// Geometry signature, independent of product helpers: element kind, ancestor
// transforms and shape attributes. Ids, paint and mask references are ignored.
function signature(markup){
  const doc=new DOMParser().parseFromString(markup,'image/svg+xml');
  if(doc.querySelector('parsererror'))return {error:true};
  const root=doc.documentElement,keep=['d','cx','cy','r','rx','ry','x','y','width','height','x1','y1','x2','y2','points','transform'];
  const geo=[...root.querySelectorAll('path,circle,rect,line,ellipse,polyline,polygon')].map(e=>{
    const chain=[];
    for(let p=e.parentElement;p&&p!==root;p=p.parentElement){const t=p.getAttribute('transform');chain.unshift(p.localName+(t?`[${t}]`:''));}
    return [...chain,e.localName+keep.filter(a=>e.hasAttribute(a)).map(a=>` ${a}=${e.getAttribute(a)}`).join('')].join('>');
  });
  return {error:false,width:root.getAttribute('width'),height:root.getAttribute('height'),viewBox:root.getAttribute('viewBox'),geo};
}

const markupOf=locator=>locator.evaluate(el=>new XMLSerializer().serializeToString(el));
const clip=page=>page.evaluate(()=>({writes:[...__clip.writes],exec:__clip.exec.map(x=>({...x})),pending:__clip.pending.length}));
const setClip=(page,patch)=>page.evaluate(p=>Object.assign(__clip,p),patch);
const copyIdle=page=>page.evaluate(()=>({state:document.getElementById('cSvg').dataset.copyState,status:document.getElementById('svg-copy-status').textContent}));
// Settle one deferred clipboard promise and let the product continuation run.
async function settle(page,index,how){
  await page.evaluate(async([index,how])=>{
    const entry=__clip.pending[index];
    entry[how]();
    await entry.promise.catch(()=>{});
    await new Promise(r=>setTimeout(r,0));
  },[index,how]);
}
async function expectFeedback(page,kind){
  const label=kind==='success'?'Copied':'Blocked',status=kind==='success'?'SVG copied':'Couldn’t copy SVG';
  await page.waitForFunction(([kind,label,status])=>{
    const b=document.getElementById('cSvg');
    return b.dataset.copyState===kind&&b.querySelector('.svg-copy-result span').textContent===label&&document.getElementById('svg-copy-status').textContent===status;
  },[kind,label,status]);
}
async function expectIdle(page,why){
  assert.deepEqual(await copyIdle(page),{state:undefined,status:''},why);
}
async function searchFor(page,term,locatorSuffix){
  await page.getByRole('textbox',{name:'Search all icons',exact:true}).fill(term);
  const tile=page.locator(`.pane.on[data-k="_q"] ${locatorSuffix}`).first();
  await tile.waitFor();
  // The results pane enters after a delayed transform; let it come to rest before pointer use.
  await page.waitForFunction(()=>[...document.querySelectorAll('#view .pane')].every(p=>!p.getAnimations().length));
  assert.equal(await page.locator('#h1').textContent(),'Results');
  return tile;
}
async function expectOpen(page,name){
  await page.waitForFunction(n=>lensState==='open'&&sel===n,name);
  assert.equal(await page.locator('#sheet').getAttribute('aria-hidden'),'false');
  assert.equal(await page.locator('#iname').textContent(),await page.evaluate(n=>by[by[n].lineOf||n].title,name));
}
async function expectClosedOn(page,tileName){
  await page.waitForFunction(()=>lensState==='closed');
  assert.equal(await page.locator('#sheet').getAttribute('aria-hidden'),'true');
  assert.equal(await page.evaluate(n=>document.activeElement?.matches?.(`.pane.on .t[data-n="${n}"]`)??false,tileName),true,`focus returns to ${tileName}`);
  await expectIdle(page,'copy feedback cleared after close');
}
const exportPx=async page=>{const on=page.locator('#sizes button.on');return await on.count()?Number(await on.getAttribute('data-v')):24;};
// The copied text must be the selected object at the shown size; optionally it
// must draw the same geometry as a reference drawing seen in the UI.
async function assertCopy(page,text,{px,reference,notReference}){
  const r=await page.evaluate(([text,px,signatureSrc])=>{
    const signature=new Function(`return (${signatureSrc})`)();
    const norm=s=>s.replace(/(id="[\w-]+?)-i\d+"/g,'$1"').replace(/(url\(#[\w-]+?)-i\d+\)/g,'$1)');
    return {out:signature(text),sel,title:document.getElementById('iname').textContent,selTitle:by[by[sel].lineOf||sel].title,bigN:document.getElementById('big').dataset.n,
      sameAsSelected:norm(text)===norm(svgOut(by[sel],px))};
  },[text,px,signature.toString()]);
  assert.equal(r.out.error,false,'copied SVG parses');
  assert.equal(r.out.width,String(px),'copied width matches export size');
  assert.equal(r.out.height,String(px),'copied height matches export size');
  assert.equal(r.out.viewBox,'0 0 48 48');
  assert.equal(r.sameAsSelected,true,`copied SVG is the selected object ${r.sel}`);
  assert.equal(r.title,r.selTitle,'visible name is the copied object');
  assert.equal(r.bigN,r.sel,'large drawing is the copied object');
  if(reference){const ref=await page.evaluate(([m,s])=>new Function(`return (${s})`)()(m),[reference,signature.toString()]);assert.deepEqual(r.out.geo,ref.geo,'copied geometry matches the drawing shown in the UI');}
  if(notReference){const ref=await page.evaluate(([m,s])=>new Function(`return (${s})`)()(m),[notReference,signature.toString()]);assert.notDeepEqual(r.out.geo,ref.geo,'copied geometry differs from the other style');}
  return r;
}
async function lastWrite(page){const c=await clip(page);return c.writes.at(-1);}

async function freshPage(browser){
  const context=await browser.newContext({viewport:{width:1280,height:900},reducedMotion:'reduce'});
  await context.addInitScript(installStubs,STORED_PX);
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(URL);
  await page.locator('.pane.on').waitFor();
  return {context,page,errors};
}

async function reducedFlows(page,report){
  // 1. UI search → keyboard open → size → Copy SVG success.
  let tile=await searchFor(page,'glove',`.t[data-n="${GLOVEBOX}"]`);
  const gloveRef=await markupOf(tile.locator('svg.ic'));
  await tile.press('Enter');
  await expectOpen(page,GLOVEBOX);
  assert.equal(await page.evaluate(()=>document.activeElement===document.getElementById('sheet')),true,'focus moves into the dialog');
  const sizeButtons=page.locator('#sizes button[data-v]');
  report.sizeControl=await sizeButtons.count()>0;
  report.storedPx=STORED_PX;
  if(report.sizeControl){
    for(const v of await sizeButtons.evaluateAll(bs=>bs.map(b=>Number(b.dataset.v)))){
      await page.locator(`#sizes button[data-v="${v}"]`).click();
      assert.equal(await exportPx(page),v);
      assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('dsi4')).px),v,'chosen size persists');
      await page.locator('#cSvg').click();
      await expectFeedback(page,'success');
      await assertCopy(page,await lastWrite(page),{px:v,reference:gloveRef});
    }
    report.sizesChecked=true;
  }else{
    await page.locator('#cSvg').click();
    await expectFeedback(page,'success');
    await assertCopy(page,await lastWrite(page),{px:24,reference:gloveRef});
    // No visible size control: the stored preference is not offered as export size.
    report.exportPxWithoutControl=24;
  }
  assert.equal((await clip(page)).exec.length,0,'successful writeText never falls back');
  assert.equal(await page.evaluate(()=>document.getElementById('sheet').contains(document.activeElement)),true);
  const px=await exportPx(page);

  // 2. writeText rejects → execCommand fallback succeeds; focus returns to Copy SVG.
  for(const [mode,execMode,kind] of [['reject','true','success'],['reject','false','failure'],['reject','throw','failure'],['missing','true','success']]){
    await setClip(page,{mode,execMode});
    const before=await clip(page);
    await page.locator('#cSvg').focus();
    await page.keyboard.press('Enter');
    await expectFeedback(page,kind);
    const after=await clip(page);
    assert.equal(after.exec.length,before.exec.length+1,`${mode}/${execMode}: one execCommand fallback`);
    const used=after.exec.at(-1);
    assert.equal(used.selected,used.value,'fallback buffer is fully selected');
    if(mode==='reject'){assert.equal(after.writes.length,before.writes.length+1);assert.equal(used.value,after.writes.at(-1),'fallback copies the same text');}
    else assert.equal(after.writes.length,before.writes.length,'missing clipboard API is not called');
    await assertCopy(page,used.value,{px,reference:gloveRef});
    assert.equal(await page.evaluate(()=>document.activeElement?.id),'cSvg',`${mode}/${execMode}: focus restored to Copy SVG`);
    assert.equal(await page.evaluate(()=>[...document.querySelectorAll('textarea')].filter(t=>t.readOnly).length),0,'fallback buffer removed');
  }
  report.fallbacks=true;

  // 3. Close with Escape → focus back on the search result; reopen by pointer, close on the backdrop.
  await setClip(page,{mode:'resolve',execMode:'true'});
  await page.keyboard.press('Escape');
  await expectClosedOn(page,GLOVEBOX);
  assert.equal(await page.locator('#q').inputValue(),'glove','search query survives the dialog');
  await tile.click();
  await expectOpen(page,GLOVEBOX);
  await expectIdle(page,'reopened dialog starts idle');
  await page.locator('#veil').click({position:{x:4,y:4}});
  await expectClosedOn(page,GLOVEBOX);
  report.focusReturn=true;

  // 4. A pending copy settles after close + open of another icon.
  await setClip(page,{mode:'defer'});
  await tile.click();
  await expectOpen(page,GLOVEBOX);
  await page.locator('#cSvg').click();
  await page.waitForFunction(()=>__clip.pending.length===1);
  await expectIdle(page,'pending copy shows no result yet');
  await page.keyboard.press('Escape');
  await expectClosedOn(page,GLOVEBOX);
  tile=await searchFor(page,'swap',`.t[data-n="${SWAP}"]`);
  const swapRef=await markupOf(tile.locator('svg.ic'));
  await tile.press('Enter');
  await expectOpen(page,SWAP);
  await page.locator('#cSvg').click();
  await page.waitForFunction(()=>__clip.pending.length===2);
  assert.equal(await page.evaluate(()=>__clip.pending[1].text===__clip.writes.at(-1)),true);
  await assertCopy(page,await page.evaluate(()=>__clip.pending[1].text),{px,reference:swapRef});
  await settle(page,0,'resolve');
  await expectIdle(page,'late success from the closed dialog is ignored');
  assert.equal(await page.evaluate(()=>copyRequest!==null),true,'the new request is still pending');
  await setClip(page,{execMode:'false'});
  await settle(page,1,'reject');
  await expectFeedback(page,'failure');
  const failExec=(await clip(page)).exec.at(-1);
  await assertCopy(page,failExec.value,{px,reference:swapRef});
  report.staleAcrossClose=true;

  // 5. A pending copy settles after switching to a part inside the dialog.
  await setClip(page,{mode:'defer',execMode:'true'});
  const execBefore=(await clip(page)).exec.length;
  await page.locator('#cSvg').click();
  await page.waitForFunction(()=>__clip.pending.length===3);
  const firstPart=page.locator('#part-links button').first();
  const partTitle=(await firstPart.getAttribute('aria-label'));
  await firstPart.click();
  await page.waitForFunction(t=>document.getElementById('iname').textContent===t,partTitle);
  await expectIdle(page,'switching object clears the previous feedback');
  await settle(page,2,'reject');
  assert.equal((await clip(page)).exec.length,execBefore,'late rejection does not start a fallback');
  await expectIdle(page,'late rejection from the previous object is ignored');
  await setClip(page,{mode:'resolve'});
  await page.locator('#cSvg').click();
  await expectFeedback(page,'success');
  await assertCopy(page,await lastWrite(page),{px});
  assert.equal(await page.evaluate(()=>by[sel].originPart!=null),true,'copied object is the entered part');
  await page.locator('#back').press('Enter');
  await page.waitForFunction(n=>sel===n,SWAP);
  await page.keyboard.press('Escape');
  await expectClosedOn(page,SWAP);
  report.staleAcrossPart=true;

  // 6. Outline / filled: copy follows the chosen style; a late copy from the other style is ignored.
  tile=await searchFor(page,'filled','.t[aria-label$=", outline and filled"]');
  const lineName=await tile.getAttribute('data-n'),lineRef=await markupOf(tile.locator('svg.ic'));
  await tile.click();
  await expectOpen(page,lineName);
  const solidName=await page.evaluate(n=>by[n].solid,lineName);
  assert.ok(solidName,'filled variant exists');
  const solidRef=await markupOf(page.locator('#vseg [data-v="solid"] svg'));
  await page.locator('#cSvg').click();
  await expectFeedback(page,'success');
  await assertCopy(page,await lastWrite(page),{px,reference:lineRef,notReference:solidRef});
  await setClip(page,{mode:'defer'});
  const pendingIndex=(await clip(page)).pending;
  await page.locator('#cSvg').click();
  await page.waitForFunction(i=>__clip.pending.length===i+1,pendingIndex);
  await page.locator('#vseg [data-v="solid"]').click();
  await page.waitForFunction(n=>sel===n,solidName);
  assert.equal(await page.locator('#vseg [data-v="solid"]').getAttribute('aria-checked'),'true');
  await settle(page,pendingIndex,'resolve');
  await expectIdle(page,'late outline copy does not report on the filled style');
  await setClip(page,{mode:'resolve'});
  await page.locator('#cSvg').click();
  await expectFeedback(page,'success');
  await assertCopy(page,await lastWrite(page),{px,reference:solidRef,notReference:lineRef});
  await page.locator('#vseg [data-v="line"]').click();
  await page.waitForFunction(n=>sel===n,lineName);
  await page.locator('#cSvg').click();
  await expectFeedback(page,'success');
  await assertCopy(page,await lastWrite(page),{px,reference:lineRef});
  await page.keyboard.press('Escape');
  await expectClosedOn(page,lineName);
  report.variant=lineName;
}

(async()=>{
  for(const engine of ENGINES){
    const browser=await pw[engine].launch();
    try{
      const {context,page,errors}=await freshPage(browser);
      const report={};
      await reducedFlows(page,report);
      assert.deepEqual(errors,[],'no export page errors');
      await context.close();
      console.log(engine,JSON.stringify(report));
    }finally{await browser.close();}
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
