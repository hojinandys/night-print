const finite = value => typeof value === 'number' && Number.isFinite(value);
const idOf = value => typeof value === 'string' && value.trim() ? value.trim() :
  Number.isSafeInteger(value) ? String(value) : null;
const EDGE_TOLERANCE = 1e-9;

// -1 invalid, 0 outside, 1 inside, 2 on a boundary. Published rings are closed;
// never repair an invalid/open ring by inventing a segment or dropping a point.
function ringLocation(ring, x, y) {
  if (!Array.isArray(ring) || ring.length < 4 || ring.some(point => !Array.isArray(point) || point.length !== 2 || !point.every(finite))) return -1;
  const first = ring[0], last = ring.at(-1);
  if (first[0] !== last[0] || first[1] !== last[1]) return -1;
  let twiceArea = 0;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1], b = ring[i];
    twiceArea += (a[0] - first[0]) * (b[1] - first[1]) - (b[0] - first[0]) * (a[1] - first[1]);
  }
  if (!finite(twiceArea) || twiceArea === 0) return -1;
  let inside = false, boundary = false;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i], dx = bx - ax, dy = by - ay;
    const length = Math.hypot(dx, dy), cross = dx * (y - ay) - dy * (x - ax);
    if (!finite(length) || !finite(cross)) return -1;
    if (x >= Math.min(ax, bx) - EDGE_TOLERANCE && x <= Math.max(ax, bx) + EDGE_TOLERANCE &&
        y >= Math.min(ay, by) - EDGE_TOLERANCE && y <= Math.max(ay, by) + EDGE_TOLERANCE &&
        (length === 0 ? Math.hypot(x - ax, y - ay) <= EDGE_TOLERANCE : Math.abs(cross) <= EDGE_TOLERANCE * length)) boundary = true;
    if ((ay > y) !== (by > y)) {
      const crossing = ax + dx * ((y - ay) / dy);
      if (!finite(crossing)) return -1;
      if (x < crossing) inside = !inside;
    }
  }
  return boundary ? 2 : inside ? 1 : 0;
}

function polygonCovers(polygon, x, y) {
  const outside = ringLocation(polygon?.outer, x, y);
  if (outside <= 0 || (polygon.holes !== undefined && !Array.isArray(polygon.holes))) return false;
  let inHole = false;
  for (const hole of polygon.holes || []) {
    const location = ringLocation(hole, x, y);
    // A broken hole must never be treated as filled administrative land.
    if (location < 0) return false;
    if (location === 1) inHole = true;
  }
  return !inHole;
}

/**
 * Identify a district from the published administrative polygons in original
 * relief world XY; north remains +Y. Hole INTERIORS are excluded, while outer
 * and hole boundary edges are selectable (polygon coverage semantics).
 * Shared edges or overlaps choose the smallest string ID, independent of order.
 * The tiny fixed edge tolerance is numerical only, not a geographic buffer.
 * This returns identity only: no nearest district, elevation, radiance, missing
 * observation replacement or invented 500 m sample. Caller converts its ray hit
 * to original world XY and decides whether to allow clicks on unobserved areas.
 */
export function districtAtPoint(interaction, x, y) {
  if (!finite(x) || !finite(y) || interaction?.coordinates?.system !== 'original_relief_world_xy' ||
      (interaction.coordinates.north !== undefined && interaction.coordinates.north !== '+Y') ||
      !Array.isArray(interaction.districts)) return null;
  const counts = new Map();
  for (const district of interaction.districts) {
    const id = idOf(district?.id);
    if (id !== null) counts.set(id, (counts.get(id) || 0) + 1);
  }
  let selected = null;
  for (const district of interaction.districts) {
    const id = idOf(district?.id);
    if (id === null || counts.get(id) !== 1 || typeof district.name !== 'string' || !district.name.trim() || !Array.isArray(district.polygons)) continue;
    if ((!selected || id < selected.id) && district.polygons.some(polygon => polygonCovers(polygon, x, y))) selected = { id, name: district.name };
  }
  return selected;
}
