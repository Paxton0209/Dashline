// SVG export data integrity. Walks every exportable icon (outline and filled)
// and every canonical part through the page's real svgOut(), and checks each
// output as a standalone document: parse, duplicate ids, dangling url(#id) /
// href, external dependencies, non-finite numbers, size and viewBox, and
// semantic repeatability for identical input. Rendering is covered elsewhere.
//
// Ids only need to be unique inside one document; generated suffixes (-i12)
// are canonicalised before comparing repeated outputs.
//
// The checker first proves itself on hand-made bad fixtures and on an empty
// traversal; that part needs no server.
//
// DASHLINE_URL      development server (default http://127.0.0.1:8864)
// DASHLINE_ENGINES  comma list (default chromium,webkit,firefox)
const pw=require('playwright'),assert=require('assert');
const URL=process.env.DASHLINE_URL||'http://127.0.0.1:8864';
const ENGINES=(process.env.DASHLINE_ENGINES||'chromium,webkit,firefox').split(',').map(s=>s.trim()).filter(Boolean);
if(!ENGINES.length||ENGINES.some(name=>!['chromium','webkit','firefox'].includes(name)))
  throw new Error('DASHLINE_ENGINES must select chromium, webkit or firefox');
const SIZES=[16,20,24,32,48];

// Installed in the page as window.__svgqa. Pure: depends only on DOMParser.
const CHECKER=String.raw`(()=>{
const SVG_NS='http://www.w3.org/2000/svg',XLINK='http://www.w3.org/1999/xlink';
const NUMERIC=new Set(['d','points','transform','x','y','x1','y1','x2','y2','cx','cy','r','rx','ry','width','height','viewBox','stroke-width','stroke-miterlimit','stroke-dashoffset','stroke-dasharray','opacity','fill-opacity','stroke-opacity','offset','pathLength','fx','fy','gradientTransform','patternTransform']);
const urlRefs=v=>[...v.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)].map(m=>m[2]);
function parse(text){
  const doc=new DOMParser().parseFromString(text,'image/svg+xml');
  const err=doc.querySelector('parsererror');
  return {doc,error:err?(err.textContent||'parsererror').trim().split('\n')[0].slice(0,160):null};
}
function describe(el){const id=el.getAttribute('id');return '<'+el.localName+(id?'#'+id:'')+'>';}
// Returns [{code, detail}] for one standalone export.
function check(text,{px}={}){
  const errors=[],add=(code,detail)=>errors.push({code,detail});
  if(typeof text!=='string'||!text.trim()){add('empty-output','svgOut returned '+JSON.stringify(text));return errors;}
  if(/<\?xml-stylesheet/i.test(text))add('external','xml-stylesheet processing instruction');
  const {doc,error}=parse(text);
  if(error){add('parse',error);return errors;}
  const root=doc.documentElement;
  if(root.namespaceURI!==SVG_NS||root.localName!=='svg'){add('root','root is '+root.namespaceURI+' '+root.localName);return errors;}
  // size and viewBox
  if(px!=null){
    for(const a of ['width','height'])if(root.getAttribute(a)!==String(px))add('size',a+'="'+root.getAttribute(a)+'" expected "'+px+'"');
  }
  const vb=(root.getAttribute('viewBox')||'').trim().split(/[\s,]+/).map(Number);
  if(vb.length!==4||vb.some(n=>!Number.isFinite(n))||vb[2]<=0||vb[3]<=0)add('viewbox','viewBox="'+root.getAttribute('viewBox')+'"');
  else if(vb.join(' ')!=='0 0 48 48')add('viewbox','viewBox="'+root.getAttribute('viewBox')+'" expected "0 0 48 48"');
  const all=[root,...root.querySelectorAll('*')];
  // ids within this one document
  const ids=new Map();
  for(const el of all){const id=el.getAttribute('id');if(id==null)continue;
    if(!id.trim())add('id','empty id on '+describe(el));
    ids.set(id,(ids.get(id)||0)+1);}
  for(const [id,count] of ids)if(count>1)add('duplicate-id','id "'+id+'" appears '+count+' times');
  for(const el of all){
    if(['script','foreignObject','iframe','image','feImage'].includes(el.localName))add(el.localName==='script'||el.localName==='foreignObject'?'unsafe':'external','element '+describe(el));
    if(el.localName==='style'){const css=el.textContent;
      if(/@import/i.test(css))add('external','@import in <style>');
      for(const u of urlRefs(css))if(!u.startsWith('#'))add('external','url('+u+') in <style>');else if(!ids.has(u.slice(1)))add('dangling-ref','url('+u+') in <style>');
      if(/var\(\s*--/.test(css))add('css-var','custom property in <style>');}
    for(const attr of el.attributes){
      const name=attr.name,v=attr.value,where=describe(el)+' '+name;
      if(/^on/i.test(name))add('unsafe','event handler '+where);
      if(/var\(\s*--/.test(v))add('css-var',where+'="'+v+'"');
      for(const u of urlRefs(v)){
        if(!u.startsWith('#'))add('external',where+' url('+u+')');
        else if(!ids.has(u.slice(1)))add('dangling-ref',where+' url('+u+')');
      }
      if(name==='href'||(attr.namespaceURI===XLINK&&attr.localName==='href')){
        if(!v.startsWith('#'))add('external',where+'="'+v+'"');
        else if(!ids.has(v.slice(1)))add('dangling-ref',where+'="'+v+'"');
      }
      if(/\b(NaN|undefined|null)\b|Infinity/.test(v)&&(NUMERIC.has(name)||/^(NaN|undefined|null|-?Infinity)$/.test(v.trim())))add('non-finite',where+'="'+v.slice(0,80)+'"');
      else if(NUMERIC.has(name)){
        const bad=(v.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi)||[]).find(t=>!Number.isFinite(Number(t)));
        if(bad)add('non-finite',where+' token '+bad);
      }
    }
  }
  return errors;
}
// Generated ids are renamed in document order; everything else must match.
function canonical(text){
  const {doc,error}=parse(text);if(error)return 'PARSE:'+error;
  const all=[doc.documentElement,...doc.documentElement.querySelectorAll('*')],map=new Map();
  all.forEach(el=>{const id=el.getAttribute('id');if(id!=null&&!map.has(id))map.set(id,'id'+map.size);});
  const swap=v=>v.replace(/url\(\s*(['"]?)#(.*?)\1\s*\)/g,(m,q,id)=>map.has(id)?'url(#'+map.get(id)+')':m);
  for(const el of all)for(const attr of [...el.attributes]){
    if(attr.name==='id')attr.value=map.get(attr.value);
    else if((attr.name==='href'||attr.localName==='href')&&attr.value.startsWith('#')&&map.has(attr.value.slice(1)))attr.value='#'+map.get(attr.value.slice(1));
    else attr.value=swap(attr.value);
  }
  return new XMLSerializer().serializeToString(doc.documentElement);
}
function repeatable(a,b){return canonical(a)===canonical(b);}
// Aggregate per-object results; an empty traversal is itself a failure.
function summarize(results){
  if(!Array.isArray(results)||!results.length)throw new Error('empty traversal: no exportable objects were checked');
  const byCode={},failing=new Set();
  for(const r of results)for(const e of r.errors){byCode[e.code]=(byCode[e.code]||0)+1;failing.add(r.n);}
  return {checked:results.length,objects:new Set(results.map(r=>r.n)).size,errors:Object.values(byCode).reduce((a,b)=>a+b,0),byCode,failing:[...failing].sort()};
}
return {check,canonical,repeatable,summarize};
})()`;

// Every fixture must yield exactly its expected codes (a clean one yields none).
const W=(body,attrs='width="24" height="24" viewBox="0 0 48 48"')=>`<svg ${attrs} fill="none" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
const FIXTURES=[
  {name:'clean with mask',svg:W('<defs><mask id="m-i3"><rect width="48" height="48" fill="white"/></mask></defs><circle cx="24" cy="24" r="12" stroke="currentColor" mask="url(#m-i3)"/>'),codes:[]},
  {name:'unparseable',svg:W('<path d="M0 0">'),codes:['parse']},
  {name:'missing namespace',svg:'<svg width="24" height="24" viewBox="0 0 48 48"><path d="M0 0h1"/></svg>',codes:['root']},
  {name:'empty output',svg:'',codes:['empty-output']},
  {name:'duplicate id',svg:W('<defs><mask id="a"/><mask id="a"/></defs><path d="M0 0h1" mask="url(#a)"/>'),codes:['duplicate-id']},
  {name:'dangling url',svg:W('<path d="M0 0h1" clip-path="url(#gone)"/>'),codes:['dangling-ref']},
  {name:'dangling href',svg:W('<use href="#gone"/>'),codes:['dangling-ref']},
  {name:'dangling xlink',svg:`<svg width="24" height="24" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#gone"/></svg>`,codes:['dangling-ref']},
  {name:'dangling url in style attr',svg:W('<path d="M0 0h1" style="fill:url(#g)"/>'),codes:['dangling-ref']},
  {name:'external href',svg:W('<use href="sprite.svg#x"/>'),codes:['external']},
  {name:'external url',svg:W('<path d="M0 0h1" fill="url(https://example.com/p.svg#g)"/>'),codes:['external']},
  {name:'image element',svg:W('<image href="data:image/png;base64,AAAA" width="1" height="1"/>'),codes:['external','external']},
  {name:'style import',svg:W('<style>@import url(x.css);</style>'),codes:['external','external']},
  {name:'unresolved css var',svg:W('<path d="M0 0h1" style="stroke:var(--danger)"/>'),codes:['css-var']},
  {name:'script',svg:W('<script>1</script>'),codes:['unsafe']},
  {name:'event handler',svg:W('<path d="M0 0h1" onclick="x()"/>'),codes:['unsafe']},
  {name:'NaN in path',svg:W('<path d="M0 0L NaN 4"/>'),codes:['non-finite']},
  {name:'Infinity in transform',svg:W('<g transform="translate(Infinity 0)"><path d="M0 0h1"/></g>'),codes:['non-finite']},
  {name:'overflowing number',svg:W('<path d="M0 0h1e999"/>'),codes:['non-finite']},
  {name:'undefined attribute',svg:W('<circle cx="undefined" cy="1" r="1"/>'),codes:['non-finite']},
  {name:'wrong size',px:32,svg:W('<path d="M0 0h1"/>'),codes:['size','size']},
  {name:'wrong viewBox',svg:W('<path d="M0 0h1"/>','width="24" height="24" viewBox="0 0 24 24"'),codes:['viewbox']},
  {name:'broken viewBox',svg:W('<path d="M0 0h1"/>','width="24" height="24" viewBox="0 0 NaN 48"'),codes:['viewbox','non-finite']},
];

async function selfTest(browser){
  const page=await browser.newPage();
  await page.setContent('<!doctype html><title>svgqa</title>');
  await page.addScriptTag({content:`window.__svgqa=${CHECKER};`});
  const out=await page.evaluate(fixtures=>{
    const qa=window.__svgqa,rows=fixtures.map(f=>({name:f.name,codes:qa.check(f.svg,{px:f.px??24}).map(e=>e.code).sort(),want:[...f.codes].sort()}));
    const idOnly=[`<svg width="24" height="24" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-i1"/></defs><path d="M0 0h1" mask="url(#m-i1)"/></svg>`,
                  `<svg width="24" height="24" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-i9"/></defs><path d="M0 0h1" mask="url(#m-i9)"/></svg>`];
    const drift=[idOnly[0],idOnly[0].replace('h1','h2')];
    const swapped=[idOnly[0],`<svg width="24" height="24" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-i1"/><mask id="n"/></defs><path d="M0 0h1" mask="url(#n)"/></svg>`];
    let empty;try{qa.summarize([]);empty='did not throw';}catch(e){empty=e.message;}
    let summary=qa.summarize([{n:'a',errors:[{code:'parse'}]},{n:'b',errors:[]}]);
    return {rows,idOnly:qa.repeatable(...idOnly),drift:qa.repeatable(...drift),swapped:qa.repeatable(...swapped),empty,summary};
  },FIXTURES);
  await page.close();
  const wrong=out.rows.filter(r=>JSON.stringify(r.codes)!==JSON.stringify(r.want));
  assert.deepEqual(wrong,[],'every fixture yields exactly its expected codes');
  assert.equal(out.idOnly,true,'different generated ids alone are not a repeatability failure');
  assert.equal(out.drift,false,'changed geometry is a repeatability failure');
  assert.equal(out.swapped,false,'a reference pointing at a different definition is a repeatability failure');
  assert.match(out.empty,/empty traversal/,'empty traversal fails');
  assert.deepEqual(out.summary.failing,['a']);
  return {fixtures:out.rows.length,repeatability:3,emptyTraversal:true};
}

async function walk(browser){
  const page=await browser.newPage(),pageErrors=[];
  page.on('pageerror',e=>pageErrors.push(e.message));
  await page.goto(URL);
  await page.waitForFunction(()=>typeof svgOut==='function'&&Array.isArray(ICONS));
  await page.addScriptTag({content:`window.__svgqa=${CHECKER};`});
  const result=await page.evaluate(sizes=>{
    const qa=window.__svgqa;
    // Exportable: every icon (outline and filled variants) and every canonical part.
    const objects=ICONS.filter(o=>o&&o.n);
    const results=[];
    for(const o of objects)for(const px of sizes){
      let a,b,errors;
      try{a=svgOut(o,px);b=svgOut(o,px);errors=qa.check(a,{px});
        if(!qa.repeatable(a,b))errors.push({code:'not-repeatable',detail:'two exports of the same input differ beyond generated ids'});
      }catch(e){errors=[{code:'throws',detail:String(e&&e.message||e)}];}
      results.push({n:o.n,kind:o.c==='part'?'part':(o.lineOf?'filled':'icon'),px,errors});
    }
    // Different sizes must differ only in the root width/height.
    const sizeDrift=[];
    for(const o of objects){
      try{const strip=t=>qa.canonical(t).replace(/^<svg([^>]*?) width="\d+" height="\d+"/,'<svg$1');
        const base=strip(svgOut(o,sizes[0]));
        for(const px of sizes.slice(1))if(strip(svgOut(o,px))!==base){sizeDrift.push(o.n);break;}}catch(_){}
    }
    for(const n of sizeDrift)results.find(r=>r.n===n).errors.push({code:'size-drift',detail:'body changes with export size'});
    const kinds={icon:new Set(),filled:new Set(),part:new Set()};results.forEach(r=>kinds[r.kind].add(r.n));
    let summary,emptyError=null;
    try{summary=qa.summarize(results);}catch(e){emptyError=e.message;}
    return {summary,emptyError,counts:{icons:kinds.icon.size,filled:kinds.filled.size,parts:kinds.part.size},
      failures:results.filter(r=>r.errors.length).map(r=>({n:r.n,px:r.px,errors:r.errors}))};
  },SIZES);
  await page.close();
  return {...result,pageErrors};
}

(async()=>{
  let failed=false;
  for(const engine of ENGINES){
    const browser=await pw[engine].launch();
    try{
      const self=await selfTest(browser);
      console.log(engine,'self-test',JSON.stringify(self));
      if(process.env.SVGQA_SELFTEST_ONLY==='1')continue;
      const r=await walk(browser);
      assert.equal(r.emptyError,null,r.emptyError||'');
      assert.ok(r.counts.icons>0,'at least one exportable icon');
      assert.ok(r.counts.parts>0,'at least one canonical part');
      for(const f of r.failures)for(const e of f.errors)console.error(`${engine} ${f.n} @${f.px}px ${e.code}: ${e.detail}`);
      console.log(engine,'summary',JSON.stringify({...r.counts,...r.summary,failing:r.summary.failing.length}));
      if(r.summary.failing.length)console.error(`${engine} failing objects: ${r.summary.failing.join(', ')}`);
      assert.deepEqual(r.pageErrors,[],'no page errors');
      if(r.summary.errors)failed=true;
    }finally{await browser.close();}
  }
  if(failed)throw new Error('SVG export integrity errors found (see lines above)');
})().catch(e=>{console.error(e);process.exitCode=1;});
