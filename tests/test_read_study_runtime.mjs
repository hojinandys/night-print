import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import * as model from '../dist/read-study-model.mjs';
import * as story from '../dist/read-study-story.mjs';
import * as timing from '../dist/read-study-time.mjs';

const source=readFileSync(new URL('../dist/read-study.js',import.meta.url),'utf8');
const html=readFileSync(new URL('../dist/read-study.html',import.meta.url),'utf8');
const allData=new Map();
function localJson(url){
  const relative=new URL(url,'https://night.test/').pathname.slice(1);
  if(!allData.has(relative))allData.set(relative,JSON.parse(readFileSync(new URL('../dist/'+relative,import.meta.url),'utf8')));
  return structuredClone(allData.get(relative));
}

class Element {
  constructor(tag='div'){
    this.tagName=tag.toUpperCase();this.children=[];this.attrs={};this.dataset={};this.style={};this.handlers={};this.hidden=false;this.disabled=false;this.value='9000';this.className='';this._text='';this._html='';
    this.classList={
      contains:name=>this.className.split(/\s+/).includes(name),
      add:(...names)=>{this.className=[...new Set([...this.className.split(/\s+/).filter(Boolean),...names])].join(' ');},
      remove:(...names)=>{this.className=this.className.split(/\s+/).filter(name=>!names.includes(name)).join(' ');},
      toggle:(name,force)=>{const wanted=force??!this.classList.contains(name);wanted?this.classList.add(name):this.classList.remove(name);return wanted;},
    };
  }
  get textContent(){return this._text+this.children.map(child=>child.textContent??String(child)).join('');}
  set textContent(value){this._text=String(value);this._html='';this.children=[];}
  get innerHTML(){return this._html;}
  set innerHTML(value){this._html=String(value);this._text='';this.children=[];}
  append(...items){for(const item of items){if(item.parentNode)item.parentNode.children=item.parentNode.children.filter(child=>child!==item);item.parentNode=this;this.children.push(item);}}
  appendChild(item){this.append(item);return item;}
  replaceChildren(...items){this.children=[];this._text='';this._html='';this.append(...items);}
  setAttribute(key,value){this.attrs[key]=String(value);if(key==='class')this.className=String(value);if(key.startsWith('data-'))this.dataset[key.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=String(value);}
  getAttribute(key){return this.attrs[key]??null;}
  addEventListener(name,handler){(this.handlers[name]??=[]).push(handler);}
  dispatch(name,event={}){for(const handler of this.handlers[name]??[])handler({target:this,...event});}
  querySelectorAll(selector){const match=selector==='button'?node=>node.tagName==='BUTTON':selector==='[data-district]'?node=>node.attrs['data-district']!==undefined:selector.startsWith('.')?node=>node.classList.contains(selector.slice(1)):()=>false;return this.children.flatMap(child=>[...(match(child)?[child]:[]),...(child.querySelectorAll?.(selector)||[])]);}
  getBoundingClientRect(){return {width:1000,height:700,left:0,top:0};}
}

const visibleText=node=>node.hidden||node.attrs?.['aria-hidden']==='true'?'':(node._text||'')+(node.children||[]).map(visibleText).join('');

async function harness(){
  let now=0,nextId=0;
  const scheduled=new Map(),errors=[],nodes=new Map();
  const findId=(node,id)=>node.attrs.id===id?node:node.children.map(child=>findId(child,id)).find(Boolean);
  const $=id=>nodes.get(id)||[...nodes.values()].map(root=>findId(root,id)).find(Boolean)||null;
  for(const match of html.matchAll(/<([\w-]+)[^>]*\bid="([^"]+)"[^>]*>/g))nodes.set(match[2],new Element(match[1]));
  $('play-speed').value='9000';
  const regionButtons=['seoul','busan','jeju'].map(region=>{const n=new Element('button');n.dataset.region=region;return n;});
  const reading=new Element(),document=new Element();
  document.hidden=false;document.getElementById=$;
  document.createElement=tag=>new Element(tag);document.createElementNS=(_,tag)=>new Element(tag);
  document.querySelector=selector=>selector==='.reading'?reading:null;
  document.querySelectorAll=selector=>selector==='[data-region]'?regionButtons:[];
  const paint=new Proxy({createLinearGradient(){return {addColorStop(){}};},measureText(text){return {width:String(text).length*7};}},{get(object,key){return object[key]??(()=>{});},set(object,key,value){object[key]=value;return true;}});
  $('light-map').getContext=()=>paint;
  const later=(callback,delay=0,type='timer')=>{const id=++nextId;scheduled.set(id,{at:now+Math.max(0,delay),callback,type});return id;};
  const reduced={matches:false,handlers:{},addEventListener(name,handler){this.handlers[name]=handler;}};
  const context=vm.createContext({...model,...story,...timing,document,matchMedia:()=>reduced,
    performance:{now:()=>now},devicePixelRatio:1,
    setTimeout:(callback,delay)=>later(callback,delay),clearTimeout:id=>scheduled.delete(id),
    requestAnimationFrame:callback=>later(()=>callback(now),16,'frame'),cancelAnimationFrame:id=>scheduled.delete(id),
    ResizeObserver:class{constructor(callback){this.callback=callback;}observe(){this.callback();}},
    fetch:async url=>({ok:true,status:200,json:async()=>localJson(url)}),
    console:{error:(...args)=>errors.push(args)},
  });
  vm.runInContext(source.replace(/^import .*;\s*$/gm,''),context);
  const flush=async()=>{await new Promise(resolve=>setImmediate(resolve));};
  await flush();
  const run=expression=>vm.runInContext(expression,context);
  const advance=async milliseconds=>{
    const target=now+milliseconds;
    let calls=0;
    while(true){
      const item=[...scheduled.entries()].filter(([,job])=>job.at<=target).sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];
      if(!item)break;
      assert.ok(++calls<20000,'A scheduled callback must not create a zero-delay loop');
      scheduled.delete(item[0]);now=Math.max(now,item[1].at);item[1].callback();await flush();
    }
    now=target;await flush();
  };
  assert.equal(errors.length,0,'The actual page initializes without a runtime error');
  assert.equal(run('current?.year'),run('data.years.at(-1)'));
  return {$,run,advance,flush,errors,scheduled,regionButtons,reduced,stall(milliseconds){now+=milliseconds;},get now(){return now;}};
}

test('read study initializes real observations and keeps measured descriptions on settled frames',async()=>{
  const h=await harness();
  const latest=h.run('data.years.at(-1)'),previous=h.run('data.years.at(-2)');
  h.run(`showYear(${previous})`);
  assert.equal(h.run('motion.snapshot().transitioning'),true);
  assert.equal(h.$('place-reading').dataset.year,String(latest));
  await h.advance(600);
  assert.equal(h.$('place-reading').dataset.year,String(latest));
  assert.equal(h.$('light-map').dataset.year,String(latest));
  await h.advance(2000);
  assert.equal(h.run('motion.snapshot().transitioning'),false);
  assert.equal(h.$('place-reading').dataset.year,String(previous));
  assert.equal(h.$('light-map').dataset.year,String(previous));
  assert.equal(h.errors.length,0);
});

test('changing playback speed keeps the in-flight shape and gives the arrived map time to settle',async()=>{
  const h=await harness();
  h.run('showYear(2015,false);playing=true;showYear(2016)');
  await h.advance(1000);
  const before=h.run('motion.snapshot()');
  assert.ok(before.progress>0&&before.progress<1);
  h.$('play-speed').value='14000';h.$('play-speed').dispatch('change');
  const changed=h.run('motion.snapshot()');
  assert.equal(changed.settled.year,2015);
  assert.equal(changed.to.year,2016);
  assert.ok(changed.progress>=before.progress&&changed.progress-before.progress<.01,
    'Speed selection changes velocity, not the observation or the visible shape');
  assert.equal(h.$('place-reading').dataset.year,'2015');
  await h.advance(changed.remainingMs+1000);
  assert.equal(h.run('current.year'),2016);
  assert.equal(h.run('motion.snapshot().to.year'),2016,'The map rests on its actual arrival before moving on');
  await h.advance(timing.playbackTiming(14000).dwellMs-900);
  assert.equal(h.run('motion.snapshot().to.year'),2017);
  assert.equal(h.run('current.year'),2016,'The next transition cannot reveal its numbers early');
});

async function pendingStory(){
  const h=await harness();
  h.run("enterCase('seoul-residential');stop();showYear(2019)");
  const duration=h.run('motion.snapshot().remainingMs');
  await h.advance(duration+16);
  assert.equal(h.run('current.year'),2019);
  assert.equal(h.run('motion.snapshot().transitioning'),false);
  const fact=h.run('activeCase.fact');
  assert.ok(fact.length>10);
  return {h,fact};
}

test('place records wait for a settled final map, then appear once after the map-first pause',async()=>{
  const {h,fact}=await pendingStory();
  assert.ok(!visibleText(h.$('place-context')).includes(fact),'Arrival first exposes the observed map, not its event story');
  assert.equal(h.$('place-reading').dataset.year,'2019','Actual endpoint values still commit immediately');
  assert.equal(h.$('place-context').children[0].dataset.phase,'arrived');
  await h.advance(800);
  assert.ok(!visibleText(h.$('place-context')).includes(fact));
  await h.advance(120);
  assert.ok(visibleText(h.$('place-context')).includes(fact));
  assert.equal(h.$('place-context').children[0].dataset.phase,'record');
  const stable=h.$('place-context').children[0];
  await h.advance(1200);
  assert.equal(h.$('place-context').children[0],stable,'An idle settled frame does not repeatedly rebuild the revealed story');
});

test('leaving a place during its reveal pause cancels its old story and restores prior observation',async()=>{
  const {h,fact}=await pendingStory();
  h.run('leaveCase()');
  assert.equal(h.run('activeCase'),null);
  assert.equal(h.run('current.year'),h.run('data.years.at(-1)'));
  assert.equal(h.run('current.baseline'),2015);
  await h.advance(2000);
  assert.ok(!visibleText(h.$('place-context')).includes(fact));
  assert.equal(h.$('place-reading').dataset.year,String(h.run('data.years.at(-1)')));
});

test('rewinding the place while a final record is pending cannot reveal the future event on an earlier year',async()=>{
  const {h,fact}=await pendingStory();
  h.run('showYear(2018)');
  await h.advance(950);
  assert.ok(!visibleText(h.$('place-context')).includes(fact),'A stale reveal must not run during a new transition');
  await h.advance(1000);
  assert.equal(h.run('current.year'),2018);
  assert.ok(!visibleText(h.$('place-context')).includes(fact),'Earlier observed years cannot acquire the final event text');
});

test('a city change cancels a pending story from the previous city',async()=>{
  const {h,fact}=await pendingStory();
  h.run("load('busan')");await h.flush();
  assert.equal(h.run('region.id'),'busan');
  assert.equal(h.run('activeCase'),null);
  await h.advance(2000);
  assert.equal(h.run('region.id'),'busan');
  assert.ok(!visibleText(h.$('place-context')).includes(fact));
  assert.equal(h.errors.length,0);
});

test('region names identify their own outline and the name picker restores the same geographic context',async()=>{
  const h=await harness();
  const district=h.run('geo.districts.find(d=>d.name==="강동구")');
  assert.ok(district);
  const label=h.$('map-labels').children.find(node=>node.textContent==='강동구');
  assert.ok(label,'The actual map includes the district name');
  label.dispatch('focus');
  const highlighted=h.$('geo-layer').querySelectorAll('[data-district]').filter(node=>node.classList.contains('highlighted'));
  assert.equal(highlighted.length,2,'The name highlights its own boundary and boundary halo');
  assert.ok(highlighted.every(node=>node.dataset.district===String(district.id)));
  label.dispatch('blur');
  assert.ok(h.$('geo-layer').querySelectorAll('[data-district]').every(node=>!node.classList.contains('highlighted')));
  h.$('district-select').value=String(district.id);h.$('district-select').dispatch('change');
  assert.equal(h.run('selected'),String(district.id));
  assert.match(h.$('map-title').textContent,/강동구/);
  assert.equal(h.$('overview').hidden,false);
  assert.match(h.$('overview-label').textContent,/서울.*강동구/);
  h.$('district-select').value='';h.$('district-select').dispatch('change');
  assert.equal(h.run('selected'),null);
  assert.match(h.$('map-title').textContent,/서울 전체/);
});

test('a delayed animation frame still earns a full arrival pause before the next year',async()=>{
  const h=await harness();
  h.run('showYear(2015,false);playing=true;showYear(2016);queueNext()');
  h.stall(60000);
  await h.advance(0);
  assert.equal(h.run('current.year'),2016);
  assert.equal(h.run('motion.snapshot().to.year'),2016,
    'A late animation callback followed by an overdue timer must not erase the arrived observation');
  await h.advance(timing.playbackTiming(9000).dwellMs-1);
  assert.equal(h.run('motion.snapshot().to.year'),2016);
  await h.advance(1);
  assert.equal(h.run('motion.snapshot().to.year'),2017);
});
