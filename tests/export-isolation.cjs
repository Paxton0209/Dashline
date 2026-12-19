// Batch-export isolation. Exports every icon, canonical part and inspector
// part instance through the page's real svgOut() in a fresh baseline context,
// then repeats the batch in other contexts with seeded orders: shuffled with
// interleaved sizes, shared parts before their users, and shared parts after
// them. Checks only invariants the source states:
//   output     each (object, size) exports the same document as the baseline,
//              after renaming generated ids (svgInstance suffixes, -iN)
//   source     ICONS entries are unchanged by exporting
//   by         by[name] stays the ICONS entry; only instance/* keys may be added
//   part-usage partUsage (part → users) is unchanged
//   part-variants  partVariants is unchanged
//   mapping    inspector instances keep originPart, title and body once created,
//              and each icon yields the same instance list as the baseline
//   storage    exporting writes no localStorage
//   dom        exporting leaves no new elements in the document
// Allowed and ignored: TAG / NORM / inspections caches, svgInstance and
// inspectionSerial counters, and therefore instance ids and id suffixes.
// The system clipboard is never touched. Synthetic faults injected through the
// test's own export wrapper prove each check fires; the page itself is unchanged.
//
// DASHLINE_URL              development server (default http://127.0.0.1:8864)
// DASHLINE_ENGINES          comma list (default chromium,webkit,firefox)
// EXPORT_ISOLATION_SEED     base seed (default 20261219)
// EXPORT_ISOLATION_ORDER    run only this order (shuffled | parts-first | parts-last)
// EXPORT_ISOLATION_FAULTS=0 skip the fault self-proof
const pw=require('playwright'),assert=require('assert');
const URL=process.env.DASHLINE_URL||'http://127.0.0.1:8864';
const ENGINES=(process.env.DASHLINE_ENGINES||'chromium,webkit,firefox').split(',').map(s=>s.trim()).filter(Boolean);
if(!ENGINES.length||ENGINES.some(name=>!['chromium','webkit','firefox'].includes(name)))
  throw new Error('DASHLINE_ENGINES must select chromium, webkit or firefox');
const SEED=Number(process.env.EXPORT_ISOLATION_SEED||20261219);
const ONLY=process.env.EXPORT_ISOLATION_ORDER||null;
if(ONLY&&!['shuffled','parts-first','parts-last'].includes(ONLY))
  throw new Error('Unknown EXPORT_ISOLATION_ORDER: '+ONLY);
if(!Number.isSafeInteger(SEED))throw new Error('Invalid EXPORT_ISOLATION_SEED');
const FAULTS=process.env.EXPORT_ISOLATION_FAULTS!=='0';
const SIZES=[16,20,24,32,48],CHECK_EVERY=100;

// Installed in the page as window.__iso. Reads product globals; never assigns them.
const PAGE=String.raw`(()=>{
const stable=v=>{
  if(v===null||typeof v!=='object')return typeof v==='function'?'"[fn]"':JSON.stringify(v===undefined?null:v);
  if(Array.isArray(v))return '['+v.map(stable).join(',')+']';
  if(v instanceof Map)return 'Map'+stable([...v].map(([k,x])=>[k,x instanceof Set?[...x]:x]));
  if(v instanceof Set)return 'Set'+stable([...v]);
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}';
};
// Rename ids in document order and rewrite url(#)/href to match.
function canon(text){
  if(typeof text!=='string')return 'NONSTRING:'+String(text);
  const doc=new DOMParser().parseFromString(text,'image/svg+xml');
  if(doc.querySelector('parsererror')||doc.documentElement.localName!=='svg')return 'UNPARSED:'+text;
  const all=[doc.documentElement,...doc.documentElement.querySelectorAll('*')],map=new Map();
  all.forEach(el=>{const id=el.getAttribute('id');if(id!=null&&!map.has(id))map.set(id,'id'+map.size);});
  for(const el of all)for(const a of [...el.attributes]){
    if(a.name==='id')a.value=map.get(a.value);
    else if(a.localName==='href'&&a.value.startsWith('#')&&map.has(a.value.slice(1)))a.value='#'+map.get(a.value.slice(1));
    else a.value=a.value.replace(/url\(\s*(['"]?)#(.*?)\1\s*\)/g,(m,q,id)=>map.has(id)?'url(#'+map.get(id)+')':m);
  }
  return new XMLSerializer().serializeToString(doc.documentElement);
}
const names=()=>ICONS.map(o=>o.n);
const sourceSnap=()=>ICONS.map(o=>stable(o));
function bySnap(){
  const own=new Set(names()),wrong=ICONS.filter(o=>by[o.n]!==o).map(o=>o.n);
  const extra=Object.keys(by).filter(k=>!own.has(k)&&!k.startsWith('instance/')).sort();
  return stable({wrong,extra});
}
const usageSnap=()=>stable(partUsage);
const variantsSnap=()=>typeof partVariants==='undefined'?'"absent"':stable(partVariants);
function storageSnap(){const o={};try{for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);o[k]=localStorage.getItem(k);}}catch(_){}return stable(o);}
const instanceSnap=id=>stable({originPart:by[id]?.originPart,title:by[id]?.title,s:by[id]?.s,raw:by[id]?.raw,cutout:!!by[id]?.cutout,contextClipped:!!by[id]?.contextClipped});
let marked=new WeakSet();
function mark(){marked=new WeakSet([document.documentElement,...document.querySelectorAll('*')]);}
function residue(){return [...document.querySelectorAll('*')].filter(e=>!marked.has(e)).map(e=>'<'+e.localName+(e.id?'#'+e.id:'')+(e.getAttribute('class')?'.'+e.getAttribute('class').trim().split(/\s+/).join('.'):'')+'> in <'+(e.parentElement?.localName||'?')+'>');}
async function idle(){
  await document.fonts?.ready;
  for(let i=0;i<120;i++){
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    if(!document.getAnimations().some(a=>a.playState==='running'))return;
  }
}
function inventory(){
  const objects=ICONS.map(o=>({n:o.n,part:o.c==='part'}));
  const instances=ICONS.filter(o=>o.c!=='part').map(o=>({n:o.n,count:inspection(o.n).entries.length}));
  return {objects,instances};
}
// Synthetic faults, applied only when a fault is requested by the test.
function faultyExport(fault,o,px,i,step){
  const f=fault;
  if(f.kind==='mutate-source'&&i===f.at)ICONS[ICONS.length-1].s+='<path d="M1 1h1"/>';
  if(f.kind==='part-usage'&&i===f.at){const first=[...partUsage.values()][0];first.push(first[0]);}
  if(f.kind==='dom-residue'&&i===f.at)document.body.append(Object.assign(document.createElementNS('http://www.w3.org/2000/svg','svg'),{style:'display:none'}));
  if(f.kind==='storage'&&i===f.at)localStorage.setItem('dsi4',JSON.stringify({px}));
  if(f.kind==='by-identity'&&i===f.at)by[ICONS[0].n]={...ICONS[0]};
  if(f.kind==='instance-mapping'&&i>=f.at&&!f.done&&step.k==='inst'){f.done=true;o.title+=' *';}
  if(f.kind==='leak-size'){const prev=f.prevPx;f.prevPx=px;if(i>=f.at&&!f.done&&prev!=null&&prev!==px){f.done=true;return svgOut(o,prev);}}
  if(f.kind==='leak-body'){const prev=f.prev;const out=svgOut(o,px);f.prev={o,out};if(i>=f.at&&!f.done&&prev&&prev.o!==o&&canon(prev.out)!==canon(out)){f.done=true;return prev.out;}return out;}
  return svgOut(o,px);
}
async function run(steps,{fault=null,checkEvery}){
  await idle();mark();
  const snaps=()=>({source:sourceSnap(),by:bySnap(),'part-usage':usageSnap(),'part-variants':variantsSnap(),storage:storageSnap()});
  const before=snaps(),seen=new Map(),lists=new Map(),outputs=[],changes={};
  let last=before,lastIndex=-1;
  const diffSource=(a,b)=>ICONS.map((o,i)=>a[i]!==b[i]?o.n:null).filter(Boolean);
  function checkpoint(i){
    const now=snaps();
    for(const k of Object.keys(now)){
      const changed=k==='source'?diffSource(last.source,now.source).length>0:last[k]!==now[k];
      if(changed&&!changes[k])changes[k]={from:lastIndex+1,to:i,detail:k==='source'?diffSource(before.source,now.source).slice(0,5):now[k].slice(0,240)};
    }
    for(const [id,snap] of seen)if(!changes.mapping&&instanceSnap(id)!==snap)changes.mapping={from:lastIndex+1,to:i,detail:id+' '+by[id]?.originPart+' "'+by[id]?.title+'"'};
    const extra=residue();
    if(extra.length&&!changes.dom)changes.dom={from:lastIndex+1,to:i,detail:extra.slice(0,5)};
    last=now;lastIndex=i;
  }
  steps.forEach((step,i)=>{
    let text;
    try{
      let o;
      if(step.k==='obj')o=by[step.n];
      else{
        const entries=inspection(step.n).entries;
        if(!lists.has(step.n))lists.set(step.n,entries.map(id=>stable({originPart:by[id].originPart,title:by[id].title,cutout:!!by[id].cutout,contextClipped:!!by[id].contextClipped})));
        const id=entries[step.idx];
        if(id&&!seen.has(id))seen.set(id,instanceSnap(id));
        o=by[id];
      }
      text=o?(fault?faultyExport(fault,o,step.px,i,step):svgOut(o,step.px)):'MISSING';
    }catch(e){text='THROWS:'+(e&&e.message||e);}
    outputs.push(canon(text));
    if((i+1)%checkEvery===0||i===steps.length-1)checkpoint(i);
  });
  return {outputs,changes,lists:Object.fromEntries(lists),before:{source:before.source}};
}
return {inventory,run,idle};
})()`;

function rng(seed){let a=seed>>>0;return ()=>{a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
function shuffle(list,rand){const a=[...list];for(let i=a.length-1;i>0;i--){const j=Math.floor(rand()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;}
const keyOf=s=>s.k==='obj'?`obj|${s.n}|${s.px}`:`inst|${s.n}|${s.idx}|${s.px}`;
const label=s=>s.k==='obj'?`${s.n}@${s.px}`:`${s.n}#${s.idx}@${s.px}`;

function baselineSteps(inv){
  const steps=[];
  for(const o of inv.objects)for(const px of SIZES)steps.push({k:'obj',n:o.n,px});
  for(const o of inv.instances)for(let idx=0;idx<o.count;idx++)for(const px of SIZES)steps.push({k:'inst',n:o.n,idx,px});
  return steps;
}
function orders(inv,seed){
  const all=baselineSteps(inv),parts=new Set(inv.objects.filter(o=>o.part).map(o=>o.n));
  const isPart=s=>s.k==='obj'&&parts.has(s.n),isInst=s=>s.k==='inst',isIcon=s=>s.k==='obj'&&!parts.has(s.n);
  const out={};
  {const rand=rng(seed+1),base=shuffle(all,rand);
    // Repeat a slice of steps later in the batch to expose stale per-call state.
    const repeats=shuffle(base,rand).slice(0,Math.ceil(base.length/10));
    out.shuffled=shuffle([...base,...repeats],rand);}
  {const rand=rng(seed+2);out['parts-first']=[...shuffle(all.filter(isPart),rand),...shuffle(all.filter(isInst),rand),...shuffle(all.filter(isIcon),rand)];}
  {// Round-robin sizes over icons in reverse, then instances, then the shared parts.
    const rand=rng(seed+3),icons=[...new Set(all.filter(isIcon).map(s=>s.n))].reverse(),rounds=shuffle(SIZES,rand);
    out['parts-last']=[...rounds.flatMap(px=>icons.map(n=>({k:'obj',n,px}))),...shuffle(all.filter(isInst),rand),...shuffle(all.filter(isPart),rand)];}
  return out;
}

async function context(browser){
  const ctx=await browser.newContext({reducedMotion:'reduce',colorScheme:'light',viewport:{width:1280,height:900}});
  const page=await ctx.newPage(),errors=[];
  page.setDefaultTimeout(30000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(URL);
  await page.waitForFunction(()=>typeof svgOut==='function'&&typeof inspection==='function'&&Array.isArray(ICONS)&&ICONS.length>0);
  await page.addScriptTag({content:`window.__iso=${PAGE};`});
  // WebKit can emit one resize notification on a bare page before any
  // exports. Report that separately. Repeats and all export errors still fail.
  await page.evaluate(async()=>{
    await __iso.idle();
    // Drain initial font/layout notifications before taking the first snapshot.
    for(let i=0;i<10;i++)await new Promise(resolve=>requestAnimationFrame(resolve));
  });
  if(browser.browserType().name()==='webkit'&&errors.length===1&&
     errors[0]==='ResizeObserver loop completed with undelivered notifications.'){
    console.warn('webkit before inventory:',errors.shift());
  }
  assert.deepEqual(errors,[],'page initialization errors: '+errors.slice(0,3).join(' | '));
  return {ctx,page,errors};
}
const runIn=(page,steps,fault)=>page.evaluate(([steps,fault,checkEvery])=>__iso.run(steps,{fault,checkEvery}),[steps,fault,CHECK_EVERY]);

// Compare one run with the baseline; return findings with reproducible locations.
function compare(name,steps,result,base,baseKey){
  const findings=[];
  result.outputs.forEach((out,i)=>{const want=base.get(keyOf(steps[i]));if(out!==want)findings.push({category:'output',step:i,detail:`${label(steps[i])} differs from baseline step ${baseKey.index.get(keyOf(steps[i]))} (either side may carry the pollution)`,got:out.slice(0,160),want:String(want).slice(0,160)});});
  for(const [category,c] of Object.entries(result.changes))findings.push({category,step:c.from,to:c.to,detail:JSON.stringify(c.detail)});
  for(const [n,list] of Object.entries(result.lists)){const want=baseKey.lists[n];if(JSON.stringify(list)!==JSON.stringify(want))findings.push({category:'mapping',step:steps.findIndex(s=>s.k==='inst'&&s.n===n),detail:`${n} instance list differs from baseline`});}
  if(JSON.stringify(result.before.source)!==JSON.stringify(baseKey.before.source))findings.push({category:'source',step:0,detail:'batch started from different source data than the baseline'});
  return findings.sort((a,b)=>a.step-b.step);
}
function repro(engine,order,steps,f){
  const end=f.to??f.step,from=Math.max(0,end-19);
  return [`  ${f.category} at step ${f.step}${f.to!=null?`..${f.to}`:''}: ${f.detail}`,
    f.got!=null?`    got  ${f.got}\n    want ${f.want}`:null,
    `    reproduce: DASHLINE_URL=${URL} DASHLINE_ENGINES=${engine} EXPORT_ISOLATION_SEED=${SEED} ${order==='baseline'?'':'EXPORT_ISOLATION_ORDER='+order+' '}node tests/export-isolation.cjs`,
    `    steps ${from}..${end} of ${steps.length}: ${steps.slice(from,end+1).map(label).join(' → ')}`].filter(Boolean).join('\n');
}

const FAULT_EXPECT={'mutate-source':'source','leak-size':'output','leak-body':'output','part-usage':'part-usage','instance-mapping':'mapping','dom-residue':'dom','storage':'storage','by-identity':'by'};

(async()=>{
  let failed=false;
  for(const engine of ENGINES){
    const browser=await pw[engine].launch();
    try{
      // Baseline in its own context, canonical order.
      const A=await context(browser);
      const inv=await A.page.evaluate(()=>__iso.inventory());
      assert.ok(inv.objects.length>0,'exportable objects found');
      const bSteps=baselineSteps(inv),baseRun=await runIn(A.page,bSteps,null);
      // The same broken export repeated in every order is still a failure.
      assert.equal(baseRun.outputs.length,bSteps.length,'incomplete baseline');
      const invalid=baseRun.outputs.findIndex(out=>/^(?:NONSTRING|UNPARSED|THROWS):|^MISSING$/.test(out));
      if(invalid>=0)throw Error(engine+' invalid baseline '+label(bSteps[invalid])+': '+baseRun.outputs[invalid].slice(0,160));
      const base=new Map(bSteps.map((s,i)=>[keyOf(s),baseRun.outputs[i]]));
      baseRun.index=new Map(bSteps.map((s,i)=>[keyOf(s),i]));
      const baseFindings=Object.entries(baseRun.changes).map(([category,c])=>({category,step:c.from,to:c.to,detail:JSON.stringify(c.detail)}));
      assert.deepEqual(A.errors,[],engine+' baseline page errors: '+A.errors.slice(0,3).join(' | '));
      await A.ctx.close();
      const instanceCount=inv.instances.reduce((a,o)=>a+o.count,0);
      console.log(engine,'baseline',JSON.stringify({objects:inv.objects.length,parts:inv.objects.filter(o=>o.part).length,instances:instanceCount,steps:bSteps.length}));
      if(baseFindings.length){failed=true;for(const f of baseFindings)console.error(`${engine} baseline\n${repro(engine,'baseline',bSteps,f)}`);}
      const all=orders(inv,SEED);
      for(const [name,steps] of Object.entries(all)){
        if(ONLY&&ONLY!==name)continue;
        const B=await context(browser);
        const r=await runIn(B.page,steps,null),findings=compare(name,steps,r,base,baseRun);
        if(B.errors.length)findings.push({category:'page-error',step:0,detail:B.errors.join(' | ')});
        await B.ctx.close();
        console.log(engine,name,JSON.stringify({steps:steps.length,findings:findings.length}));
        if(findings.length){failed=true;const byCat={};for(const f of findings)(byCat[f.category]??=[]).push(f);
          for(const list of Object.values(byCat))console.error(`${engine} ${name} (${list.length} finding${list.length>1?'s':''}, first shown)\n${repro(engine,name,steps,list[0])}`);}
      }
      if(FAULTS){
        const steps=all.shuffled,at=Math.floor(steps.length/3),proof={};
        for(const [kind,expected] of Object.entries(FAULT_EXPECT)){
          const F=await context(browser);
          const r=await runIn(F.page,steps,{kind,at}),findings=compare('fault',steps,r,base,baseRun);
          await F.ctx.close();
          const hit=findings.find(f=>f.category===expected);
          proof[kind]=hit?`${expected}@${hit.step}`:'MISSED';
          if(!hit){failed=true;console.error(`${engine} fault ${kind} was not detected as ${expected}; findings: ${JSON.stringify(findings.slice(0,3))}`);}
        }
        console.log(engine,'faults',JSON.stringify(proof));
      }
    }finally{await browser.close();}
  }
  if(failed)throw new Error('export isolation failed (see findings above)');
})().catch(e=>{console.error(e);process.exitCode=1;});
