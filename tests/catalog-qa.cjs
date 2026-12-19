#!/usr/bin/env node
// Offline catalog QA: checks the ICONS block in index.html for structural
// problems and compares card counts with the statistics stated in README.
// Zero dependencies; never evaluates page code (JSON.parse and regex only).
//
// Data format: a line `const ICONS=[`, then one JSON object per line (a
// trailing comma, CRLF and blank lines are accepted), then a line `];`
// immediately followed by a line starting `const CATS=`.
//
// Counting: entries are deduplicated by n. Entries with c "part" are counted
// as parts. Any other entry named <root>_fill or <root>_filled is a variant
// (no card of its own) only if <root> exists in the same category; otherwise
// it is a card.
//
// Errors (exit 1): missing/malformed array, invalid JSON line, missing n/c,
// duplicate n, dangling references ({{part/x}}, off, solid, lineOf), unknown
// category, conflicting variants. Warnings (exit 0, or 1 with --strict):
// README/doc drift and ambiguous data that the counting rule resolves.
//
// Usage: node tests/catalog-qa.cjs [--root DIR] [--html FILE] [--readme FILE]...
//          [--doc FILE]... [--strict] [--json] [--self-test]
//   --readme  documents whose statistics table and totals are checked
//             (default README.md)
//   --doc     extra documents checked for icon/part totals only
//             (default tests/README.md when present)
// Exit: 0 ok, 1 errors (or warnings with --strict), 2 usage or I/O failure.
'use strict';
const fs=require('fs'),path=require('path');

const VARIANT=/^(.*)_(fill|filled)$/;
const PART_REF=/\{\{(part\/[\w-]+)(?::([\w-]+))?\}\}/g;

function finding(list,level,code,file,line,message){list.push({level,code,file,line,message});}

// ---- index.html -------------------------------------------------------------
function parseCatalog(text,file){
  const findings=[],lines=text.split(/\r?\n/);
  const starts=[];lines.forEach((l,i)=>{if(/^\s*const ICONS\s*=\s*\[/.test(l))starts.push(i);});
  if(!starts.length){finding(findings,'error','icons-missing',file,null,'no line starting `const ICONS=[` found');return {findings,entries:[],cats:null};}
  if(starts.length>1)finding(findings,'error','icons-duplicate-block',file,starts[1]+1,`second \`const ICONS=[\` (first at line ${starts[0]+1})`);
  const start=starts[0];
  if(!/^\s*const ICONS\s*=\s*\[\s*$/.test(lines[start])){finding(findings,'error','icons-format',file,start+1,'`const ICONS=[` must end the line; entries go one per line below it');return {findings,entries:[],cats:null};}
  let end=-1;
  for(let i=start+1;i<lines.length;i++)if(/^\s*\];\s*$/.test(lines[i])){end=i;break;}
  if(end<0){finding(findings,'error','icons-unterminated',file,start+1,'no closing `];` line after `const ICONS=[`');return {findings,entries:[],cats:null};}
  if(!/^\s*const CATS\s*=/.test(lines[end+1]||''))finding(findings,'error','icons-terminator',file,end+2,`\`];\` at line ${end+1} must be followed by a line starting \`const CATS=\``);
  const entries=[];let attempted=0;
  for(let i=start+1;i<end;i++){
    const raw=lines[i].trim();if(!raw)continue;attempted++;
    const body=raw.endsWith(',')?raw.slice(0,-1):raw;
    let o;
    try{o=JSON.parse(body);}catch(e){finding(findings,'error','json',file,i+1,`not a JSON object: ${e.message}`);continue;}
    if(!o||typeof o!=='object'||Array.isArray(o)){finding(findings,'error','json',file,i+1,'line is valid JSON but not an object');continue;}
    if(typeof o.n!=='string'||!o.n.trim()){finding(findings,'error','field-n',file,i+1,'missing or empty "n"');continue;}
    if(typeof o.c!=='string'||!o.c.trim()){finding(findings,'error','field-c',file,i+1,`${o.n}: missing or empty "c"`);continue;}
    entries.push({o,line:i+1});
  }
  if(!attempted)finding(findings,'error','icons-empty',file,start+1,'ICONS contains no entries');
  // Categories from the CATS literal, read as text only.
  let cats=null;const catsLine=end+1;
  if(/^\s*const CATS\s*=/.test(lines[catsLine]||'')){
    let src='';for(let i=catsLine;i<lines.length&&i<catsLine+50;i++){src+=lines[i]+'\n';if(/\]\s*;?\s*$/.test(lines[i]))break;}
    const found=[...src.matchAll(/\bk\s*:\s*(['"])([\w-]+)\1\s*,\s*t\s*:\s*(['"])(.*?)\3/g)].map(m=>({k:m[2],t:m[4]}));
    if(found.length)cats={list:found,line:catsLine+1};
  }
  return {findings,entries,cats};
}

function analyze(entries,cats,file){
  const findings=[],byName=new Map();
  for(const e of entries){
    const prior=byName.get(e.o.n);
    if(prior){finding(findings,'error','duplicate-n',file,e.line,`"${e.o.n}" already defined at line ${prior.line}${JSON.stringify(prior.o)===JSON.stringify(e.o)?' (identical copy)':' (different content)'}`);continue;}
    byName.set(e.o.n,e);
  }
  const unique=[...byName.values()];
  if(cats){const keys=new Set(cats.list.map(c=>c.k));
    for(const e of unique)if(!keys.has(e.o.c))finding(findings,'error','unknown-category',file,e.line,`${e.o.n}: category "${e.o.c}" is not in CATS (line ${cats.line})`);}
  // References.
  for(const e of unique){
    const o=e.o;
    for(const [field,value] of Object.entries(o)){
      if(typeof value!=='string')continue;
      for(const m of value.matchAll(PART_REF)){
        const t=byName.get(m[1]);
        if(!t)finding(findings,'error','dangling-part',file,e.line,`${o.n}: ${field} references ${m[0]} but "${m[1]}" is not defined`);
        else if(t.o.c!=='part')finding(findings,'error','dangling-part',file,e.line,`${o.n}: ${field} references ${m[0]} but "${m[1]}" has category "${t.o.c}"`);
      }
    }
    if(typeof o.off==='string'&&!byName.has(o.off))finding(findings,'error','dangling-off',file,e.line,`${o.n}: off → "${o.off}" is not defined`);
    for(const field of ['solid','lineOf']){
      if(o[field]==null)continue;
      const t=typeof o[field]==='string'?byName.get(o[field]):null;
      if(!t)finding(findings,'error',`dangling-${field}`,file,e.line,`${o.n}: ${field} → ${JSON.stringify(o[field])} is not defined`);
      else if(t.o.c==='part'||o.c==='part')finding(findings,'error','variant-conflict',file,e.line,`${o.n}: ${field} → "${t.o.n}" involves a part`);
      else if(t.o.c!==o.c)finding(findings,'error','variant-conflict',file,e.line,`${o.n} (${o.c}): ${field} → "${t.o.n}" is in category "${t.o.c}"`);
    }
  }
  // Variants by the suffix rule.
  const variantOf=new Map(),rootVariants=new Map();
  for(const e of unique){
    if(e.o.c==='part')continue;
    const m=VARIANT.exec(e.o.n);if(!m)continue;
    const root=byName.get(m[1]);
    if(!root)continue; // no root: an ordinary card
    if(root.o.c!==e.o.c){finding(findings,'warning','variant-category',file,e.line,`${e.o.n} (${e.o.c}) matches root "${root.o.n}" in category "${root.o.c}" (line ${root.line}); counted as its own card`);continue;}
    variantOf.set(e.o.n,root);
    if(!rootVariants.has(root.o.n))rootVariants.set(root.o.n,[]);
    rootVariants.get(root.o.n).push(e);
  }
  for(const [rootName,list] of rootVariants)if(list.length>1)
    finding(findings,'error','variant-conflict',file,list[1].line,`"${rootName}" has ${list.length} filled variants: ${list.map(v=>`${v.o.n} (line ${v.line})`).join(', ')}`);
  // Explicit mappings must agree with the suffix rule.
  for(const e of unique){
    const o=e.o;
    if(typeof o.lineOf==='string'&&byName.has(o.lineOf)){
      const root=variantOf.get(o.n);
      if(root&&root.o.n!==o.lineOf)finding(findings,'error','variant-conflict',file,e.line,`${o.n}: lineOf → "${o.lineOf}" but the suffix rule pairs it with "${root.o.n}"`);
      else if(!root)finding(findings,'warning','variant-unpaired',file,e.line,`${o.n}: lineOf → "${o.lineOf}" but the name does not pair by the suffix rule; counted as a card`);
    }
    if(typeof o.solid==='string'&&byName.has(o.solid)){
      const vs=(rootVariants.get(o.n)||[]).map(v=>v.o.n);
      if(vs.length&&!vs.includes(o.solid))finding(findings,'error','variant-conflict',file,e.line,`${o.n}: solid → "${o.solid}" but the suffix rule pairs it with "${vs.join('", "')}"`);
      else if(!vs.length)finding(findings,'warning','variant-unpaired',file,e.line,`${o.n}: solid → "${o.solid}" but that name does not pair by the suffix rule; it is counted as a card`);
    }
  }
  const stats={entries:entries.length,unique:unique.length,parts:0,variants:variantOf.size,cards:0,categories:{}};
  for(const e of unique){
    if(e.o.c==='part'){stats.parts++;continue;}
    if(variantOf.has(e.o.n))continue;
    stats.cards++;stats.categories[e.o.c]=(stats.categories[e.o.c]||0)+1;
  }
  return {findings,stats};
}

// ---- README -----------------------------------------------------------------
const plain=s=>s.replace(/\*\*|__|`/g,'').replace(/<[^>]+>/g,'').trim();
const asNumber=s=>{const t=plain(s).replace(/(\d),(?=\d{3}\b)/g,'$1');return /^\d+$/.test(t)?Number(t):null;};
const cellsOf=l=>l.trim().replace(/^\|/,'').replace(/\|$/,'').split('|');
const TOTAL_HEAD=/total|all|sum|合计|总计|总数|全部|共计/i;
const UNIT=/^(px|pt|dp|x|mm|%)$/i;

function outsideFences(lines){
  let fence=false;return lines.map(l=>{if(/^\s*(```|~~~)/.test(l)){fence=!fence;return null;}return fence?null:l;});
}

// Finds statistics rows: all-numeric table rows whose columns map to categories.
function readmeTables(text,file,catOrder,catNames){
  const findings=[],rows=[],lines=outsideFences(text.split(/\r?\n/));
  for(let i=0;i<lines.length;i++){
    const l=lines[i];
    if(l==null||!/^\s*\|/.test(l)||!/^\s*\|?\s*:?-{3,}/.test(lines[i+1]||''))continue;
    const head=cellsOf(l).map(c=>plain(c).toLowerCase());
    // Map header cells to categories by key or title.
    const mapped=head.map(h=>{const hit=catNames.find(c=>h===c.k||h===c.t.toLowerCase()||h.split(/[\s/()（）]+/).includes(c.k)||h.split(/[\s/()（）]+/).includes(c.t.toLowerCase()));return hit?hit.k:null;});
    for(let j=i+2;j<lines.length&&lines[j]!=null&&/^\s*\|/.test(lines[j]);j++){
      const cells=cellsOf(lines[j]),nums=cells.map(asNumber);
      if(nums.length<2||nums.some(n=>n==null))continue;
      const last=nums.length-1,sum=nums.slice(0,last).reduce((a,b)=>a+b,0);
      let columns=null,how=null;
      if(head.length===nums.length&&TOTAL_HEAD.test(head[last])&&mapped.slice(0,last).every(Boolean)){columns=mapped.slice(0,last);how='header';}
      else if(nums.length===catOrder.length+1&&nums[last]===sum){columns=catOrder;how='category order';}
      if(!columns)continue;
      rows.push({line:j+1,columns,values:nums.slice(0,last),total:nums[last],sum,how});
    }
  }
  return {findings,rows};
}

// Totals stated in prose: "420 icons", "420+ icons", "420 个图标", "77 canonical parts", "77 个部件".
function proseTotals(text){
  const out=[],lines=outsideFences(text.split(/\r?\n/));
  const num='(\\d{1,3}(?:,\\d{3})+|\\d+)(\\+)?';
  const en=new RegExp(`(?<![\\w.])${num}\\s+((?:[A-Za-z-]+\\s+){0,2})(icons?|parts?)\\b`,'gi');
  const zh=new RegExp(`(?<![\\w.])${num}\\s*(?:个|款|枚|套|种)?\\s*([\\u4e00-\\u9fa5]{0,4}?)(图标|部件)`,'g');
  lines.forEach((l,i)=>{
    if(l==null||/^\s*\|/.test(l))return;
    for(const m of l.matchAll(en)){
      const words=m[3].trim().split(/\s+/).filter(Boolean);
      // Reuse counts and category counts describe subsets of the catalog.
      if(words.some(w=>UNIT.test(w)))continue;
      if(/(?:appears? in|used (?:in|by)|shared by|reused in|included in)\s*$/i.test(l.slice(0,m.index)))continue;
      const qualifier=words.join(' ').toLowerCase();
      if(qualifier&&!(/^part/i.test(m[4])?/^(?:canonical|reusable|shared)$/:/^(?:cockpit|automotive|automotive cockpit)$/).test(qualifier))continue;
      out.push({line:i+1,value:Number(m[1].replace(/,/g,'')),atLeast:!!m[2],kind:/^part/i.test(m[4])?'parts':'cards',text:m[0].trim()});
    }
    for(const m of l.matchAll(zh)){
      if(/(?:用于|见于|出现在|复用于|覆盖(?:全部)?)\s*$/.test(l.slice(0,m.index)))continue;
      if(m[3]&&!(m[4]==='部件'?/^(?:共享|可复用|通用)$/:/^(?:座舱|车机|汽车座舱)$/).test(m[3]))continue;
      if(/^(px|pt)/i.test(l.slice(m.index+m[1].length).trim()))continue;
      out.push({line:i+1,value:Number(m[1].replace(/,/g,'')),atLeast:!!m[2],kind:m[4]==='部件'?'parts':'cards',text:m[0].trim()});
    }
  });
  return out;
}

function checkDocs(stats,cats,docs){
  const findings=[];
  const catNames=(cats?cats.list:[]).filter(c=>c.k!=='part');
  const catOrder=catNames.length?catNames.map(c=>c.k):Object.keys(stats.categories);
  for(const doc of docs){
    if(doc.missing){finding(findings,'warning','doc-missing',doc.file,null,'file not found');continue;}
    if(doc.tables){
      const {rows}=readmeTables(doc.text,doc.file,catOrder,catNames.length?catNames:catOrder.map(k=>({k,t:k})));
      if(!rows.length)finding(findings,'warning','readme-table-missing',doc.file,null,'no statistics table row whose columns map to the categories');
      for(const r of rows){
        if(r.sum!==r.total)finding(findings,'warning','readme-sum',doc.file,r.line,`columns add up to ${r.sum} but the total cell says ${r.total}`);
        r.columns.forEach((k,idx)=>{const want=stats.categories[k]||0,got=r.values[idx];
          if(got!==want)finding(findings,'warning','readme-category-drift',doc.file,r.line,`${k}: README ${got}, catalog ${want} (${want-got>0?'+':''}${want-got}; columns mapped by ${r.how})`);});
        for(const k of Object.keys(stats.categories))if(!r.columns.includes(k))finding(findings,'warning','readme-category-missing',doc.file,r.line,`category "${k}" (${stats.categories[k]} cards) has no column`);
        if(r.total!==stats.cards)finding(findings,'warning','readme-total-drift',doc.file,r.line,`total: README ${r.total}, catalog ${stats.cards} cards (${stats.cards-r.total>0?'+':''}${stats.cards-r.total})`);
      }
    }
    for(const t of proseTotals(doc.text)){
      const want=t.kind==='parts'?stats.parts:stats.cards;
      const bad=t.atLeast?want<t.value:want!==t.value;
      if(bad)finding(findings,'warning',t.kind==='parts'?'doc-parts-drift':'doc-total-drift',doc.file,t.line,`"${t.text}" but the catalog has ${want} ${t.kind}`);
    }
  }
  return findings;
}

// ---- runner -----------------------------------------------------------------
function check({htmlText,htmlFile='index.html',docs=[]}){
  const parsed=parseCatalog(htmlText,htmlFile);
  const structural=parsed.findings.some(f=>f.level==='error'&&/^icons-/.test(f.code));
  const a=structural?{findings:[],stats:null}:analyze(parsed.entries,parsed.cats,htmlFile);
  const docFindings=a.stats?checkDocs(a.stats,parsed.cats,docs):[];
  return {findings:[...parsed.findings,...a.findings,...docFindings],stats:a.stats,categories:parsed.cats?parsed.cats.list.map(c=>c.k):null};
}
const exitCode=(r,strict)=>r.findings.some(f=>f.level==='error')||(strict&&r.findings.length)?1:0;
function format(r){
  const lines=r.findings.map(f=>`${f.file}${f.line?':'+f.line:''}: ${f.level}[${f.code}]: ${f.message}`);
  const e=r.findings.filter(f=>f.level==='error').length,w=r.findings.length-e;
  if(r.stats){const s=r.stats;lines.push(`catalog: ${s.entries} entries, ${s.unique} unique, ${s.parts} parts, ${s.variants} variants, ${s.cards} cards; `+Object.entries(s.categories).map(([k,v])=>`${k} ${v}`).join(', '));}
  lines.push(`${e} error(s), ${w} warning(s)`);
  return lines.join('\n');
}

function parseArgs(argv){
  const o={root:path.resolve(__dirname,'..'),html:null,readme:[],doc:null,strict:false,json:false,selfTest:false};
  for(let i=0;i<argv.length;i++){
    const a=argv[i],next=()=>{if(i+1>=argv.length)throw new Error(`${a} needs a value`);return argv[++i];};
    if(a==='--root')o.root=path.resolve(next());
    else if(a==='--html')o.html=next();
    else if(a==='--readme')o.readme.push(next());
    else if(a==='--doc')(o.doc??=[]).push(next());
    else if(a==='--strict')o.strict=true;
    else if(a==='--json')o.json=true;
    else if(a==='--self-test')o.selfTest=true;
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}
function main(argv){
  let o;try{o=parseArgs(argv);}catch(e){console.error(e.message);return 2;}
  if(o.selfTest)return selfTest();
  const rel=p=>path.relative(process.cwd(),p)||p;
  const htmlPath=path.resolve(o.root,o.html||'index.html');
  let htmlText;try{htmlText=fs.readFileSync(htmlPath,'utf8');}catch(e){console.error(`cannot read ${rel(htmlPath)}: ${e.code||e.message}`);return 2;}
  const load=(p,tables,optional)=>{const full=path.resolve(o.root,p);
    try{return {file:rel(full),text:fs.readFileSync(full,'utf8'),tables};}catch(_){return optional?null:{file:rel(full),missing:true,tables};}};
  const docs=[...(o.readme.length?o.readme:['README.md']).map(p=>load(p,true,false)),
    ...(o.doc??['tests/README.md']).map(p=>load(p,false,o.doc==null))].filter(Boolean);
  const r=check({htmlText,htmlFile:rel(htmlPath),docs});
  console.log(o.json?JSON.stringify(r,null,2):format(r));
  return exitCode(r,o.strict);
}

// ---- self-test --------------------------------------------------------------
function selfTest(){
  const assert=require('assert'),os=require('os'),cp=require('child_process');
  const CATS="const CATS=[{k:'general',t:'General'},{k:'drive',t:'Navigation'},{k:'part',t:'Parts'}];";
  const html=(rows,{cats=CATS,eol='\n'}={})=>['<script>','const ICONS=[',...rows.map(r=>typeof r==='string'?r:JSON.stringify(r)+','),'];',cats,'</script>'].join(eol);
  const P=n=>({n:`part/${n}`,c:'part',raw:'<path/>'});
  const I=(n,c='general',extra={})=>({n,c,title:n,raw:'<path/>',...extra});
  const base=[P('arrow'),I('general/a',undefined,{raw:'{{part/arrow}}'}),I('general/b'),I('general/b_fill'),I('nav/x','drive'),I('nav/y','drive')];
  const readme=(g,d,t,prose='')=>`# Demo\n\n${prose}\n\n| General | Navigation | Total |\n|---|---|---|\n| ${g} | ${d} | **${t}** |\n`;
  const codes=(r,level)=>r.findings.filter(f=>!level||f.level===level).map(f=>f.code).sort();
  const run=(rows,doc,opts)=>check({htmlText:html(rows,opts),docs:doc==null?[]:[{file:'README.md',text:doc,tables:true}]});
  const cases=[];
  const t=(name,fn)=>cases.push([name,fn]);

  t('consistent catalog and README pass',()=>{const r=run(base,readme(2,2,4,'Dashline has 4 icons and 1 part. 共 4 个图标。'));
    assert.deepEqual(codes(r),[]);assert.deepEqual(r.stats,{entries:6,unique:6,parts:1,variants:1,cards:4,categories:{general:2,drive:2}});});
  t('English and Chinese usage and subset counts are not catalog totals',()=>{
    const doc='The part appears in 8 icons. All 64 turn-by-turn icons share it. 部件用于 8 个图标，覆盖全部 64 个转向图标。';
    assert.deepEqual(codes(run(base,readme(2,2,4,doc))),[]);
    const counts='5 cockpit icons and 2 reusable parts. 包含 5 个座舱图标和 2 个可复用部件。';
    assert.deepEqual(codes(run(base,readme(2,2,4,counts))),['doc-parts-drift','doc-parts-drift','doc-total-drift','doc-total-drift']);
  });
  // false-positive boundaries
  t('fill-like names are not variants',()=>{const r=run([...base,I('general/refill'),I('general/fill_level'),I('general/b_fillet')],readme(5,2,7));assert.deepEqual(codes(r),[]);assert.equal(r.stats.variants,1);});
  t('_fill without a root is an ordinary card',()=>{const r=run([...base,I('general/z_fill')],readme(3,2,5));assert.deepEqual(codes(r),[]);assert.equal(r.stats.cards,5);});
  t('_filled suffix is a variant',()=>{const r=run([...base,I('general/c'),I('general/c_filled')],readme(3,2,5));assert.deepEqual(codes(r),[]);assert.equal(r.stats.variants,2);});
  t('part with _fill is a part, not a variant',()=>{const r=run([...base,P('arrow_fill')],readme(2,2,4));assert.deepEqual(codes(r),[]);assert.equal(r.stats.parts,2);});
  t('cross-category root: warning, counted as card',()=>{const r=run([...base,I('general/y'),I('general/y_fill','drive')],readme(3,3,6));assert.deepEqual(codes(r),['variant-category']);assert.equal(exitCode(r,false),0);});
  t('CRLF, blank lines, no trailing comma, key order',()=>{const rows=[...base.map(o=>JSON.stringify(o)+','),'',JSON.stringify({c:'general',n:'general/q'})];const r=check({htmlText:html(rows,{eol:'\r\n'}),docs:[]});assert.deepEqual(codes(r),[]);assert.equal(r.stats.cards,5);});
  t('"];" and "const CATS=" inside a JSON string do not end the block',()=>{const r=run([...base,I('general/s',undefined,{title:'x ]; const CATS= y'})],readme(3,2,5));assert.deepEqual(codes(r),[]);});
  t('non-statistics tables and unit mentions are ignored',()=>{
    const doc=readme(2,2,4,'Sizes:\n\n| a | b | c |\n|---|---|---|\n| 16 | 20 | 24 |\n\nExported as 24 px icons or 48px 图标; ```\n')+'\n```\n999 icons\n```\n';
    const r=run(base,doc);assert.deepEqual(codes(r),[]);});
  t('thousands separators and N+ lower bound',()=>{const r=run(base,readme('2','2','4','More than 3+ icons.'));assert.deepEqual(codes(r),[]);
    assert.equal(asNumber('**1,234**'),1234);});
  t('header-less order fallback maps by CATS order',()=>{const doc='| x | y | z |\n|---|---|---|\n| 2 | 2 | 4 |\n';assert.deepEqual(codes(run(base,doc)),[]);});
  // real failures
  t('duplicate n is an error with both lines',()=>{const r=run([...base,I('general/b')],readme(2,2,4));assert.deepEqual(codes(r,'error'),['duplicate-n']);assert.match(r.findings[0].message,/line \d+ \(identical copy\)/);assert.equal(exitCode(r,false),1);});
  t('dangling part, off, solid, lineOf',()=>{const r=run([...base,I('general/d',undefined,{raw:'{{part/nope:v}}',off:'general/gone',solid:'general/none'}),I('general/e',undefined,{lineOf:'general/missing'})],null);
    assert.deepEqual(codes(r,'error'),['dangling-lineOf','dangling-off','dangling-part','dangling-solid']);});
  t('part reference to a non-part entry',()=>{const rows=[...base,{n:'part/k',c:'general',raw:''},I('general/g',undefined,{raw:'{{part/k}}'})];assert.ok(codes(run(rows,null),'error').includes('dangling-part'));});
  t('two variants for one root',()=>{const r=run([...base,I('general/b_filled')],null);assert.deepEqual(codes(r,'error'),['variant-conflict']);});
  t('mapping disagrees with suffix rule',()=>{const r=run([P('arrow'),I('general/b',undefined,{solid:'general/c'}),I('general/b_fill',undefined,{lineOf:'general/c'}),I('general/c')],null);
    assert.deepEqual(codes(r,'error'),['variant-conflict','variant-conflict']);});
  t('mapping across categories',()=>{const r=run([...base,I('general/m',undefined,{solid:'nav/x'})],null);assert.ok(codes(r,'error').includes('variant-conflict'));});
  t('unknown category',()=>{assert.deepEqual(codes(run([...base,I('misc/a','misc')],null),'error'),['unknown-category']);});
  t('invalid JSON line and missing fields are located',()=>{const r=run([...base,"{n:'general/x',c:'general'},",JSON.stringify({c:'general'})+',',JSON.stringify({n:'general/w'})+','],null);
    assert.deepEqual(codes(r,'error'),['field-c','field-n','json']);assert.equal(r.findings.find(f=>f.code==='json').line,9);});
  t('missing, unterminated, malformed and empty arrays',()=>{
    assert.deepEqual(codes(check({htmlText:'const TAG={};',docs:[]})),['icons-missing']);
    assert.deepEqual(codes(check({htmlText:'const ICONS=[\n{"n":"a","c":"general"},\n',docs:[]})),['icons-unterminated']);
    assert.deepEqual(codes(check({htmlText:'const ICONS=[{"n":"a","c":"general"}];\nconst CATS=[];',docs:[]})),['icons-format']);
    assert.deepEqual(codes(check({htmlText:'const ICONS=[\n];\nconst TAG={};',docs:[]})),['icons-empty','icons-terminator']);
    assert.deepEqual(codes(check({htmlText:'const ICONS=[\n'+JSON.stringify(I('general/a'))+'\n];\n'+CATS+'\nconst ICONS=[\n];',docs:[]})),['icons-duplicate-block']);});
  t('README drift is a warning; strict fails',()=>{const r=run(base,readme(3,3,6,'Dashline ships 5 icons and 2 parts. 共 5 个图标。'));
    assert.deepEqual(codes(r,'error'),[]);assert.deepEqual(codes(r),['doc-parts-drift','doc-total-drift','doc-total-drift','readme-category-drift','readme-category-drift','readme-total-drift']);
    assert.equal(exitCode(r,false),0);assert.equal(exitCode(r,true),1);});
  t('README row whose columns do not add up',()=>{assert.deepEqual(codes(run(base,readme(2,2,5))),['readme-sum','readme-total-drift']);});
  t('README without a statistics table',()=>{assert.deepEqual(codes(run(base,'# Demo\nNo table.\n')),['readme-table-missing']);});
  t('category without a README column',()=>{const doc='| General | Total |\n|---|---|\n| 2 | 2 |\n';const r=run(base,doc);assert.ok(codes(r).includes('readme-category-missing'));});

  let failed=0;
  for(const [name,fn] of cases){try{fn();console.log(`ok   ${name}`);}catch(e){failed++;console.log(`FAIL ${name}\n     ${e.message.split('\n').join('\n     ')}`);}}
  // CLI end-to-end on temporary files.
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'catalog-qa-'));
  const cli=(files,args=[])=>{const d=fs.mkdtempSync(path.join(dir,'r'));for(const [f,c] of Object.entries(files)){fs.mkdirSync(path.dirname(path.join(d,f)),{recursive:true});fs.writeFileSync(path.join(d,f),c);}
    return cp.spawnSync(process.execPath,[__filename,'--root',d,...args],{encoding:'utf8'});};
  const cliCases=[
    ['CLI clean → 0',cli({'index.html':html(base),'README.md':readme(2,2,4)}),0],
    ['CLI doc drift → 0',cli({'index.html':html(base),'README.md':readme(9,9,18),'tests/README.md':'all 99 icons and 7 canonical parts'}),0],
    ['CLI doc drift --strict → 1',cli({'index.html':html(base),'README.md':readme(9,9,18)},['--strict']),1],
    ['CLI duplicate → 1',cli({'index.html':html([...base,I('general/a')]),'README.md':readme(2,2,4)}),1],
    ['CLI missing index.html → 2',cli({'README.md':readme(2,2,4)}),2],
    ['CLI unknown option → 2',cli({'index.html':html(base)},['--nope']),2],
  ];
  for(const [name,res,want] of cliCases){
    const ok=res.status===want;if(!ok)failed++;
    console.log(`${ok?'ok  ':'FAIL'} ${name}${ok?'':` (got ${res.status})\n     ${(res.stdout+res.stderr).trim().split('\n').join('\n     ')}`}`);
  }
  const drift=cliCases[1][1].stdout;
  if(!/README\.md:\d+: warning\[readme-category-drift\]/.test(drift)||!/tests[\\/]README\.md:1: warning\[doc-parts-drift\]/.test(drift)){failed++;console.log('FAIL CLI output is file:line located\n'+drift);}
  else console.log('ok   CLI output is file:line located');
  // A checker that finds nothing in an empty catalog would be broken.
  if(exitCode(check({htmlText:'const ICONS=[\n];\nconst CATS=[];',docs:[]}),false)!==1){failed++;console.log('FAIL empty catalog fails');}
  fs.rmSync(dir,{recursive:true,force:true});
  const total=cases.length+cliCases.length+2;
  console.log(`${total-failed}/${total} self-test checks passed`);
  return failed?1:0;
}

if(require.main===module)process.exitCode=main(process.argv.slice(2));
module.exports={check,parseCatalog,analyze,checkDocs,proseTotals,readmeTables};
