export const NEUTRAL = .5;
export const SATURATION = 20;
export const signOfChange = value => Math.abs(value) <= NEUTRAL ? 0 : Math.sign(value);

// Equal filled area for equal positive/negative changes. The linear size is
// the square root of the shared transformed area, never a city percentile.
export function glyphSize(delta, step) {
  if (!Number.isFinite(delta) || !Number.isFinite(step) || step <= 0) return 0;
  if (!signOfChange(delta)) return 0;
  const area = Math.min(1, Math.asinh(Math.abs(delta)) / Math.asinh(SATURATION));
  return step * .82 * Math.sqrt(area);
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

export function hitCell(cells, x, y, step) {
  let best=null, distance=Infinity;
  for (const c of cells) {const dx=Math.abs(c.x-x),dy=Math.abs(c.y-y);if(dx<=step/2 && dy<=step/2 && dx*dx+dy*dy<distance){best=c;distance=dx*dx+dy*dy;}}
  return best;
}
