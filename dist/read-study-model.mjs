export const NEUTRAL = .5;
export const MAX_GLYPH_WIDTH = .84;
export const signOfChange = value => Math.abs(value) <= NEUTRAL ? 0 : Math.sign(value);

// One absolute, continuous scale across places, years and comparison periods.
// These are display-width knots, not classes or a proportional-area claim.
// More width is reserved for the small and middle changes present in all three
// cities. The neutral edge still emerges from zero; there is no minimum-size
// clamp that would make barely non-neutral observations look substantial.
export const GLYPH_KNOTS = Object.freeze([
  {value:.5,width:0}, {value:1,width:.24}, {value:2,width:.34},
  {value:5,width:.49}, {value:10,width:.61}, {value:20,width:.68},
].map(Object.freeze));

export function glyphSize(delta, step) {
  if (!Number.isFinite(delta) || !Number.isFinite(step) || step <= 0 || !signOfChange(delta)) return 0;
  const magnitude = Math.abs(delta);
  for (let i=1;i<GLYPH_KNOTS.length;i++) {
    const a=GLYPH_KNOTS[i-1],b=GLYPH_KNOTS[i];
    if (magnitude <= b.value) return step*(a.width+(b.width-a.width)*(magnitude-a.value)/(b.value-a.value));
  }
  // The high-value tail approaches the in-cell width bound without clipping
  // source values into a single maximum class. The reciprocal is stable for
  // very large finite observations, and is strict throughout published data.
  const last = GLYPH_KNOTS.at(-1);
  return step*(MAX_GLYPH_WIDTH-(MAX_GLYPH_WIDTH-last.width)*(80/(magnitude-last.value+80)));
}

export const GLYPH_ANCHORS = Object.freeze([1,5,10,20,100].map(value =>
  Object.freeze({value,width:glyphSize(value,1),label:String(value)})));

// Retained only as a value-range description for existing consumers. These
// ranges no longer determine geometry; every distinct magnitude is evaluated.
export const GLYPH_BANDS = Object.freeze([
  {min:.5,max:2,label:'0.5–2'}, {min:2,max:5,label:'2–5'},
  {min:5,max:10,label:'5–10'}, {min:10,max:20,label:'10–20'},
  {min:20,max:Infinity,label:'20 초과'},
].map(Object.freeze));
export function magnitudeBand(delta) {
  if (!Number.isFinite(delta) || !signOfChange(delta)) return null;
  return GLYPH_BANDS.find(band=>Math.abs(delta)<=band.max);
}

// Display-only interpolation of actual signed differences. Geometry is always
// evaluated through the same continuous scale, so crossing a former class or
// zero introduces neither a step nor a false sign. Endpoints remain exact.
export function interpolateGlyph(fromDelta, toDelta, t, step) {
  if (![fromDelta,toDelta].every(Number.isFinite)) return {delta:0,sign:0,size:0};
  const progress=Number.isFinite(t)?Math.max(0,Math.min(1,t)):0;
  const delta=progress===0?fromDelta:progress===1?toDelta:fromDelta*(1-progress)+toDelta*progress;
  return {delta,sign:signOfChange(delta),size:glyphSize(delta,step)};
}

export function validateCells(data) {
  if (data?.schema !== 1 || !Array.isArray(data.years) || data.years.length < 2 ||
      !data.years.every((v,i,a) => Number.isSafeInteger(v) && (!i || v > a[i-1])) ||
      !Array.isArray(data.cells) || !data.cells.length || data.grid?.cell_m !== 500 ||
      (!Number.isFinite(data.coordinates?.utm_to_world_scale) || data.coordinates.utm_to_world_scale <= 0)) throw Error('Invalid observation grid');
  const ids = new Set();
  for (const cell of data.cells) {
    if (!(Number.isSafeInteger(cell.id) || (typeof cell.id === 'string' && cell.id.trim())) || ids.has(cell.id) || ![cell.x,cell.y,cell.area_m2].every(Number.isFinite) || cell.area_m2 <= 0 ||
        !Array.isArray(cell.values) || cell.values.length !== data.years.length ||
        !cell.values.every(v => Number.isFinite(v) && v >= 0)) throw Error('Invalid observed cell');
    ids.add(cell.id);
  }
  return data;
}

export function observation(data, year, baseline = data.years[0]) {
  const index = data.years.indexOf(year), baselineIndex = data.years.indexOf(baseline);
  if (index < 0 || baselineIndex < 0) throw Error('Observation unavailable');
  const cells = data.cells.map(cell => ({...cell, from:cell.values[baselineIndex], to:cell.values[index],
    delta:cell.values[index]-cell.values[baselineIndex], sign:signOfChange(cell.values[index]-cell.values[baselineIndex])}));
  const areas = {gain:0,loss:0,neutral:0,total:0};
  for (const cell of cells) {areas.total += cell.area_m2; areas[cell.sign>0?'gain':cell.sign<0?'loss':'neutral'] += cell.area_m2;}
  return {year, baseline, cells, areas};
}

export function districtCells(cells, id) {
  return id == null ? cells : cells.filter(c => c.districts?.some(d => String(d.id) === String(id) && d.area_m2 > 0));
}

export function mapBounds(cells, step) {
  if (!cells.length) throw Error('No observed cells');
  let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
  for (const c of cells) {minX=Math.min(minX,c.x-step/2);maxX=Math.max(maxX,c.x+step/2);minY=Math.min(minY,c.y-step/2);maxY=Math.max(maxY,c.y+step/2);}
  return {minX,maxX,minY,maxY};
}

// A camera target only: choose the largest valid outer shell without removing
// any observed islands or changing statistics. Holes do not alter this choice.
export function largestPolygon(polygons) {
  if (!Array.isArray(polygons)) return null;
  let largest = null, largestArea = 0;
  for (const polygon of polygons) {
    const ring = polygon?.outer;
    if (!Array.isArray(ring) || ring.length < 3 ||
        !ring.every(point => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]))) continue;
    const [ox,oy] = ring[0];
    let twiceArea = 0;
    for (let i=0; i<ring.length; i++) {
      const a=ring[i], b=ring[(i+1)%ring.length];
      twiceArea += (a[0]-ox)*(b[1]-oy)-(b[0]-ox)*(a[1]-oy);
    }
    const area = Math.abs(twiceArea)/2;
    if (Number.isFinite(area) && area > largestArea) {largest = polygon;largestArea = area;}
  }
  return largest;
}

export function hitCell(cells, x, y, step) {
  let best=null, distance=Infinity;
  for (const c of cells) {const dx=Math.abs(c.x-x),dy=Math.abs(c.y-y);if(dx<=step/2 && dy<=step/2 && dx*dx+dy*dy<distance){best=c;distance=dx*dx+dy*dy;}}
  return best;
}
