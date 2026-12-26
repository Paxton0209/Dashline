const pw=require('playwright'),assert=require('assert');
// Replay drawing: plays over a copy of the large drawing and leaves #big exactly as it was.
(async()=>{const report={};for(const engine of ['chromium','webkit','firefox']){
const b=await pw[engine].launch(),p=await b.newPage({viewport:{width:1280,height:900}});
await p.goto(process.env.DASHLINE_URL||'http://127.0.0.1:8864');
await p.locator('.pane.on').first().waitFor();
const open=n=>p.evaluate(n=>{clearMorph();finishLens();select(n);stopLens();lensState='open';},n);
const bigHtml=()=>p.evaluate(()=>document.getElementById('big').innerHTML);
const leftovers=()=>p.evaluate(()=>document.querySelectorAll('#stage .replay-layer,#stage .replay-cursor').length+(document.getElementById('stage').classList.contains('replaying')?1:0));
const playing=()=>p.evaluate(()=>replayDrawing.playing);
const button=p.locator('#replay');

// A single continuous path survives both directions and rapid reversal.
await open('drive/speed_camera');
const morph=await p.evaluate(async()=>{
  const button=document.querySelector('#replay'),glyph=button.querySelector('.glyph');
  const dial=button.querySelector('.dial'),path=()=>glyph.getAttribute('d');
  const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const waitFor=async predicate=>{
    const deadline=performance.now()+2000;
    while(!predicate()&&performance.now()<deadline)await frame();
    if(!predicate())throw Error('replay morph did not settle');
  };
  const alpha=()=>Number(dial.getAttribute('opacity'));
  const idle=path();
  replayDrawing.start();
  await waitFor(()=>alpha()>0.1);
  const during=path(),partial=alpha()>0&&alpha()<1;
  replayDrawing.stop();
  const seamless=path()===during;
  replayDrawing.start();
  await waitFor(()=>alpha()===1);
  const stop=path();
  replayDrawing.stop();
  await waitFor(()=>alpha()<0.9);
  const returning=path()!==stop&&path()!==idle;
  await waitFor(()=>alpha()===0);
  return {partial:partial&&during!==idle&&during!==stop,seamless,returning,
    restored:path()===idle&&stop!==idle,same:glyph===button.querySelector('.glyph')};
});
assert.deepStrictEqual(morph,{partial:true,seamless:true,returning:true,restored:true,same:true});

// Plays to the end and restores the drawing for three icons.
for(const n of ['vehicle/find_car','nav/ring_turnback','general/search']){
  await open(n);const before=await bigHtml();
  await button.click();await p.waitForTimeout(300);
  assert.equal(await playing(),true,`${n} starts`);
  assert.equal(await p.locator('#stage .replay-layer').count(),1);
  await p.waitForFunction(()=>!replayDrawing.playing,null,{timeout:20000});
  assert.equal(await bigHtml(),before,`${n} drawing unchanged`);
  assert.equal(await leftovers(),0,`${n} leaves nothing`);
}

// The button shows its state: playing with progress, back to play when done; clicking while playing stops.
await open('general/search');assert.equal(await button.getAttribute('data-state'),'idle');
await button.click();await p.waitForTimeout(300);
assert.equal(await button.getAttribute('data-state'),'playing');assert.equal(await button.getAttribute('aria-label'),'Stop replay');
assert.ok(+(await button.evaluate(b=>b.style.getPropertyValue('--p')))>0);
await p.waitForFunction(()=>document.getElementById('replay').dataset.state==='idle',null,{timeout:20000});
await open('general/edit');assert.equal(await button.getAttribute('data-state'),'idle');
await button.click();await p.waitForTimeout(200);await button.click();await p.waitForTimeout(100);
assert.equal(await playing(),false);assert.equal(await leftovers(),0);assert.equal(await button.getAttribute('data-state'),'idle');
await button.click();await p.waitForTimeout(100);assert.equal(await p.locator('#stage .replay-layer').count(),1);

// Closing the sheet mid-play stops at once.
await p.evaluate(()=>finishLens());await p.waitForTimeout(50);
assert.equal(await playing(),false);assert.equal(await leftovers(),0);

// Switching icons mid-play stops and shows the new drawing.
await open('vehicle/find_car');await button.click();await p.waitForTimeout(400);
await p.evaluate(()=>select('general/search'));await p.waitForTimeout(50);
assert.equal(await playing(),false);assert.equal(await leftovers(),0);
assert.equal(await p.locator('#big').getAttribute('data-n'),'general/search');

// Copying during play gives the same SVG as without it.
await open('vehicle/find_car');
const plain=await p.evaluate(()=>svgOut(by[sel],24));
await button.click();await p.waitForTimeout(500);
assert.equal(await p.evaluate(()=>svgOut(by[sel],24)),plain);
await p.evaluate(()=>replayDrawing.stop());

// Keyboard reaches the button; reduced motion hides it.
await button.focus();assert.equal(await p.evaluate(()=>document.activeElement.id),'replay');
await p.emulateMedia({reducedMotion:'reduce'});
assert.equal(await button.isVisible(),false);
await p.evaluate(()=>replayDrawing.start());assert.equal(await playing(),false);

report[engine]={morph,plays:true,restores:true,restart:true,closeStops:true,switchStops:true,copyUnchanged:true,reducedMotion:true};await b.close();}
console.log(report);})().catch(e=>{console.error(e);process.exit(1);});
