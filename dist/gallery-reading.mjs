const vector = value => Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));
const finite = value => typeof value === 'number' && Number.isFinite(value);

const districtId = value => typeof value === 'string' && value.trim() ? value.trim() :
  Number.isSafeInteger(value) ? String(value) : null;

function uniqueDistrictIds(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const id = districtId(entry?.id);
    if (id !== null) counts.set(id, (counts.get(id) || 0) + 1);
  }
  return counts;
}

/**
 * Read actual area-weighted district means for the two named observations.
 * `from` and `to` are observed mean radiances, not years or interpolated values.
 * The stored `change` / `percent_change` fields use the edition's first year;
 * they must not be reused for an adjacent pair. Missing/ambiguous records are
 * omitted. A zero starting mean has no defined relative percentage.
 */
export function districtReadings(region, fromYear, toYear) {
  if (!Array.isArray(region?.districts) || !Number.isSafeInteger(fromYear) || !Number.isSafeInteger(toYear)) return [];
  const ids = uniqueDistrictIds(region.districts), readings = [];
  for (const district of region.districts) {
    const id = districtId(district?.id);
    if (id === null || ids.get(id) !== 1 || typeof district.name !== 'string' || !district.name.trim() || !Array.isArray(district.series)) continue;
    const observations = new Map();
    let valid = true;
    for (const observation of district.series) {
      if (!Number.isSafeInteger(observation?.year) || observations.has(observation.year)) { valid = false; break; }
      observations.set(observation.year, observation.mean);
    }
    if (!valid || !observations.has(fromYear) || !observations.has(toYear)) continue;
    const from = observations.get(fromYear), to = observations.get(toYear);
    if (!finite(from) || !finite(to)) continue;
    const delta = to - from, percent = from === 0 ? null : delta / from * 100;
    if (!finite(delta) || (percent !== null && !finite(percent))) continue;
    readings.push({ id, name: district.name, from, to, delta, percent });
  }
  return readings;
}

/**
 * Largest positive and negative changes in MEAN RADIANCE, in that order.
 * This is a reading aid, not a significance test, cause or pixel-level claim.
 * Omit absent directions; exact ties use district ID order, independent of the
 * input order or locale. Copies keep callers from changing the input records.
 */
export function strongestDistricts(entries) {
  if (!Array.isArray(entries)) return [];
  const ids = uniqueDistrictIds(entries);
  let increase = null, decrease = null;
  for (const entry of entries) {
    const id = districtId(entry?.id);
    if (id === null || ids.get(id) !== 1 || typeof entry.name !== 'string' || !entry.name.trim() ||
        ![entry.from, entry.to, entry.delta].every(finite) || entry.delta !== entry.to - entry.from ||
        (entry.percent !== null && !finite(entry.percent))) continue;
    const value = { id, name: entry.name, from: entry.from, to: entry.to, delta: entry.delta, percent: entry.percent };
    if (value.delta > 0 && (!increase || value.delta > increase.delta || (value.delta === increase.delta && id < increase.id))) increase = value;
    if (value.delta < 0 && (!decrease || value.delta < decrease.delta || (value.delta === decrease.delta && id < decrease.id))) decrease = value;
  }
  return [increase, decrease].filter(Boolean);
}

/**
 * Select the real adjacent observation pair whose direction remains readable
 * while an observation is held. This returns the sequence-owned motion, never
 * interpolated measurements or a newly accumulated height. Treat it as read-only.
 * Validation is linear in vertex count; select once when the pair changes.
 */
export function adjacentReading(sequence, index, phase) {
  if (!sequence || !Number.isSafeInteger(sequence.count) || sequence.count <= 0 ||
      !Array.isArray(sequence.snapshots) || !Array.isArray(sequence.motions) ||
      sequence.motions.length !== sequence.snapshots.length - 1 ||
      !Number.isSafeInteger(index) || index < 0 || index >= sequence.snapshots.length) return null;
  if (!['transition', 'hold', 'complete'].includes(phase)) return null;
  const pair = phase === 'transition' ? index : index - 1;
  if (pair < 0 || pair >= sequence.motions.length) return null;
  const motion = sequence.motions[pair], count = sequence.count;
  if (motion?.compatible !== true || motion.count !== count ||
      motion.from !== sequence.snapshots[pair] || motion.to !== sequence.snapshots[pair + 1]) return null;
  const arrays = [motion.gain, motion.loss, motion.delta, motion.observed,
    motion.from?.z, motion.to?.z, motion.from?.observed, motion.to?.observed];
  if (arrays.some(array => !vector(array) || array.length !== count)) return null;
  for (let i = 0; i < count; i++) {
    const observed = motion.observed[i];
    if ((observed !== 0 && observed !== 1) || motion.from.observed[i] !== observed || motion.to.observed[i] !== observed) return null;
    const gain = motion.gain[i], loss = motion.loss[i], delta = motion.delta[i];
    if (![gain, loss, delta].every(finite) || gain < 0 || loss < 0 || (gain > 0 && loss > 0)) return null;
    if (!observed) {
      if (gain !== 0 || loss !== 0 || delta !== 0) return null;
      continue;
    }
    if (!finite(motion.from.z[i]) || !finite(motion.to.z[i])) return null;
    const actual = Math.fround(motion.to.z[i] - motion.from.z[i]);
    if (!finite(actual) || delta !== actual || gain !== Math.max(0, actual) || loss !== Math.max(0, -actual)) return null;
  }
  return motion;
}

const names = Object.freeze({
  seoul: Object.freeze(['강서구', '노원구', '강남구']),
  busan: Object.freeze(['사하구', '해운대구', '기장군']),
  jeju: Object.freeze(['제주시', '서귀포시']),
});

/**
 * A north-up reference drawing made only from the packet's original XY outline.
 * Every island/polyline remains separate; nothing is inferred as land or water.
 * District anchors identify geography, not local maxima or observation values.
 * x = originalX * scale + offsetX; y = offsetY - originalY * scale.
 * All returned objects/arrays are fresh; no source arrays are exposed or edited.
 */
export function locationGuide(base, anchors, regionId) {
  if (typeof regionId !== 'string' || !Object.hasOwn(names, regionId)) return null;
  const wanted = names[regionId], points = base?.outline_points, lengths = base?.outline_lengths;
  if (!wanted || !vector(points) || !vector(lengths) || !points.length || points.length % 2 || !lengths.length) return null;
  if (base.header?.region && base.header.region !== regionId) return null;
  let total = 0;
  for (const length of lengths) {
    if (!Number.isSafeInteger(length) || length < 2) return null;
    total += length;
    if (!Number.isSafeInteger(total) || total > points.length / 2) return null;
  }
  if (total !== points.length / 2) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i], y = points[i + 1];
    if (!finite(x) || !finite(y)) return null;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  const spanX = maxX - minX, spanY = maxY - minY;
  if (!finite(spanX) || !finite(spanY) || spanX <= 0 || spanY <= 0) return null;
  const width = 180, height = 140, padding = 8;
  const scale = Math.min((width - padding * 2) / spanX, (height - padding * 2) / spanY);
  const offsetX = (width - spanX * scale) / 2 - minX * scale;
  const offsetY = (height - spanY * scale) / 2 + maxY * scale;
  if (![scale, offsetX, offsetY].every(finite) || scale <= 0) return null;
  const map = (x, y) => [x * scale + offsetX, offsetY - y * scale];
  const format = value => String(Number(value.toFixed(4)));
  const commands = [];
  let start = 0;
  for (const length of lengths) {
    for (let j = 0; j < length; j++) {
      const i = (start + j) * 2, [x, y] = map(points[i], points[i + 1]);
      if (!finite(x) || !finite(y)) return null;
      commands.push(`${j === 0 ? 'M' : 'L'}${format(x)} ${format(y)}`);
    }
    const first = start * 2, last = (start + length - 1) * 2;
    // Close only a source line that is already closed: never invent a segment.
    if (points[first] === points[last] && points[first + 1] === points[last + 1]) commands.push('Z');
    start += length;
  }
  const selected = [];
  for (const name of wanted) {
    const anchor = Array.isArray(anchors) && anchors.find(item => item?.name === name &&
      (typeof item.id === 'string' || finite(item.id)) && String(item.id).length > 0 &&
      vector(item.xyz) && item.xyz.length === 3 && Array.from(item.xyz).every(finite) &&
      item.xyz[0] >= minX && item.xyz[0] <= maxX && item.xyz[1] >= minY && item.xyz[1] <= maxY);
    if (!anchor) continue;
    const xyz = Array.from(anchor.xyz), [x, y] = map(xyz[0], xyz[1]);
    selected.push({ id: String(anchor.id), name, label: selected.length + 1, xyz, x, y });
  }
  return { path: commands.join(' '), viewBox: '0 0 180 140', width, height, padding,
    bounds: { minX, minY, maxX, maxY }, scale, offsetX, offsetY, north: '+Y', anchors: selected };
}
