export const NEUTRAL = .5;
export const SATURATION = 20;
export const signOfChange = value => Math.abs(value) <= NEUTRAL ? 0 : Math.sign(value);

// Shared absolute-value classes, with inclusive upper bounds. Width carries
// the class, not a claim of proportional area. Both directions use one scale.
export const GLYPH_BANDS = Object.freeze([
  {min:.5, max:2, width:.26, label:'0.5–2', sample:1},
  {min:2, max:5, width:.40, label:'2–5', sample:3},
  {min:5, max:10, width:.55, label:'5–10', sample:7},
  {min:10, max:20, width:.69, label:'10–20', sample:15},
  {min:20, max:Infinity, width:.82, label:'20 초과', sample:25},
].map(Object.freeze));

export function magnitudeBand(delta) {
  if (!Number.isFinite(delta) || !signOfChange(delta)) return null;
  return GLYPH_BANDS.find(band => Math.abs(delta) <= band.max);
}

export function glyphSize(delta, step) {
  if (!Number.isFinite(step) || step <= 0) return 0;
  return (magnitudeBand(delta)?.width || 0) * step;
}

// This interpolates display shapes between actual observations only. It does
// not create observations or alter the fixed baseline. A declining positive
// delta stays gold; direction changes only after passing the neutral band.
export function interpolateGlyph(fromDelta, toDelta, t, step) {
  if (![fromDelta,toDelta].every(Number.isFinite)) return {delta:0,sign:0,size:0};
  const progress = Number.isFinite(t) ? Math.max(0,Math.min(1,t)) : 0;
  const endpoint = delta => ({delta,sign:signOfChange(delta),size:glyphSize(delta,step)});
  if (progress === 0) return endpoint(fromDelta);
  if (progress === 1) return endpoint(toDelta);
  const from = endpoint(fromDelta), to = endpoint(toDelta);
  const delta = fromDelta * (1-progress) + toDelta * progress, sign = signOfChange(delta);
  if (!sign) return {delta,sign:0,size:0};
  if (from.sign === to.sign) return {delta,sign,size:from.size*(1-progress)+to.size*progress};
  // Each side reaches zero exactly at its ±0.5 boundary, leaving a neutral
  // interval before the other direction grows. This also handles neutral
  // endpoints without division by zero or an instantaneous size jump.
  const anchor = sign === from.sign ? from : to;
  const excess = Math.abs(anchor.delta)-NEUTRAL;
  const ratio = excess > 0 ? Math.max(0,Math.min(1,(Math.abs(delta)-NEUTRAL)/excess)) : 0;
  return {delta,sign,size:anchor.size*ratio};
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

export function observation(data, year) {
  const index = data.years.indexOf(year);
  if (index < 0) throw Error('Observation unavailable');
  const cells = data.cells.map(cell => ({...cell, from:cell.values[0], to:cell.values[index],
    delta:cell.values[index]-cell.values[0], sign:signOfChange(cell.values[index]-cell.values[0])}));
  const areas = {gain:0,loss:0,neutral:0,total:0};
  for (const cell of cells) {areas.total += cell.area_m2; areas[cell.sign>0?'gain':cell.sign<0?'loss':'neutral'] += cell.area_m2;}
  return {year, baseline:data.years[0], cells, areas};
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
