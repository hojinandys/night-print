import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { summarizeArea, describeArea, verifiedContexts, requestedPlaceStory, cellHistory, caseScene, caseReading, guidedContrast } from '../dist/read-study-story.mjs';
import { PLACE_STORIES } from '../dist/place-stories.mjs';

const observed = cells => ({ baseline: 2015, year: 2023, cells });
const cell = (id, from, to, area, part = area) => ({ id, from, to, delta: to - from, area_m2: area,
  districts: [{ id: 'd', area_m2: part }, { id: 'other', area_m2: area - part }] });
const manifest = { years: [...PLACE_STORIES[0].basis.years], units: 'nW/cm²/sr', source: { doi: '10.5258/SOTON/WP00772' },
  regions: PLACE_STORIES.map(story => ({ id: story.region })),
  experience: { files: PLACE_STORIES.map(story => ({ region: story.region, sha256: story.basis.interactionHash })) } };
const storyGrid = story => ({ region: story.region, years: [...story.basis.years],
  source: { series_sha256: story.observation.sourceHash, interaction_sha256: story.basis.interactionHash },
  grid: { cell_m: 500 }, coordinates: { source_crs: 'EPSG:32652', utm_origin: [...story.location.utm], utm_to_world_scale: .001 },
  cells: [{ id: 1, x: 0, y: 0, area_m2: 250000, districts: [{ id: 'inside', area_m2: 250000 }] },
    { id: 2, x: 20, y: 20, area_m2: 250000, districts: [{ id: 'outside', area_m2: 250000 }] }] });

test('district observation uses intersection area rather than whole-cell counts', () => {
  const input = observed([cell(1, 20, 30, 1000, 100), cell(2, 20, 10, 1000, 900)]);
  const city = summarizeArea(input), district = summarizeArea(input, 'd');
  assert.equal(city.fractions.gain, .5);
  assert.equal(district.fractions.gain, .1);
  assert.equal(district.fractions.loss, .9);
  assert.equal(district.meanDelta, -8);
  assert.equal(district.areas.total, 1000);
  assert.equal(district.cellCount, 2);
});

test('valid zero and threshold endpoints remain neutral; invalid values never become zero', () => {
  const result = summarizeArea(observed([cell(1, 0, 0, 100), cell(2, 1, 1.5, 100), cell(3, 1, .5, 100)]));
  assert.equal(result.fractions.neutral, 1);
  assert.equal(result.meanDelta, 0);
  assert.equal(summarizeArea(observed([])), null);
  assert.equal(summarizeArea(observed([cell(1, 2, NaN, 100)])), null);
  assert.equal(summarizeArea(observed([cell(1, 2, 4, 100, 200)]), 'd'), null);
  assert.equal(summarizeArea(observed([cell(1, 2, 4, 100)]), 'absent'), null);
});

test('the sentence keeps mixed directions visible even when the mean rises', () => {
  const summary = summarizeArea(observed([cell(1, 10, 20, 600), cell(2, 10, 8, 400)]));
  const text = describeArea(summary, { name: '선택 지역' });
  assert.match(text.title, /평균은 밝아졌지만/);
  assert.match(text.title, /어두워진 자리/);
  assert.match(text.body, /60\.0%/);
  assert.match(text.body, /40\.0%/);
  assert.match(text.note, /공통 관측 면적/);
});

test('similar-area wording uses actual area fractions and a bounded difference', () => {
  const make = (gain, loss, neutral, meanDelta) => ({ fractions: { gain, loss, neutral }, meanDelta, baseline: 2015, year: 2023 });
  assert.match(describeArea(make(.52, .435, .045, 1.68)).readingText, /면적이 비슷하게/);
  assert.match(describeArea(make(.52, .435, .045, 1.68)).readingText, /평균이 높아져도/);
  assert.doesNotMatch(describeArea(make(.56, .36, .08, 1.68)).readingText, /면적이 비슷하게/);
  assert.doesNotMatch(describeArea(make(.65, .025, .325, 1.1)).readingText, /절반 이상은|면적이 비슷하게/);
  assert.match(describeArea(make(.65, .025, .325, 1.1)).readingText, /변화가 작은 자리도 함께/);
});

test('reading text distinguishes area majority from weighted mean and avoids imaginary signs', () => {
  const make = (gain, loss, neutral, meanDelta) => ({ fractions: { gain, loss, neutral }, meanDelta, baseline: 2015, year: 2023 });
  assert.match(describeArea(make(.7, .3, 0, -2)).readingText, /면적이 더 넓지만, 전체 평균은 낮아/);
  assert.match(describeArea(make(.3, .7, 0, 2)).readingText, /면적이 더 넓지만, 전체 평균은 높아/);
  assert.doesNotMatch(describeArea(make(.7, .3, 0, 0)).readingText, /평균의 상승/);
  assert.match(describeArea(make(0, 0, 1, 0)).readingText, /증가하거나 감소한 자리는 없습니다/);
  assert.doesNotMatch(describeArea(make(.3, 0, .7, .7)).readingText, /푸른/);
});

test('baseline reading explains zero differences without claiming absence of light', () => {
  const summary = summarizeArea({ ...observed([cell(1, 20, 20, 100)]), year: 2015 });
  const text = describeArea(summary);
  assert.match(text.title, /출발점/);
  assert.match(text.note, /밝기 자체가 0이라는 뜻은 아닙니다/);
  assert.equal(describeArea(null), null);
});

test('context appears only for matching reviewed source and latest observed year', () => {
  for (const story of PLACE_STORIES) {
    const grid = storyGrid(story);
    const context = verifiedContexts(manifest, grid, 2023);
    assert.equal(context.length, 1);
    assert.equal(context[0].id, story.id);
    assert.equal(context[0].period, `${story.fromYear}–${story.toYear} · 별도 장소 범위의 관측`);
    assert.equal(context[0].observation.delta, context[0].observation.to - context[0].observation.from);
    assert.deepEqual(verifiedContexts(manifest, grid, 2022), []);
    assert.match(context[0].href, /#place-story-panel$/);
  }
});

test('future, monthly, mismatched data and masks do not inherit reviewed stories', () => {
  const grid = storyGrid(PLACE_STORIES[0]);
  assert.deepEqual(verifiedContexts({ ...manifest, period: { kind: 'monthly_same_month' } }, grid, 2023), []);
  assert.deepEqual(verifiedContexts({ ...manifest, years: [...manifest.years, 2024] }, grid, 2024), []);
  for (const key of ['series_sha256', 'interaction_sha256']) {
    assert.deepEqual(verifiedContexts(manifest, { ...grid, source: { ...grid.source, [key]: 'changed' } }, 2023), []);
  }
});

test('a district gets context only when its observed cells intersect the case footprint', () => {
  const grid = storyGrid(PLACE_STORIES[0]);
  assert.equal(verifiedContexts(manifest, grid, 2023, 'inside').length, 1);
  assert.deepEqual(verifiedContexts(manifest, grid, 2023, 'outside'), []);
  assert.deepEqual(verifiedContexts(manifest, grid, 2023, 'absent'), []);
});

test('story URL cannot activate an unknown, conflicting, monthly or retired case', () => {
  const story = PLACE_STORIES[0], query = `?region=${story.region}&story=${story.id}`;
  assert.equal(requestedPlaceStory(manifest, query)?.id, story.id);
  assert.equal(requestedPlaceStory(manifest, `?story=${story.id}`)?.id, story.id);
  assert.equal(requestedPlaceStory(manifest, `?region=busan&story=${story.id}`), null);
  assert.equal(requestedPlaceStory(manifest, '?story=unknown'), null);
  assert.equal(requestedPlaceStory(manifest, ''), null);
  assert.equal(requestedPlaceStory({ ...manifest, period: { kind: 'monthly_same_month' } }, query), null);
  assert.equal(requestedPlaceStory({ ...manifest, years: [...manifest.years, 2024] }, query), null);
});

test('history contains actual observation years and keeps valid zero', () => {
  const grid = { years: [2015, 2018, 2023], cells: [{ id: 4, values: [0, 5, 2] }] };
  assert.deepEqual(cellHistory(grid, 4), [{ year: 2015, value: 0, delta: 0 }, { year: 2018, value: 5, delta: 5 }, { year: 2023, value: 2, delta: 2 }]);
  assert.deepEqual(cellHistory(grid, 3), []);
  assert.deepEqual(cellHistory({ ...grid, cells: [{ id: 4, values: [0, NaN, 2] }] }, 4), []);
});

test('returned context objects do not expose arrays that can mutate curated records', () => {
  const story = PLACE_STORIES[0], before = JSON.stringify(story);
  const context = verifiedContexts(manifest, storyGrid(story), 2023)[0];
  context.sources[0].title = 'changed'; context.bounds[0] = 999;
  assert.equal(JSON.stringify(story), before);
});

test('records deep link activates the vetted scene and scrolls to its story', () => {
  const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('  function openRequestedPlaceStory(');
  const end = source.indexOf('  function configureEdition(', start);
  assert.ok(start >= 0 && end > start);
  const selected = [], scrolled = [];
  const context = vm.createContext({ requestedPlaceStory,
    selectPlaceStory: id => selected.push(id), $: id => ({ scrollIntoView: () => scrolled.push(id) }) });
  vm.runInContext(source.slice(start, end), context);
  assert.equal(context.openRequestedPlaceStory(manifest, { search: '?region=seoul&story=seoul-residential' }), true);
  assert.deepEqual(selected, ['seoul-residential']);
  assert.deepEqual(scrolled, ['place-story-panel']);
  assert.equal(context.openRequestedPlaceStory(manifest, { search: '?story=unknown' }), false);
  assert.equal(selected.length, 1);
});


test('in-map case keeps the reviewed fixed footprint and its actual comparison period', () => {
  for (const story of PLACE_STORIES) {
    const scene = caseScene(manifest, storyGrid(story), story.id);
    assert.equal(scene.baseline, story.fromYear);
    assert.equal(scene.year, story.toYear);
    assert.deepEqual(scene.years, manifest.years.filter(y => y >= story.fromYear && y <= story.toYear));
    assert.equal(scene.scope.areaKm2, story.observation.areaKm2);
    assert.equal(scene.scope.cellCount, story.observation.cellCount);
    assert.equal(scene.scope.coveragePct, story.observation.coveragePct);
    assert.equal(scene.scope.units, story.observation.units);
    assert.match(scene.geometryNote, /공식 사업 경계가 아닙니다/);
    const start = caseReading(scene, scene.baseline), end = caseReading(scene, scene.year);
    assert.equal(start.delta, 0);
    assert.equal(end.from, scene.observation.from);
    assert.equal(end.to, scene.observation.to);
    assert.equal(end.delta, scene.observation.delta);
    assert.equal(caseReading(scene, 2017.5), null);
    assert.equal(caseReading(scene, 2024), null);
    if (scene.baseline > 2015) assert.equal(caseReading(scene, 2015), null);
  }
});

test('in-map cases cannot bypass source checks or manufacture an unavailable case', () => {
  const grid = storyGrid(PLACE_STORIES[0]);
  assert.equal(caseScene(manifest, grid, 'unknown'), null);
  assert.equal(caseScene({ ...manifest, period: { kind: 'monthly_same_month' } }, grid, PLACE_STORIES[0].id), null);
  assert.equal(caseScene(manifest, { ...grid, source: { ...grid.source, series_sha256: 'different' } }, PLACE_STORIES[0].id), null);
  assert.equal(caseReading(null, 2019), null);
});

test('Jeju map narrative stops at its actual 2018 arrival and preserves the longer records story', () => {
  const story = PLACE_STORIES.find(item => item.id === 'jeju-tourism');
  const before = JSON.stringify(story), scene = caseScene(manifest, storyGrid(story), story.id);
  assert.deepEqual(scene.years, [2016, 2017, 2018]);
  assert.equal(scene.baseline, 2016);
  assert.equal(scene.year, 2018);
  const arrival = caseReading(scene, scene.year);
  assert.equal(arrival.from, 2.00150192);
  assert.equal(arrival.to, 34.1050627);
  assert.ok(Math.abs(arrival.delta - 32.10356078) < 1e-10);
  assert.ok(caseReading(scene, 2017).to > arrival.from);
  assert.ok(arrival.to > caseReading(scene, 2017).to);
  assert.equal(caseReading(scene, 2019), null);
  assert.match(scene.title, /개장하던 시기/);
  assert.match(scene.interpretation, /2016년부터 2018년까지/);
  assert.match(scene.interpretation, /2017–2018년/);
  assert.doesNotMatch([scene.title, scene.interpretation, scene.question, scene.limits].join(' '), /정점|반등|계속 커질|이후 감소|개장 뒤|2019|2020|2021|2022|2023/);
  assert.match(scene.limits, /자연 상태가 아니다/);
  assert.match(scene.limits, /특정 시설의 효과.*해석할 수 없다/);
  assert.equal(scene.fact, story.event.fact);
  assert.deepEqual(scene.sources, story.event.sources);
  assert.notEqual(scene.title, story.title);
  assert.match(story.interpretation, /2018년 정점 이후/);
  assert.equal(JSON.stringify(story), before);
});

test('case histories use an explicitly chosen actual baseline without mutating observed values', () => {
  const grid = { years: [2015, 2017, 2019], cells: [{ id: 1, values: [50, 53, 46] }] };
  const before = structuredClone(grid);
  assert.deepEqual(cellHistory(grid, 1, 2017), [
    { year: 2015, value: 50, delta: -3 }, { year: 2017, value: 53, delta: 0 }, { year: 2019, value: 46, delta: -7 }]);
  assert.deepEqual(cellHistory(grid, 1, 2018), []);
  assert.deepEqual(grid, before);
});

function contrastFixture() {
  const make = (id, delta, area = 100, district = 'a', part = area) => ({
    id, x: id, y: -id, from: 100, to: 100 + delta, delta, area_m2: area,
    districts: [{ id: district, area_m2: part }],
  });
  return { grid: { years: [2015, 2023], districts: [{ id: 'a', name: '함께구' }, { id: 'b', name: '한쪽구' }] },
    observed: { baseline: 2015, year: 2023, cells: [
      make(1, 1), make(2, 3, 300), make(3, 80),
      make(4, -1), make(5, -4, 300), make(6, -80),
      make(7, 9, 900, 'b'), make(8, -1, 100, 'b'),
    ] } };
}

test('guided contrast selects mixed area and area-weighted middle observations, not extreme changes', () => {
  const { grid, observed } = contrastFixture(), guide = guidedContrast(grid, observed);
  assert.equal(guide.districtId, 'a');
  assert.equal(guide.gain.id, 2); assert.equal(guide.loss.id, 5);
  assert.equal(guide.gain.delta, 3); assert.equal(guide.loss.delta, -4);
  assert.equal(guide.summary.fractions.gain, .5); assert.equal(guide.summary.fractions.loss, .5);
  assert.equal(guide.gain.from, 100); assert.equal(guide.loss.to, 96);
  assert.match(guide.rationale, /중앙값/);
  assert.equal(guidedContrast(grid, observed, 'b').districtId, 'b');
  assert.equal(guidedContrast(grid, observed, 'unknown'), null);
  assert.equal(guidedContrast(grid, { ...observed, year: 2015 }), null);
});

test('contrast guide remains reproducible if cells or districts are reordered', () => {
  const { grid, observed } = contrastFixture(), before = structuredClone({ grid, observed });
  const first = guidedContrast(grid, observed);
  const reversed = guidedContrast({ ...grid, districts: [...grid.districts].reverse() },
    { ...observed, cells: [...observed.cells].reverse() });
  assert.equal(reversed.districtId, first.districtId);
  assert.equal(reversed.gain.id, first.gain.id); assert.equal(reversed.loss.id, first.loss.id);
  assert.deepEqual({ grid, observed }, before);
});

test('guide avoids a border-only observation when a predominant district cell exists', () => {
  const { grid, observed } = contrastFixture();
  observed.cells.push({ id: 9, x: 9, y: 9, from: 100, to: 102, delta: 2,
    area_m2: 10000, districts: [{ id: 'a', area_m2: 1000 }] });
  const guide = guidedContrast(grid, observed, 'a');
  assert.notEqual(guide.gain.id, 9);
  assert.equal(guidedContrast(grid, { ...observed, cells: observed.cells.filter(c => c.delta >= 0) }), null);
});

test('case objects and readings do not expose mutable source series or coverage', () => {
  const story = PLACE_STORIES[0], before = JSON.stringify(story);
  const scene = caseScene(manifest, storyGrid(story), story.id);
  const reading = caseReading(scene, scene.year);
  scene.series[0].mean = 999; scene.scope.areaKm2 = 999; reading.scope.areaKm2 = 1000;
  assert.equal(JSON.stringify(story), before);
});
