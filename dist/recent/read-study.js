import {validateCells,observation,glyphSize,signOfChange,GLYPH_ANCHORS,interpolateGlyph,districtCells,mapBounds,hitCell,largestPolygon} from './read-study-model.mjs?v=15bba76f865b';
import {summarizeArea,describeArea,verifiedContexts,cellHistory,caseScene,caseReading,guidedContrast} from './read-study-story.mjs?v=14f122a7ad29';

import {createObservationTransition,playbackTiming} from './read-study-time.mjs?v=2b4048ccadbd';

const $=id=>document.getElementById(id),stage=$('map-stage'),canvas=$('light-map'),ctx=canvas.getContext('2d');
const NS='http://www.w3.org/2000/svg',names={seoul:'서울',busan:'부산',jeju:'제주'};
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
let manifest,region,data,geo,current,motion=null,selected=null,pinned=null,hover=null,generation=0;
let width=0,height=0,view=null,raf=0,timer=null,playing=false,requested='seoul',caseBounds=null,islandFocus=false,activeCase=null,returnState=null,contrast=null;
let storyTimer=null,storyRevision=0,revealedScene=null,highlightedDistrict=null,arrivedAt=0;
const fmt=value=>Math.abs(value)<.005?'0.00':value.toLocaleString('ko-KR',{minimumFractionDigits:2,maximumFractionDigits:2});
const signed=value=>(value>0?'+':value<0?'−':'')+fmt(Math.abs(value));
const period=y=>manifest?.period?.labels?.[String(y)]||String(y);
const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const svgNode=(tag,attrs={})=>{const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));return n;};
const svgText=(svg,text,attrs)=>{const n=svgNode('text',attrs);n.textContent=text;svg.append(n);return n;};
async function json(url){const r=await fetch(url,{cache:'no-cache'});if(!r.ok)throw Error(`Observation ${r.status}`);return r.json();}
const pace=()=>Number($('play-speed').value);
const baseline=()=>activeCase?.baseline??data.years[0];
const years=()=>activeCase?.years??data.years;
function clearStoryReveal(){clearTimeout(storyTimer);storyTimer=null;storyRevision++;revealedScene=null;}
function queueStoryReveal(){
  if(!activeCase||current.year!==activeCase.year||motion.snapshot().transitioning||revealedScene===activeCase||storyTimer!==null)return;
  const scene=activeCase,revision=storyRevision,edition=generation;
  storyTimer=setTimeout(()=>{
    storyTimer=null;
    if(revision!==storyRevision||edition!==generation||activeCase!==scene||current.year!==scene.year||motion.snapshot().transitioning)return;
    revealedScene=scene;showDetail();
  },playbackTiming(pace()).storyDelayMs);
}
function syncFrame(state){
  if(!state)return;
  if(state.arrived)arrivedAt=performance.now();
  if(current!==state.settled){current=state.settled;clearStoryReveal();updateTitle();showDetail();updateYearButtons();}
  const moving=state.transitioning;
  $('map-phase').hidden=!moving;
  $('detail-status').hidden=!moving;
  $('place-reading').setAttribute('aria-busy',String(moving));
  if(moving){
    $('map-phase').textContent=period(state.from.year)+' → '+period(state.to.year)+' · 관측 사이 전환';
    $('detail-status').textContent=period(state.to.year)+' 관측으로 이동 중 · 아래 설명은 '+period(current.year)+'에 머뭅니다.';
    $('time-caption').textContent=period(state.from.year)+' → '+period(state.to.year)+' · 형태 전환 중';
  }else {$('time-caption').textContent=period(current.year)+' 관측 · 잠시 머물러 봅니다';queueStoryReveal();}
  canvas.dataset.year=String(current.year);canvas.dataset.targetYear=String(state.to.year);
  canvas.dataset.transitioning=String(moving);
  $('place-reading').dataset.year=String(current.year);$('place-reading').dataset.baseline=String(current.baseline);
}
function settle(){if(motion){syncFrame(motion.finish());schedule();}}
function stop(){clearTimeout(timer);timer=null;playing=false;settle();$('play-years').textContent='▶ 연도 재생';$('playing-status').textContent='';}
function updateYearButtons(){
  $('year-buttons').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.year)===current.year)));
}
function buildYearButtons(){
  $('year-buttons').replaceChildren();
  for(const year of years()){const b=document.createElement('button');b.textContent=period(year);b.dataset.year=String(year);b.addEventListener('click',()=>{stop();showYear(year);});$('year-buttons').append(b);}
  updateYearButtons();
}
function inCase(c){if(!activeCase)return true;const [x0,y0,x1,y1]=activeCase.bounds,h=step()/2;return c.x+h>x0+1e-8&&c.x-h<x1-1e-8&&c.y+h>y0+1e-8&&c.y-h<y1-1e-8;}
function point(x,y){return [(x-view.cx)*view.scale+width/2,height/2-(y-view.cy)*view.scale];}
function inverse(x,y){return [(x-width/2)/view.scale+view.cx,(height/2-y)/view.scale+view.cy];}
const step=()=>data.grid.cell_m*data.coordinates.utm_to_world_scale;
const projectPath=(points,project=point)=>points.map(([x,y],i)=>{const q=project(x,y);return `${i?'L':'M'}${q[0].toFixed(2)} ${q[1].toFixed(2)}`;}).join(' ');
const path=(polygons,project=point)=>polygons.map(p=>[p.outer,...(p.holes||[])].map(r=>projectPath(r,project)+' Z').join(' ')).join(' ');
const ease=t=>t*t*(3-2*t);

function fit(){
  if(!current)return;
  let b=mapBounds(districtCells(current.cells,selected),step());
  if(islandFocus){const p=largestPolygon(geo.polygons);if(p){const xs=p.outer.map(v=>v[0]),ys=p.outer.map(v=>v[1]);b={minX:Math.min(...xs)-step(),maxX:Math.max(...xs)+step(),minY:Math.min(...ys)-step(),maxY:Math.max(...ys)+step()};}}
  if(activeCase){const [x0,y0,x1,y1]=activeCase.bounds,padding=Math.max(x1-x0,y1-y0)*.6;b={minX:x0-padding,maxX:x1+padding,minY:y0-padding,maxY:y1+padding};}
  const pad=width<600?28:48;
  view={cx:(b.minX+b.maxX)/2,cy:(b.minY+b.maxY)/2,scale:Math.min((width-pad*2)/(b.maxX-b.minX),(height-pad*2)/(b.maxY-b.minY))};
  drawGeography();schedule();
}
function drawGeography(){
  if(!view)return;
  const svg=$('geo-layer'),context=$('context-layer');
  for(const layer of [svg,context]){layer.replaceChildren();layer.setAttribute('viewBox',`0 0 ${width} ${height}`);}
  context.append(svgNode('path',{d:path(geo.polygons),'class':'land-underlay','fill-rule':'evenodd'}));
  for(const line of data.context?.lines||[]){
    context.append(svgNode('path',{d:projectPath(line.points),'class':'context-line '+line.kind}));
    if(line.anchor&&line.kind==='river'){
      const [x,y]=point(...line.anchor);
      if(x>30&&x<width-35&&y>30&&y<height-35)svgText(svg,line.name,{x,y:y-9,'class':'context-label','text-anchor':'middle'});
    }
  }
  svg.append(svgNode('path',{d:path(geo.polygons),'class':'city-outline'}));
  const boundaries=svgNode('g',{id:'district-boundaries'}),boundaryLines=[];
  for(const d of geo.districts){
    const attrs={d:path(d.polygons),'data-district':String(d.id)},selectedClass=String(d.id)===selected?' selected':'';
    boundaries.append(svgNode('path',{...attrs,'class':'district-halo'+selectedClass}));
    boundaryLines.push(svgNode('path',{...attrs,'class':'district-line'+selectedClass}));
  }
  // Every halo stays beneath every line, including along shared boundaries.
  boundaries.append(...boundaryLines);svg.append(boundaries);
  if(caseBounds){const [x0,y0,x1,y1]=caseBounds;svg.append(svgNode('path',{d:projectPath([[x0,y0],[x1,y0],[x1,y1],[x0,y1]])+' Z','class':'case-boundary'}));}
  const labels=$('map-labels');labels.replaceChildren();const boxes=[];
  const nearby=selected?geo.districts.filter(d=>String(d.id)!==selected).map(d=>({d,p:point(...d.anchor)})).filter(({p:[x,y]})=>x>35&&x<width-35&&y>30&&y<height-30).sort((a,b)=>Math.hypot(a.p[0]-width/2,a.p[1]-height/2)-Math.hypot(b.p[0]-width/2,b.p[1]-height/2)).slice(0,3).map(v=>String(v.d.id)):[];
  const districts=[...geo.districts].sort((a,b)=>Number(String(b.id)===selected)-Number(String(a.id)===selected));
  for(const d of districts){
    const isNeighbor=!!selected&&String(d.id)!==selected;
    if(activeCase||isNeighbor&&!nearby.includes(String(d.id)))continue;
    const [ax,ay]=point(...d.anchor),w=Math.max(50,d.name.length*(width<600?11:12)+16),h=27;
    if(ax<0||ax>width||ay<0||ay>height)continue;
    let chosen=null;
    for(const [dx,dy] of [[0,0],[0,-25],[0,25],[-45,0],[45,0],[0,-50],[0,50]]){
      const x=ax+dx,y=ay+dy,b={l:x-w/2,r:x+w/2,t:y-h/2,b:y+h/2};
      if(b.l<3||b.r>width-3||b.t<8||b.b>height-5||boxes.some(q=>b.l<q.r+3&&b.r>q.l-3&&b.t<q.b+3&&b.b>q.t-3))continue;
      chosen={x,y,b};break;
    }
    if(!chosen)continue;boxes.push(chosen.b);
    if(Math.hypot(chosen.x-ax,chosen.y-ay)>8)svg.append(svgNode('path',{d:`M${ax} ${ay}L${chosen.x} ${chosen.y}`,stroke:'#a8bdce','stroke-opacity':.6,fill:'none'}));
    const button=document.createElement('button');button.className='map-label'+(isNeighbor?' neighbor':'');button.textContent=d.name;button.style.left=chosen.x+'px';button.style.top=chosen.y+'px';button.setAttribute('aria-pressed',String(String(d.id)===selected));
    button.addEventListener('click',()=>selectDistrict(String(d.id)));
    button.addEventListener('pointerenter',()=>highlightDistrict(String(d.id)));button.addEventListener('pointerleave',()=>highlightDistrict(null));
    button.addEventListener('focus',()=>highlightDistrict(String(d.id)));button.addEventListener('blur',()=>highlightDistrict(null));labels.append(button);
  }
  highlightDistrict(highlightedDistrict);
  $('scale-line').style.width=(step()*view.scale)+'px';
  drawOverview();
}
function highlightDistrict(id){
  highlightedDistrict=id;
  const boundaries=$('district-boundaries');if(!boundaries)return;
  boundaries.querySelectorAll('[data-district]').forEach(line=>line.classList.toggle('highlighted',line.dataset.district===id));
  // Reorder only within geography: case outlines and label leaders stay above it.
  const lines=[...boundaries.querySelectorAll('.district-line')];
  for(const districtId of [selected,id]){
    const line=lines.find(item=>item.dataset.district===districtId);if(line)boundaries.append(line);
  }
}
function buildDistrictSelect(){
  const select=$('district-select');select.replaceChildren();
  const all=document.createElement('option');all.value='';all.textContent='지역 이름으로 찾기';select.append(all);
  for(const d of geo.districts){const option=document.createElement('option');option.value=String(d.id);option.textContent=d.name;select.append(option);}
}
function drawOverview(){
  $('overview').hidden=!selected&&!islandFocus&&!activeCase;if(!selected&&!islandFocus&&!activeCase)return;
  const svg=$('overview-map'),b=mapBounds(current.cells,step()),s=Math.min(140/(b.maxX-b.minX),100/(b.maxY-b.minY));
  const project=(x,y)=>[(x-(b.minX+b.maxX)/2)*s+80,60-(y-(b.minY+b.maxY)/2)*s];
  svg.replaceChildren();svg.setAttribute('viewBox','0 0 160 120');
  svg.append(svgNode('path',{d:path(geo.polygons,project),'class':'overview-city'}));
  const district=geo.districts.find(d=>String(d.id)===selected);
  if(district){svg.append(svgNode('path',{d:path(district.polygons,project),'class':'overview-selected'}));const [x,y]=project(...district.anchor);svg.append(svgNode('circle',{cx:x,cy:y,r:5,'class':'overview-locator'}));}
  else if(islandFocus){const p=largestPolygon(geo.polygons);if(p)svg.append(svgNode('path',{d:path([p],project),'class':'overview-selected'}));}
  if(activeCase){const [x0,y0,x1,y1]=activeCase.bounds;svg.append(svgNode('path',{d:projectPath([[x0,y0],[x1,y0],[x1,y1],[x0,y1]],project)+' Z','class':'overview-selected'}));}
  $('overview-label').textContent=names[region.id]+' 안의 '+(activeCase?'이 장소':district?.name||(islandFocus?'본섬':'위치'));
}
function selectDistrict(id){if(activeCase)leaveCase();highlightedDistrict=null;contrast=null;islandFocus=false;selected=id;pinned=null;hover=null;caseBounds=null;fit();updateTitle();showDetail();}
function updateTitle(){
  document.querySelector('.reading').classList.toggle('case-mode',!!activeCase);
  const district=geo.districts.find(d=>String(d.id)===selected);
  $('map-title').textContent=activeCase?activeCase.label:names[region.id]+(district?' · '+district.name:islandFocus?' · 본섬 확대':' 전체');
  $('map-period').innerHTML=`<span>${esc(period(current.baseline))} 기준</span><b>${esc(period(current.year))} 관측</b>`;
  $('reset-map').hidden=!selected&&!islandFocus&&!activeCase;
  $('reset-map').textContent=activeCase?'이전 감상으로 돌아가기':'전체로 돌아가기';
  $('case-banner').hidden=!activeCase;if(activeCase)$('case-banner').textContent='장소 이야기 · '+activeCase.fromYear+'–'+activeCase.toYear+' · '+activeCase.geometryNote;
  $('baseline-caption').textContent=period(current.baseline)+(activeCase?' · 이 장소의 기준':' 기준은 고정됩니다');
  $('map-key-baseline').textContent=period(current.baseline)+' 기준';$('district-select').value=selected||'';
  $('island-focus').hidden=region.id!=='jeju'||!!selected||islandFocus||!!activeCase;
  $('gain-caption').textContent=period(current.baseline)+'보다 빛이 늘었습니다.';
  $('loss-caption').textContent=period(current.baseline)+'보다 빛이 줄었습니다.';
  canvas.setAttribute('aria-label',`${names[region.id]} ${period(current.baseline)} 기준, ${period(current.year)} 야간광 변화. 금빛 위쪽 삼각형은 증가, 푸른 아래쪽 삼각형은 감소. 크기는 실제 변화량을 연속적으로 표현합니다.`);
  canvas.dataset.region=region.id;canvas.dataset.year=String(current.year);canvas.dataset.cells=String(current.cells.length);
}
function triangle(x,y,size,sign,alpha=1,outline=false){
  if(size<=0)return;
  const h=size*.866,top=sign>0?y-h*2/3:y+h*2/3,bottom=sign>0?y+h/3:y-h/3;
  ctx.globalAlpha=alpha;ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x+size/2,bottom);ctx.lineTo(x-size/2,bottom);ctx.closePath();
  if(outline){ctx.strokeStyle=sign>0?'#edc682':'#94d7e5';ctx.lineWidth=.7;ctx.stroke();return;}
  const gradient=ctx.createLinearGradient(x-size/2,y-h/2,x+size/2,y+h/2);
  gradient.addColorStop(0,sign>0?'#ffe3a1':'#b6f1ff');gradient.addColorStop(.52,sign>0?'#edb552':'#68d3ee');gradient.addColorStop(1,sign>0?'#a76b22':'#287f9b');
  ctx.fillStyle=gradient;ctx.fill();
  if(size>6){ctx.strokeStyle=sign>0?'#ffe6b056':'#c9f5ff56';ctx.lineWidth=.55;ctx.stroke();}
}
function render(now){
  raf=0;if(!view||!current||!motion)return;
  const state=motion.frame(now,{reduced:reduced.matches});
  // The exact same animation frame commits geometry and measured reading.
  syncFrame(state);
  const shown=state.to,t=state.progress,progress=ease(t),cellStep=step()*view.scale;
  ctx.clearRect(0,0,width,height);
  for(let i=0;i<shown.cells.length;i++){
    const c=shown.cells[i],[x,y]=point(c.x,c.y);if(x< -cellStep||x>width+cellStep||y< -cellStep||y>height+cellStep)continue;
    const opacity=activeCase?(inCase(c)?1:.12):!selected||c.districts?.some(d=>String(d.id)===selected)?1:.10,old=state.transitioning?state.from.cells[i]:null;
    const shape=old?interpolateGlyph(old.delta,c.delta,progress,cellStep):{sign:c.sign,size:glyphSize(c.delta,cellStep)};
    if(old&&old.sign&&cellStep>5&&Math.abs(old.delta-c.delta)>.5)triangle(x,y,glyphSize(old.delta,cellStep),old.sign,opacity*.34*(1-t),true);
    if(!shape.sign){ctx.globalAlpha=opacity*.6;ctx.fillStyle='#788592';ctx.beginPath();ctx.arc(x,y,Math.max(.65,Math.min(1.6,cellStep*.09)),0,Math.PI*2);ctx.fill();}
    else triangle(x,y,shape.size,shape.sign,opacity);
  }
  ctx.globalAlpha=1;
  if(contrast&&!state.transitioning){
    for(const [name,c] of [['밝아진 자리',contrast.gain],['어두워진 자리',contrast.loss]]){
      const [x,y]=point(c.x,c.y),r=Math.max(cellStep*.60,12);ctx.strokeStyle=c.sign>0?'#f8d185':'#9ee6f5';ctx.lineWidth=1.5;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.stroke();
      const labelY=y-r-9;ctx.font='11px NightGothic,sans-serif';ctx.textAlign='center';ctx.lineWidth=4;ctx.strokeStyle='#0a1019';ctx.strokeText(name,x,labelY);ctx.fillStyle='#e6eef4';ctx.fillText(name,x,labelY);
    }
  }
  const focus=shown.cells.find(c=>c.id===(hover??pinned));
  if(focus){const [x,y]=point(focus.x,focus.y),r=cellStep*.48;ctx.strokeStyle='#eef8ff';ctx.lineWidth=1.4;ctx.strokeRect(x-r,y-r,r*2,r*2);}
  if(state.transitioning)raf=requestAnimationFrame(render);
}
function schedule(){if(!raf)raf=requestAnimationFrame(render);}
function showYear(year,animate=true){
  if(stage.classList.contains('loading')||!years().includes(year))return;
  settle();clearStoryReveal();contrast=null;hover=null;
  const target=observation(data,year,baseline());
  const state=motion.start(target,{now:performance.now(),duration:playing?playbackTiming(pace()).transitionMs:1600,animate:animate&&!reduced.matches&&current.year!==year});
  syncFrame(state);if(activeCase)showDetail();else showContext();drawGeography();schedule();
}
function showHistory(cell){
  const target=$('cell-history'),history=cellHistory(data,cell.id,current.baseline).filter(h=>!activeCase||activeCase.years.includes(h.year));target.replaceChildren();target.hidden=history.length<2;if(target.hidden)return;
  const caption=document.createElement('p');caption.textContent=period(current.baseline)+' 기준 · '+(activeCase?'이 장소 이야기의 관측':'이 자리의 시간 흐름');target.append(caption);
  const svg=svgNode('svg',{viewBox:'0 0 270 96',role:'img','aria-label':history.map(h=>`${period(h.year)} ${signed(h.delta)}`).join(', ')}),max=Math.max(1,...history.map(h=>Math.abs(h.delta)));
  const x=i=>14+i*242/(history.length-1),y=d=>43-d/max*31;
  svg.append(svgNode('path',{d:'M10 43 H260',stroke:'#708393','stroke-width':.65,'stroke-dasharray':'3 4'}));
  for(let i=1;i<history.length;i++){
    const a=history[i-1],b=history[i],color=d=>signOfChange(d)>0?'#edb552':signOfChange(d)<0?'#68d3ee':'#91a1ac';
    if(a.delta*b.delta<0){const q=Math.abs(a.delta)/(Math.abs(a.delta)+Math.abs(b.delta)),xx=x(i-1)+(x(i)-x(i-1))*q;svg.append(svgNode('path',{d:`M${x(i-1)} ${y(a.delta)}L${xx} 43`,stroke:color(a.delta),'stroke-width':1.8,fill:'none'}),svgNode('path',{d:`M${xx} 43L${x(i)} ${y(b.delta)}`,stroke:color(b.delta),'stroke-width':1.8,fill:'none'}));}
    else svg.append(svgNode('path',{d:`M${x(i-1)} ${y(a.delta)}L${x(i)} ${y(b.delta)}`,stroke:color(b.delta||a.delta),'stroke-width':1.8,fill:'none'}));
  }
  history.forEach((h,i)=>svg.append(svgNode('circle',{cx:x(i),cy:y(h.delta),r:h.year===current.year?3.8:2,fill:signOfChange(h.delta)>0?'#edb552':signOfChange(h.delta)<0?'#68d3ee':'#91a1ac',stroke:h.year===current.year?'#fff':'none','stroke-width':1.3})));
  svgText(svg,period(history[0].year),{x:12,y:92,fill:'#94a6b5','font-size':9});svgText(svg,period(history.at(-1).year),{x:258,y:92,'text-anchor':'end',fill:'#94a6b5','font-size':9});svgText(svg,'0',{x:2,y:40,fill:'#94a6b5','font-size':8});
  svgText(svg,'+'+fmt(max),{x:258,y:10,'text-anchor':'end',fill:'#94a6b5','font-size':8});svgText(svg,'−'+fmt(max),{x:258,y:78,'text-anchor':'end',fill:'#94a6b5','font-size':8});
  target.append(svg);const note=document.createElement('p');note.className='history-note';note.textContent='점은 실제 관측 · 세로 범위는 선택한 자리마다 다릅니다';target.append(note);
}
function showContext(){
  const target=$('place-context');target.replaceChildren();
  if(activeCase){
    const scene=activeCase,arrived=current.year===scene.year&&!motion.snapshot().transitioning,revealed=arrived&&revealedScene===scene;
    const card=document.createElement('div');card.className='context-story in-map-story';card.dataset.phase=revealed?'record':arrived?'arrived':'observing';
    const steps=document.createElement('p');steps.className='case-steps';steps.textContent=current.year===scene.baseline?'① 같은 자리의 출발점':revealed?'③ 그 시기의 기록을 읽으면':arrived?'② 변화가 남은 자리에 잠시 머뭅니다':'② 같은 자리의 변화를 따라갑니다';card.append(steps);
    if(pinned!==null){const note=document.createElement('p');note.className='context-note';note.textContent='선택 수치는 500m 한 칸, 아래 기록은 사각형 안 주변 범위의 이야기입니다.';card.append(note);}
    if(arrived){
      // Reserve the record's real layout during the quiet arrival. Hidden text
      // is excluded from accessibility until the checked reveal callback.
      const slot=document.createElement('div');slot.className='story-slot';
      const record=document.createElement('div');record.className='story-record'+(revealed?' is-visible':'');record.setAttribute('aria-hidden',String(!revealed));
      const fact=document.createElement('p');fact.textContent=scene.fact;record.append(fact);
      const interpretation=document.createElement('p');interpretation.textContent=scene.interpretation;record.append(interpretation);
      const question=document.createElement('p');question.className='case-question';question.textContent=scene.question;record.append(question);
      slot.append(record);
      if(!revealed){const waiting=document.createElement('p');waiting.className='story-waiting';waiting.textContent='빛이 달라진 자리를 먼저 보세요. 잠시 뒤 그 시기의 기록을 함께 놓습니다.';slot.append(waiting);}
      card.append(slot);
    }else{const note=document.createElement('p');note.textContent=current.year===scene.baseline?'같은 관측을 뺀 출발점입니다. 표식이 작다고 원래 어두웠다는 뜻은 아닙니다.':'빛이 달라지는 위치를 먼저 보세요. 마지막 관측에 머문 뒤 그 시기의 기록이 이어집니다.';card.append(note);}
    const details=document.createElement('details');const summary=document.createElement('summary');summary.textContent='관측 범위'+(revealed?'와 기록의 출처':'');details.append(summary);
    const scope=document.createElement('p');scope.className='context-note';scope.textContent=scene.scopeNote+` 계산 면적 ${scene.scope.areaKm2.toFixed(2)}km² · 사각 범위의 ${scene.scope.coveragePct.toFixed(1)}% · ${scene.scope.cellCount}개 집계칸`;details.append(scope);
    if(revealed){
      const limits=document.createElement('p');limits.className='context-note';limits.textContent=scene.limits;details.append(limits);
      for(const source of scene.sources){const a=document.createElement('a');a.href=source.url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=source.title+' ↗';details.append(a);}
    }
    card.append(details);
    const play=document.createElement('button');play.className='text-action';play.textContent=arrived?'이 장소의 변화 다시 보기':'이 자리의 변화 재생';play.addEventListener('click',startPlay);card.append(play);
    const back=document.createElement('button');back.className='text-action';back.textContent='이전 감상으로 돌아가기';back.addEventListener('click',leaveCase);card.append(back);
    target.append(card);return;
  }
  if(pinned!==null)return;
  const pair=guidedContrast(data,current,selected);
  if(pair&&!contrast){const guide=document.createElement('button');guide.className='text-action contrast-invite';guide.textContent='서로 다른 두 자리 따라보기';guide.addEventListener('click',()=>{stop();contrast=guidedContrast(data,current,selected);if(!contrast)return;selected=contrast.districtId;islandFocus=false;pinned=null;hover=null;fit();updateTitle();showDetail();});target.append(guide);}
  if(contrast){const note=document.createElement('p');note.className='contrast-note';note.textContent='동그라미는 각 방향의 중간 정도 변화를 보인 실제 두 자리입니다. 최대·최소 순위가 아닙니다.';target.append(note);}
  for(const item of verifiedContexts(manifest,data,current.year,selected)){
    const card=document.createElement('div');card.className='context-story';
    const label=document.createElement('p');label.className='eyebrow';label.textContent=item.label+' · '+item.fromYear+'–'+item.toYear;card.append(label);
    const title=document.createElement('h3');title.textContent=caseScene(manifest,data,item.id)?.title||item.title;card.append(title);
    const enter=document.createElement('button');enter.className='text-action';enter.textContent='같은 지도에서 이야기 따라보기 →';enter.addEventListener('click',()=>enterCase(item.id));card.append(enter);target.append(card);
  }
}
function enterCase(id){
  const scene=caseScene(manifest,data,id);if(!scene)return;
  stop();clearStoryReveal();returnState={selected,islandFocus,year:current.year,pinned};activeCase=scene;selected=null;islandFocus=false;pinned=null;hover=null;contrast=null;caseBounds=scene.bounds;
  current=observation(data,scene.baseline,scene.baseline);motion.reset(current);fit();buildYearButtons();updateTitle();showDetail();syncFrame(motion.snapshot());schedule();startPlay();
}
function leaveCase(){
  if(!activeCase)return;
  stop();clearStoryReveal();const saved=returnState;activeCase=null;returnState=null;caseBounds=null;contrast=null;selected=saved?.selected??null;islandFocus=saved?.islandFocus??false;pinned=saved?.pinned??null;hover=null;
  current=observation(data,saved?.year??data.years.at(-1));motion.reset(current);fit();buildYearButtons();updateTitle();showDetail();syncFrame(motion.snapshot());schedule();
}
function showDetail(){
  if(!current)return;
  const cell=current.cells.find(c=>c.id===pinned),district=geo.districts.find(d=>String(d.id)===selected),summary=summarizeArea(current,selected);
  $('detail-values').replaceChildren();$('cell-history').hidden=true;$('clear-cell').hidden=!cell;$('area-reading').hidden=!!cell||!summary;
  if(cell){
    const ds=(cell.districts||[]).map(p=>geo.districts.find(d=>String(d.id)===String(p.id))?.name).filter(Boolean);
    $('detail-kicker').textContent='선택한 500m 집계 구역';$('detail-title').textContent=ds.join(' · ')||names[region.id];
    $('detail-body').textContent=cell.sign>0?'기준 시점보다 빛이 늘어난 자리입니다.':cell.sign<0?'기준 시점보다 빛이 줄어든 자리입니다.':'두 관측의 차이가 ±0.5 이내인 자리입니다.';
    $('detail-values').innerHTML=`<div class="value-line"><span>${esc(period(current.baseline))} 기준</span><span>${fmt(cell.from)}</span></div><div class="value-line"><span>${esc(period(current.year))} 관측</span><span>${fmt(cell.to)}</span></div><p class="delta ${cell.sign>0?'gain':cell.sign<0?'loss':''}">${signed(cell.delta)}</p><p class="value-note">nW/cm²/sr · 실제 두 관측의 차이${ds.length>1?'<br>여러 행정구에 걸친 셀 전체의 평균입니다.':''}</p>`;showHistory(cell);
  }else if(activeCase){
    const reading=caseReading(activeCase,current.year),arrived=current.year===activeCase.year;
    $('area-reading').hidden=true;$('detail-kicker').textContent=activeCase.label+' · 주변 관측';
    $('detail-title').textContent=arrived&&revealedScene===activeCase?activeCase.title:current.year===activeCase.baseline?'같은 자리의 출발점에서':arrived?'이 자리에 남은 빛의 변화':'이 자리의 빛을 따라갑니다.';
    $('detail-body').textContent=current.year===activeCase.baseline?period(current.baseline)+'년을 기준으로 이 장소의 이후 변화를 봅니다.':period(current.baseline)+'년보다 '+(reading.delta>0?'빛이 늘었습니다.':reading.delta<0?'빛이 줄었습니다.':'빛의 평균 차이가 없습니다.');
    $('detail-values').innerHTML=`<div class="value-line"><span>${esc(period(reading.baseline))} 기준</span><span>${fmt(reading.from)}</span></div><div class="value-line"><span>${esc(period(reading.year))} 관측</span><span>${fmt(reading.to)}</span></div><p class="delta ${reading.delta>0?'gain':reading.delta<0?'loss':''}">${signed(reading.delta)}</p><p class="value-note">nW/cm²/sr · 사각 범위의 면적 가중 평균<br>표식은 각 500m 구역의 변화입니다.</p>`;
  }else if(summary){
    const description=describeArea(summary,{name:district?.name||names[region.id]});
    $('detail-kicker').textContent=district?district.name+'에서 발견하기':names[region.id]+' 전체에서 발견하기';$('detail-title').textContent=contrast?contrast.title:description.title;
    $('detail-body').textContent=contrast?contrast.body:description.readingText;
    const {gain,loss,neutral}=summary.fractions,pct=v=>(v*100).toFixed(1)+'%';
    $('area-bar').replaceChildren();for(const [kind,value] of Object.entries({gain,neutral,loss})){const span=document.createElement('span');span.className=kind;span.style.width=(value*100)+'%';$('area-bar').append(span);}
    $('area-bar').setAttribute('aria-label',`밝아진 면적 ${pct(gain)}, 어두워진 면적 ${pct(loss)}, 작은 변화 ${pct(neutral)}`);
    $('area-labels').innerHTML=`<span class="gain">▲ ${pct(gain)}</span><span>작은 변화 ${pct(neutral)}</span><span class="loss">▼ ${pct(loss)}</span>`;
    if(district)$('detail-values').innerHTML=`<div class="value-line"><span>구역 평균의 차이</span><span>${signed(summary.meanDelta)}</span></div><p class="value-note">nW/cm²/sr · 경계 교차 면적으로 가중한 평균</p>`;
  }
  showContext();
}
function legend(){
  const svg=$('size-key');svg.replaceChildren();
  GLYPH_ANCHORS.forEach((anchor,i)=>{const x=27+i*54,y=28,size=glyphSize(anchor.value,40),h=size*.866;
    svg.append(svgNode('rect',{x:x-20,y:8,width:40,height:40,fill:'none',stroke:'#5d7081','stroke-width':.65,'stroke-opacity':.7}),svgNode('path',{d:`M${x} ${y-h*2/3}L${x+size/2} ${y+h/3}L${x-size/2} ${y+h/3}Z`,fill:'#d4e0e8'}));
    svgText(svg,anchor.label,{x,y:67,'text-anchor':'middle',fill:'#c0ccd6','font-size':9});
  });
  svgText(svg,'작은 변화',{x:6,y:92,fill:'#8e9eac','font-size':9});svgText(svg,'큰 변화',{x:264,y:92,'text-anchor':'end',fill:'#c3d1dc','font-size':9});
}
async function load(id){
  requested=id;stop();clearStoryReveal();const request=++generation;$('map-status').textContent='실제 관측을 불러오고 있습니다.';$('map-status').hidden=false;$('retry').hidden=true;stage.classList.add('loading');
  try{
    if(!manifest)manifest=await json('./data/manifest.json');
    const selectedRegion=manifest.regions.find(r=>r.id===id);if(!selectedRegion)throw Error('Region unavailable');
    const [grid,geometry]=await Promise.all([json(selectedRegion.read_study_url||`./data/read-study-${id}.json`),json(selectedRegion.interaction_url)]);
    validateCells(grid);if(grid.region!==id||geometry.coordinates?.system!=='original_relief_world_xy')throw Error('Unmatched map');
    if(request!==generation)return;
    stop();
    data=grid;geo=geometry;region=selectedRegion;selected=null;pinned=null;hover=null;caseBounds=null;islandFocus=false;activeCase=null;returnState=null;contrast=null;
    current=observation(data,data.years.at(-1));motion=createObservationTransition(current);
    document.querySelectorAll('[data-region]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.region===id)));
    highlightedDistrict=null;buildDistrictSelect();buildYearButtons();
    $('source-note').textContent=manifest.period?'자료: NASA Black Marble 월간 야간광 합성 관측. 표기된 두 월의 집계값을 비교합니다.':'자료: WorldPop에 공개된 EOG 기반 연평균 야간광 관측. 2015–2023년의 공개 자료를 비교합니다.';
    $('geography-caption').textContent=(data.context?.lines?.some(l=>l.kind==='river')?'회색 강 선은 실제 폭이 아닌 위치 기준입니다. ':'')+'북쪽은 위쪽 · 작은 위치도에서 도시 안의 자리를 확인합니다.';
    $('context-source').replaceChildren();if(data.context?.source){const a=document.createElement('a');a.textContent=data.context.source.attribution||'지형: OpenStreetMap contributors';a.href=data.context.source.url||'https://www.openstreetmap.org/copyright';$('context-source').append(a);}
    $('map-status').hidden=true;stage.classList.remove('loading');fit();updateTitle();showDetail();syncFrame(motion.snapshot());schedule();
  }catch(error){if(request!==generation)return;console.error('Read study unavailable',error);$('map-status').textContent='이 지역의 관측을 확인할 수 없습니다. 연결을 확인한 뒤 다시 불러와 주세요.';$('retry').hidden=false;}
}
function queueNext(delay=pace()){
  clearTimeout(timer);if(!playing)return;
  timer=setTimeout(()=>{
    if(motion.snapshot().transitioning){const frame=motion.frame(performance.now(),{reduced:reduced.matches});syncFrame(frame);schedule();queueNext(frame.remainingMs+playbackTiming(pace()).dwellMs);return;}
    const remainingDwell=playbackTiming(pace()).dwellMs-(performance.now()-arrivedAt);
    if(remainingDwell>0){queueNext(remainingDwell);return;}
    const index=years().indexOf(current.year)+1;if(index>=years().length){stop();return;}
    showYear(years()[index]);queueNext();
  },delay);
}
function startPlay(){
  if(!current||stage.classList.contains('loading'))return;stop();playing=true;let index=years().indexOf(current.year);if(index>=years().length-1)index=0;showYear(years()[index],false);$('play-years').textContent='Ⅱ 멈춰 보기';$('playing-status').textContent='이동한 뒤 잠시 머물며 같은 자리를 봅니다';queueNext(playbackTiming(pace()).dwellMs);
}
new ResizeObserver(()=>{const r=stage.getBoundingClientRect();width=r.width;height=r.height;const dpr=Math.min(devicePixelRatio,2);canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);fit();}).observe(stage);
document.querySelectorAll('[data-region]').forEach(b=>b.addEventListener('click',()=>load(b.dataset.region)));
$('reset-map').addEventListener('click',()=>activeCase?leaveCase():selectDistrict(null));
$('island-focus').addEventListener('click',()=>{islandFocus=true;selected=null;pinned=null;hover=null;caseBounds=null;fit();updateTitle();showDetail();});$('retry').addEventListener('click',()=>load(requested));
$('clear-cell').addEventListener('click',()=>{pinned=null;showDetail();schedule();});
canvas.addEventListener('pointermove',e=>{if(!current||!view||stage.classList.contains('loading'))return;const r=canvas.getBoundingClientRect(),[x,y]=inverse(e.clientX-r.left,e.clientY-r.top),cell=hitCell(districtCells(current.cells,selected).filter(inCase),x,y,step());hover=cell?.id??null;canvas.style.cursor=cell?'pointer':'default';schedule();});
canvas.addEventListener('pointerleave',()=>{hover=null;schedule();});
canvas.addEventListener('click',e=>{if(!current||!view||stage.classList.contains('loading'))return;const r=canvas.getBoundingClientRect(),[x,y]=inverse(e.clientX-r.left,e.clientY-r.top);pinned=hitCell(districtCells(current.cells,selected).filter(inCase),x,y,step())?.id??null;showDetail();drawGeography();schedule();});
$('play-years').addEventListener('click',()=>playing?stop():startPlay());
$('play-speed').addEventListener('change',()=>{
  if(!motion||!playing)return;
  const timing=playbackTiming(pace()),state=motion.retime({now:performance.now(),duration:timing.transitionMs});
  syncFrame(state);schedule();queueNext(state.remainingMs+timing.dwellMs);
});
$('district-select').addEventListener('change',()=>selectDistrict($('district-select').value||null));
reduced.addEventListener('change',()=>schedule());
legend();load('seoul');
