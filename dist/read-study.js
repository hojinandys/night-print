import {validateCells,observation,glyphSize,magnitudeBand,signOfChange,GLYPH_BANDS,interpolateGlyph,districtCells,mapBounds,hitCell,largestPolygon} from './read-study-model.mjs?v=abfcac43f4d1';
import {summarizeArea,describeArea,verifiedContexts,cellHistory} from './read-study-story.mjs?v=03f405bbd760';

const $=id=>document.getElementById(id),stage=$('map-stage'),canvas=$('light-map'),ctx=canvas.getContext('2d');
const NS='http://www.w3.org/2000/svg',names={seoul:'서울',busan:'부산',jeju:'제주'};
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
let manifest,region,data,geo,current,previous=null,selected=null,pinned=null,hover=null,generation=0;
let width=0,height=0,view=null,transition=0,duration=1200,raf=0,timer=null,playing=false,requested='seoul',caseBounds=null,islandFocus=false;
const fmt=value=>Math.abs(value)<.005?'0.00':value.toLocaleString('ko-KR',{minimumFractionDigits:2,maximumFractionDigits:2});
const signed=value=>(value>0?'+':value<0?'−':'')+fmt(Math.abs(value));
const period=y=>manifest?.period?.labels?.[String(y)]||String(y);
const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const svgNode=(tag,attrs={})=>{const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));return n;};
const svgText=(svg,text,attrs)=>{const n=svgNode('text',attrs);n.textContent=text;svg.append(n);return n;};
async function json(url){const r=await fetch(url,{cache:'no-cache'});if(!r.ok)throw Error(`Observation ${r.status}`);return r.json();}
const pace=()=>Number($('play-speed').value);
function settle(){if(previous){previous=null;$('map-phase').hidden=true;schedule();if(current)$('time-caption').textContent=period(current.year)+' 관측';}}
function stop(){clearTimeout(timer);timer=null;playing=false;settle();$('play-years').textContent='▶ 연도 재생';$('playing-status').textContent='';}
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
  for(const d of geo.districts)svg.append(svgNode('path',{d:path(d.polygons),'class':'district-line'+(String(d.id)===selected?' selected':'')}));
  if(caseBounds){const [x0,y0,x1,y1]=caseBounds;svg.append(svgNode('path',{d:projectPath([[x0,y0],[x1,y0],[x1,y1],[x0,y1]])+' Z','class':'case-boundary'}));}
  const labels=$('map-labels');labels.replaceChildren();const boxes=[];
  for(const d of geo.districts){
    if(selected&&String(d.id)!==selected)continue;
    const [ax,ay]=point(...d.anchor),w=Math.max(48,d.name.length*11+14),h=24;
    if(ax<0||ax>width||ay<0||ay>height)continue;
    let chosen=null;
    for(const [dx,dy] of [[0,0],[0,-25],[0,25],[-45,0],[45,0],[0,-50],[0,50]]){
      const x=ax+dx,y=ay+dy,b={l:x-w/2,r:x+w/2,t:y-h/2,b:y+h/2};
      if(b.l<3||b.r>width-3||b.t<8||b.b>height-5||boxes.some(q=>b.l<q.r+3&&b.r>q.l-3&&b.t<q.b+3&&b.b>q.t-3))continue;
      chosen={x,y,b};break;
    }
    if(!chosen)continue;boxes.push(chosen.b);
    if(Math.hypot(chosen.x-ax,chosen.y-ay)>8)svg.append(svgNode('path',{d:`M${ax} ${ay}L${chosen.x} ${chosen.y}`,stroke:'#a8bdce','stroke-opacity':.6,fill:'none'}));
    const button=document.createElement('button');button.className='map-label';button.textContent=d.name;button.style.left=chosen.x+'px';button.style.top=chosen.y+'px';button.setAttribute('aria-pressed',String(String(d.id)===selected));
    button.addEventListener('click',()=>selectDistrict(String(d.id)));labels.append(button);
  }
  $('scale-line').style.width=(step()*view.scale)+'px';
  drawOverview();
}
function drawOverview(){
  $('overview').hidden=!selected&&!islandFocus;if(!selected&&!islandFocus)return;
  const svg=$('overview-map'),b=mapBounds(current.cells,step()),s=Math.min(140/(b.maxX-b.minX),100/(b.maxY-b.minY));
  const project=(x,y)=>[(x-(b.minX+b.maxX)/2)*s+80,60-(y-(b.minY+b.maxY)/2)*s];
  svg.replaceChildren();svg.setAttribute('viewBox','0 0 160 120');
  svg.append(svgNode('path',{d:path(geo.polygons,project),'class':'overview-city'}));
  const district=geo.districts.find(d=>String(d.id)===selected);
  if(district)svg.append(svgNode('path',{d:path(district.polygons,project),'class':'overview-selected'}));
  else if(islandFocus){const p=largestPolygon(geo.polygons);if(p)svg.append(svgNode('path',{d:path([p],project),'class':'overview-selected'}));}
  $('overview-label').textContent=names[region.id]+' 안의 '+(district?.name||(islandFocus?'본섬':'위치'));
}
function selectDistrict(id){islandFocus=false;selected=id;pinned=null;hover=null;caseBounds=null;fit();updateTitle();showDetail();}
function updateTitle(){
  const district=geo.districts.find(d=>String(d.id)===selected);
  $('map-title').textContent=names[region.id]+(district?' · '+district.name:islandFocus?' · 본섬 확대':' 전체');
  $('map-period').innerHTML=`<span>${esc(period(data.years[0]))} 기준</span><b>${esc(period(current.year))} 관측</b>`;
  $('reset-map').hidden=!selected&&!islandFocus;
  $('island-focus').hidden=region.id!=='jeju'||!!selected||islandFocus;
  $('gain-caption').textContent=period(data.years[0])+'보다 빛이 늘었습니다.';
  $('loss-caption').textContent=period(data.years[0])+'보다 빛이 줄었습니다.';
  canvas.setAttribute('aria-label',`${names[region.id]} ${period(data.years[0])} 기준, ${period(current.year)} 야간광 변화. 금빛 위쪽 삼각형은 증가, 푸른 아래쪽 삼각형은 감소. 크기는 다섯 변화량 구간.`);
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
  raf=0;if(!view||!current)return;ctx.clearRect(0,0,width,height);
  const t=previous&&!reduced.matches?Math.min(1,(now-transition)/duration):1,progress=ease(t),cellStep=step()*view.scale;
  for(let i=0;i<current.cells.length;i++){
    const c=current.cells[i],[x,y]=point(c.x,c.y);if(x< -cellStep||x>width+cellStep||y< -cellStep||y>height+cellStep)continue;
    const opacity=!selected||c.districts?.some(d=>String(d.id)===selected)?1:.10,old=previous?.cells[i];
    const shape=old?interpolateGlyph(old.delta,c.delta,progress,cellStep):{sign:c.sign,size:glyphSize(c.delta,cellStep)};
    if(old&&old.sign&&t<1&&cellStep>5&&Math.abs(old.delta-c.delta)>.5)triangle(x,y,glyphSize(old.delta,cellStep),old.sign,opacity*.28*(1-t),true);
    if(!shape.sign){ctx.globalAlpha=opacity*.6;ctx.fillStyle='#788592';ctx.beginPath();ctx.arc(x,y,Math.max(.65,Math.min(1.6,cellStep*.09)),0,Math.PI*2);ctx.fill();}
    else triangle(x,y,shape.size,shape.sign,opacity);
  }
  ctx.globalAlpha=1;
  const focus=current.cells.find(c=>c.id===(hover??pinned));
  if(focus){const [x,y]=point(focus.x,focus.y),r=cellStep*.48;ctx.strokeStyle='#eef8ff';ctx.lineWidth=1.4;ctx.strokeRect(x-r,y-r,r*2,r*2);}
  canvas.dataset.transitioning=String(t<1);
  if(t<1)raf=requestAnimationFrame(render);else if(previous){previous=null;$('map-phase').hidden=true;$('time-caption').textContent=period(current.year)+' 관측에 도착';if(!playing)$('playing-status').textContent='';}
}
function schedule(){if(!raf)raf=requestAnimationFrame(render);}
function showYear(year,animate=true){
  previous=animate&&current?.year!==year?current:null;current=observation(data,year);transition=performance.now();duration=playing?pace()*.60:1200;hover=null;caseBounds=null;
  $('year-buttons').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.year)===year)));
  updateTitle();showDetail();drawGeography();schedule();
  $('map-phase').hidden=!previous||reduced.matches;if(previous)$('map-phase').textContent=period(previous.year)+' → '+period(year)+' · 관측 사이 전환';
  $('baseline-caption').textContent=period(data.years[0])+' 기준은 고정됩니다';
  $('time-caption').textContent=previous&&!reduced.matches?period(previous.year)+' → '+period(year)+' · 형태 전환 중':period(year)+' 관측';
}
function showHistory(cell){
  const target=$('cell-history'),history=cellHistory(data,cell.id);target.replaceChildren();target.hidden=history.length<2;if(target.hidden)return;
  const caption=document.createElement('p');caption.textContent=period(data.years[0])+' 기준 · 이 자리의 시간 흐름';target.append(caption);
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
  const target=$('place-context');target.replaceChildren();if(pinned!==null)return;
  for(const item of verifiedContexts(manifest,data,current.year,selected)){
    const details=document.createElement('details');details.className='context-story';
    const summary=document.createElement('summary');summary.textContent='이 도시의 한 장소를 따라가면';details.append(summary);
    const label=document.createElement('p');label.className='eyebrow';label.textContent=item.label;details.append(label);
    const title=document.createElement('h3');title.textContent=item.title;details.append(title);
    const observationText=document.createElement('p');observationText.textContent=`관측에서는 ${item.fromYear}년 ${fmt(item.observation.from)}에서 ${item.toYear}년 ${fmt(item.observation.to)}로 ${item.observation.delta>0?'늘었습니다':'줄었습니다'}.`;details.append(observationText);
    const fact=document.createElement('p');fact.textContent=item.fact;details.append(fact);
    const note=document.createElement('p');note.className='context-note';note.textContent=item.period+' · nW/cm²/sr. 지도 전체의 기준 기간과는 다릅니다. 시기와 위치가 겹친다는 사실만으로 원인이 확인되지는 않습니다.';details.append(note);
    const link=document.createElement('a');link.href=item.href;link.textContent='장소의 관측과 근거 함께 보기 ↗';details.append(link);target.append(details);
    details.addEventListener('toggle',()=>{caseBounds=details.open?item.bounds:null;drawGeography();});
  }
}
function showDetail(){
  if(!current)return;
  const cell=current.cells.find(c=>c.id===pinned),district=geo.districts.find(d=>String(d.id)===selected),summary=summarizeArea(current,selected);
  $('detail-values').replaceChildren();$('cell-history').hidden=true;$('clear-cell').hidden=!cell;$('area-reading').hidden=!!cell||!summary;
  if(cell){
    const ds=(cell.districts||[]).map(p=>geo.districts.find(d=>String(d.id)===String(p.id))?.name).filter(Boolean),band=magnitudeBand(cell.delta);
    $('detail-kicker').textContent='선택한 500m 집계 구역';$('detail-title').textContent=ds.join(' · ')||names[region.id];
    $('detail-body').textContent=cell.sign>0?'기준 시점보다 빛이 늘어난 자리입니다.':cell.sign<0?'기준 시점보다 빛이 줄어든 자리입니다.':'두 관측의 차이가 ±0.5 이내인 자리입니다.';
    $('detail-values').innerHTML=`<div class="value-line"><span>${esc(period(data.years[0]))} 기준</span><span>${fmt(cell.from)}</span></div><div class="value-line"><span>${esc(period(current.year))} 관측</span><span>${fmt(cell.to)}</span></div><p class="delta ${cell.sign>0?'gain':cell.sign<0?'loss':''}">${signed(cell.delta)}</p><p class="value-note">nW/cm²/sr · ${band?esc(band.label)+' 크기 구간':'작은 변화'}${ds.length>1?'<br>여러 행정구에 걸친 셀 전체의 평균입니다.':''}</p>`;showHistory(cell);
  }else if(summary){
    const description=describeArea(summary,{name:district?.name||names[region.id]});
    $('detail-kicker').textContent=district?district.name+'에서 발견하기':names[region.id]+' 전체에서 발견하기';$('detail-title').textContent=description.title;
    $('detail-body').textContent=description.readingText;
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
  GLYPH_BANDS.forEach((band,i)=>{const x=27+i*54,y=28,size=glyphSize(band.sample,40),h=size*.866;
    svg.append(svgNode('rect',{x:x-20,y:8,width:40,height:40,fill:'none',stroke:'#5d7081','stroke-width':.65,'stroke-opacity':.7}),svgNode('path',{d:`M${x} ${y-h*2/3}L${x+size/2} ${y+h/3}L${x-size/2} ${y+h/3}Z`,fill:'#d4e0e8'}));
    svgText(svg,i<4?'최대 '+band.max:'20 초과',{x,y:67,'text-anchor':'middle',fill:'#c0ccd6','font-size':9});
  });
  svgText(svg,'작은 변화',{x:6,y:92,fill:'#8e9eac','font-size':9});svgText(svg,'큰 변화',{x:264,y:92,'text-anchor':'end',fill:'#c3d1dc','font-size':9});
}
async function load(id){
  requested=id;stop();const request=++generation;$('map-status').textContent='실제 관측을 불러오고 있습니다.';$('map-status').hidden=false;$('retry').hidden=true;stage.classList.add('loading');
  try{
    if(!manifest)manifest=await json('./data/manifest.json');
    const selectedRegion=manifest.regions.find(r=>r.id===id);if(!selectedRegion)throw Error('Region unavailable');
    const [grid,geometry]=await Promise.all([json(selectedRegion.read_study_url||`./data/read-study-${id}.json`),json(selectedRegion.interaction_url)]);
    validateCells(grid);if(grid.region!==id||geometry.coordinates?.system!=='original_relief_world_xy')throw Error('Unmatched map');
    if(request!==generation)return;
    data=grid;geo=geometry;region=selectedRegion;selected=null;pinned=null;hover=null;previous=null;caseBounds=null;islandFocus=false;
    current=observation(data,data.years.at(-1));
    document.querySelectorAll('[data-region]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.region===id)));
    $('year-buttons').replaceChildren();for(const year of data.years){const b=document.createElement('button');b.textContent=period(year);b.dataset.year=String(year);b.setAttribute('aria-pressed',String(year===current.year));b.addEventListener('click',()=>{stop();showYear(year);});$('year-buttons').append(b);}
    $('source-note').textContent=manifest.period?'자료: NASA Black Marble 월간 야간광 합성 관측. 표기된 두 월의 집계값을 비교합니다.':'자료: WorldPop에 공개된 EOG 기반 연평균 야간광 관측. 2015–2023년의 공개 자료를 비교합니다.';
    $('geography-caption').textContent=(data.context?.lines?.some(l=>l.kind==='river')?'회색 강 선은 실제 폭이 아닌 위치 기준입니다. ':'')+'북쪽은 위쪽 · 작은 위치도에서 도시 안의 자리를 확인합니다.';
    $('context-source').replaceChildren();if(data.context?.source){const a=document.createElement('a');a.textContent=data.context.source.attribution||'지형: OpenStreetMap contributors';a.href=data.context.source.url||'https://www.openstreetmap.org/copyright';$('context-source').append(a);}
    $('map-status').hidden=true;stage.classList.remove('loading');fit();showYear(current.year,false);
  }catch(error){if(request!==generation)return;console.error('Read study unavailable',error);$('map-status').textContent='이 지역의 관측을 확인할 수 없습니다. 연결을 확인한 뒤 다시 불러와 주세요.';$('retry').hidden=false;}
}
function queueNext(){clearTimeout(timer);if(!playing)return;timer=setTimeout(()=>{const index=data.years.indexOf(current.year)+1;if(index>=data.years.length){stop();return;}showYear(data.years[index]);queueNext();},pace());}
new ResizeObserver(()=>{const r=stage.getBoundingClientRect();width=r.width;height=r.height;const dpr=Math.min(devicePixelRatio,2);canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);fit();}).observe(stage);
document.querySelectorAll('[data-region]').forEach(b=>b.addEventListener('click',()=>load(b.dataset.region)));
$('reset-map').addEventListener('click',()=>selectDistrict(null));
$('island-focus').addEventListener('click',()=>{islandFocus=true;selected=null;pinned=null;hover=null;caseBounds=null;fit();updateTitle();showDetail();});$('retry').addEventListener('click',()=>load(requested));
$('clear-cell').addEventListener('click',()=>{pinned=null;showDetail();schedule();});
canvas.addEventListener('pointermove',e=>{if(!current||!view||stage.classList.contains('loading'))return;const r=canvas.getBoundingClientRect(),[x,y]=inverse(e.clientX-r.left,e.clientY-r.top),cell=hitCell(districtCells(current.cells,selected),x,y,step());hover=cell?.id??null;canvas.style.cursor=cell?'pointer':'default';schedule();});
canvas.addEventListener('pointerleave',()=>{hover=null;schedule();});
canvas.addEventListener('click',e=>{if(!current||!view||stage.classList.contains('loading'))return;const r=canvas.getBoundingClientRect(),[x,y]=inverse(e.clientX-r.left,e.clientY-r.top);pinned=hitCell(districtCells(current.cells,selected),x,y,step())?.id??null;caseBounds=null;showDetail();drawGeography();schedule();});
$('play-years').addEventListener('click',()=>{if(!current)return;if(playing){stop();return;}playing=true;let index=data.years.indexOf(current.year);if(index>=data.years.length-1)index=0;showYear(data.years[index],false);$('play-years').textContent='Ⅱ 멈춰 보기';$('playing-status').textContent='형태 전환 뒤 관측에 머뭅니다';queueNext();});
$('play-speed').addEventListener('change',()=>{settle();if(playing)queueNext();});
reduced.addEventListener('change',()=>schedule());
legend();load('seoul');
