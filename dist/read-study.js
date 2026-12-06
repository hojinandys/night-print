import {validateCells,observation,glyphSize,districtCells,mapBounds,hitCell} from './read-study-model.mjs?v=9118938d4420';
import {districtReadings} from './gallery-reading.mjs?v=d53145ee4a31';

const $=id=>document.getElementById(id),stage=$('map-stage'),canvas=$('light-map'),ctx=canvas.getContext('2d');
const NS='http://www.w3.org/2000/svg',names={seoul:'서울',busan:'부산',jeju:'제주'};
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
let manifest,region,data,geo,current,previous=null,selected=null,pinned=null,hover=null,generation=0;
let width=0,height=0,view=null,transition=0,raf=0,timer=null,requested='seoul';
const fmt=value=>Math.abs(value)<.005?'0.00':value.toLocaleString('ko-KR',{minimumFractionDigits:2,maximumFractionDigits:2});
const signed=value=>(value>0?'+':value<0?'−':'')+fmt(Math.abs(value));
const period=y=>manifest?.period?.labels?.[String(y)]||String(y);
const escapeText=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const svgNode=(tag,attrs={})=>{const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));return n;};
async function json(url){const r=await fetch(url,{cache:'no-cache'});if(!r.ok)throw Error(`Observation ${r.status}`);return r.json();}
function stop(){clearInterval(timer);timer=null;$('play-years').textContent='▶ 연도 재생';$('playing-status').textContent='';}
function point(x,y){return [(x-view.cx)*view.scale+width/2,height/2-(y-view.cy)*view.scale];}
function inverse(x,y){return [(x-width/2)/view.scale+view.cx,(height/2-y)/view.scale+view.cy];}
const step=()=>data.grid.cell_m*data.coordinates.utm_to_world_scale;
function path(polygons){return polygons.map(p=>[p.outer,...(p.holes||[])].map(r=>r.map(([x,y],i)=>{const q=point(x,y);return `${i?'L':'M'}${q[0].toFixed(2)} ${q[1].toFixed(2)}`;}).join(' ')+' Z').join(' ')).join(' ');}

function fit(){
  if(!current)return;
  const cells=districtCells(current.cells,selected),b=mapBounds(cells,step());
  const pad=width<600?32:54;
  view={cx:(b.minX+b.maxX)/2,cy:(b.minY+b.maxY)/2,scale:Math.min((width-pad*2)/(b.maxX-b.minX),(height-pad*2)/(b.maxY-b.minY))};
  drawGeography();schedule();
}
function drawGeography(){
  if(!view)return;
  const svg=$('geo-layer');svg.replaceChildren();svg.setAttribute('viewBox',`0 0 ${width} ${height}`);
  svg.append(svgNode('path',{d:path(geo.polygons),'class':'city-outline'}));
  for(const d of geo.districts)svg.append(svgNode('path',{d:path(d.polygons),'class':'district-line'+(String(d.id)===selected?' selected':'')}));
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
}
function selectDistrict(id){selected=id;pinned=null;hover=null;fit();updateTitle();showDetail();}
function updateTitle(){
  const district=geo.districts.find(d=>String(d.id)===selected);
  $('map-title').textContent=names[region.id]+(district?' · '+district.name:' 전체');
  $('map-period').textContent=period(data.years[0])+' → '+period(current.year);
  $('reset-map').hidden=!selected;
  canvas.setAttribute('aria-label',`${names[region.id]} ${period(data.years[0])}부터 ${period(current.year)}까지의 야간광 변화. 채운 금빛 위쪽 삼각형은 증가, 푸른 아래쪽 삼각형은 감소. 크기는 변화량.`);
  canvas.dataset.region=region.id;canvas.dataset.year=String(current.year);canvas.dataset.cells=String(current.cells.length);
}
function triangle(x,y,size,sign,alpha=1){
  const h=size*.866,top=sign>0?y-h*2/3:y+h*2/3,bottom=sign>0?y+h/3:y-h/3;
  const gradient=ctx.createLinearGradient(x-size/2,y-h/2,x+size/2,y+h/2);
  gradient.addColorStop(0,sign>0?'#ffe3a1':'#b6f1ff');gradient.addColorStop(.52,sign>0?'#edb552':'#68d3ee');gradient.addColorStop(1,sign>0?'#a76b22':'#287f9b');
  ctx.globalAlpha=alpha;ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x+size/2,bottom);ctx.lineTo(x-size/2,bottom);ctx.closePath();ctx.fillStyle=gradient;ctx.fill();
  if(size>6){ctx.strokeStyle=sign>0?'#ffe6b056':'#c9f5ff56';ctx.lineWidth=.55;ctx.stroke();}
}
function drawCells(observed,alpha){
  if(!observed||alpha<=0)return;
  const cellStep=step()*view.scale;
  for(const c of observed.cells){
    const [x,y]=point(c.x,c.y);if(x< -cellStep||x>width+cellStep||y< -cellStep||y>height+cellStep)continue;
    const inDistrict=!selected||c.districts?.some(d=>String(d.id)===selected),opacity=alpha*(inDistrict?1:.12);
    if(c.sign===0){ctx.globalAlpha=opacity*.65;ctx.fillStyle='#788592';ctx.beginPath();ctx.arc(x,y,Math.max(.65,Math.min(1.6,cellStep*.09)),0,Math.PI*2);ctx.fill();}
    else triangle(x,y,glyphSize(c.delta,cellStep),c.sign,opacity);
  }
}
function render(now){
  raf=0;if(!view||!current)return;ctx.clearRect(0,0,width,height);
  const t=previous&&!reduced.matches?Math.min(1,(now-transition)/450):1;
  drawCells(previous,1-t);drawCells(current,t);ctx.globalAlpha=1;
  const focus=current.cells.find(c=>c.id===(hover??pinned));
  if(focus){const [x,y]=point(focus.x,focus.y),r=step()*view.scale*.58;ctx.strokeStyle='#eef8ff';ctx.lineWidth=1.4;ctx.strokeRect(x-r,y-r,r*2,r*2);}
  if(t<1)raf=requestAnimationFrame(render);else previous=null;
}
function schedule(){if(!raf)raf=requestAnimationFrame(render);}
function showYear(year,animate=true){
  previous=animate?current:null;current=observation(data,year);transition=performance.now();hover=null;
  $('year-buttons').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.year)===year)));
  updateTitle();showDetail();schedule();
  $('time-caption').textContent=period(data.years[0])+' 기준 · '+period(year)+' 관측';
}
function showDetail(){
  if(!current)return;
  const cell=current.cells.find(c=>c.id===pinned),district=geo.districts.find(d=>String(d.id)===selected);
  $('detail-values').replaceChildren();$('clear-cell').hidden=!cell;
  if(cell){
    const ds=(cell.districts||[]).map(p=>geo.districts.find(d=>String(d.id)===String(p.id))?.name).filter(Boolean);
    $('detail-kicker').textContent='선택한 500m 집계 구역';$('detail-title').textContent=ds.join(' · ')||names[region.id];
    $('detail-body').textContent=cell.sign>0?'이 자리에서는 첫 관측보다 빛이 늘었습니다.':cell.sign<0?'이 자리에서는 첫 관측보다 빛이 줄었습니다.':'이 자리의 관측 차이는 ±0.5 이내입니다.';
    $('detail-values').innerHTML=`<div class="value-line"><span>${escapeText(period(data.years[0]))}</span><span>${fmt(cell.from)}</span></div><div class="value-line"><span>${escapeText(period(current.year))}</span><span>${fmt(cell.to)}</span></div><p class="delta ${cell.sign>0?'gain':cell.sign<0?'loss':''}">${signed(cell.delta)}</p><p class="value-note">nW/cm²/sr · 두 관측의 차이${Math.abs(cell.delta)>20?'<br>20을 넘는 변화는 같은 최대 크기로 표시합니다.':''}${ds.length>1?'<br>여러 행정구에 걸친 셀 전체의 평균입니다.':''}</p>`;
  }else if(district){
    $('detail-kicker').textContent='선택한 지역의 안쪽';$('detail-title').textContent=district.name;
    const cells=districtCells(current.cells,selected),gain=cells.some(c=>c.sign>0),loss=cells.some(c=>c.sign<0);
    $('detail-body').textContent=gain&&loss?'이 지역 안에도 밝아진 자리와 어두워진 자리가 함께 있습니다. 평균 하나로 합치지 않고 각각의 변화를 남겼습니다.':gain?'이 관측에서는 밝아진 표식이 나타납니다. 회색 점은 변화가 작은 관측입니다.':loss?'이 관측에서는 어두워진 표식이 나타납니다. 회색 점은 변화가 작은 관측입니다.':'이 시점에는 첫 관측과의 큰 차이가 나타나지 않습니다.';
    const reading=districtReadings(region,data.years[0],current.year).find(d=>d.id===selected);
    if(reading)$('detail-values').innerHTML=`<div class="value-line"><span>구역 평균의 차이</span><span>${signed(reading.delta)}</span></div><p class="value-note">nW/cm²/sr · 경계 교차 면적 가중 평균<br>표식은 구역 평균이 아닌 각 500m 셀의 변화입니다.</p>`;
  }else{
    $('detail-kicker').textContent='지도에서 발견하기';$('detail-title').innerHTML=current.year===data.years[0]?'모든 변화의<br>출발점입니다.':'한 도시 안에도<br>서로 다른 변화가 있습니다.';
    $('detail-body').textContent=current.year===data.years[0]?'첫 관측에서 자기 자신을 뺀 차이는 0입니다. 다음 시점을 고르면 같은 자리에서 빛이 어떻게 달라졌는지 드러납니다.':'금빛과 푸른빛이 모이는 자리를 비교해 보세요. 한 지역 안에 두 방향이 함께 나타날 수 있습니다.';
  }
}
function legend(){const svg=$('size-key');for(const [i,value] of [1,5,20].entries()){const size=glyphSize(value,42),h=size*.866,x=36+i*83,y=29;
  svg.append(svgNode('path',{d:`M${x} ${y-h*2/3}L${x+size/2} ${y+h/3}L${x-size/2} ${y+h/3}Z`,fill:'#d4e0e8'}));
  const text=svgNode('text',{x,y:65,'text-anchor':'middle',fill:'#9fb1bf','font-size':11});text.textContent=value===20?'20 이상':String(value);svg.append(text);}}
async function load(id){
  requested=id;stop();const request=++generation;$('map-status').textContent='실제 관측을 불러오고 있습니다.';$('map-status').hidden=false;$('retry').hidden=true;
  try{
    if(!manifest)manifest=await json('./data/manifest.json');
    const selectedRegion=manifest.regions.find(r=>r.id===id);if(!selectedRegion)throw Error('Region unavailable');
    const [grid,geometry]=await Promise.all([json(selectedRegion.read_study_url||`./data/read-study-${id}.json`),json(selectedRegion.interaction_url)]);
    validateCells(grid);if(grid.region!==id||geometry.coordinates?.system!=='original_relief_world_xy')throw Error('Unmatched map');
    if(request!==generation)return;
    data=grid;geo=geometry;region=selectedRegion;selected=null;pinned=null;hover=null;previous=null;
    current=observation(data,data.years.at(-1));
    document.querySelectorAll('[data-region]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.region===id)));
    $('year-buttons').replaceChildren();for(const year of data.years){const b=document.createElement('button');b.textContent=period(year);b.dataset.year=String(year);b.setAttribute('aria-pressed',String(year===current.year));b.addEventListener('click',()=>{stop();showYear(year);});$('year-buttons').append(b);}
    $('source-note').textContent=manifest.period?'자료: NASA Black Marble 월간 야간광 합성 관측. 표기된 두 월의 집계값을 비교합니다.':'자료: WorldPop에 공개된 EOG 기반 연평균 야간광 관측. 2015–2023년의 공개 자료를 비교합니다.';
    $('map-status').hidden=true;fit();showYear(current.year,false);
  }catch(error){if(request!==generation)return;console.error('Read study unavailable',error);$('map-status').textContent='이 지역의 관측을 확인할 수 없습니다. 연결을 확인한 뒤 다시 불러와 주세요.';$('retry').hidden=false;}
}
new ResizeObserver(()=>{const r=stage.getBoundingClientRect();width=r.width;height=r.height;const dpr=Math.min(devicePixelRatio,2);canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);fit();}).observe(stage);
document.querySelectorAll('[data-region]').forEach(b=>b.addEventListener('click',()=>load(b.dataset.region)));
$('reset-map').addEventListener('click',()=>selectDistrict(null));$('retry').addEventListener('click',()=>load(requested));
$('clear-cell').addEventListener('click',()=>{pinned=null;showDetail();schedule();});
canvas.addEventListener('pointermove',e=>{if(!current||!view)return;const r=canvas.getBoundingClientRect(),[x,y]=inverse(e.clientX-r.left,e.clientY-r.top),cell=hitCell(districtCells(current.cells,selected),x,y,step());hover=cell?.id??null;canvas.style.cursor=cell?'pointer':'default';schedule();});
canvas.addEventListener('pointerleave',()=>{hover=null;schedule();});
canvas.addEventListener('click',e=>{if(!current||!view)return;const r=canvas.getBoundingClientRect(),[x,y]=inverse(e.clientX-r.left,e.clientY-r.top);pinned=hitCell(districtCells(current.cells,selected),x,y,step())?.id??null;showDetail();schedule();});
$('play-years').addEventListener('click',()=>{if(!current)return;if(timer){stop();return;}let index=data.years.indexOf(current.year);if(index>=data.years.length-1)index=0;showYear(data.years[index]);$('play-years').textContent='Ⅱ 멈춰 보기';$('playing-status').textContent='관측마다 잠시 머뭅니다';timer=setInterval(()=>{index++;if(index>=data.years.length){stop();return;}showYear(data.years[index]);if(index===data.years.length-1)stop();},2800);});
legend();load('seoul');
