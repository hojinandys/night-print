import { signOfChange } from './read-study-model.mjs?v=15bba76f865b';
import { eligiblePlaceStories, observationSummary, projectPlace } from './place-stories.mjs?v=8a5b4c065740';

const finite = value => typeof value === 'number' && Number.isFinite(value);

/** Observed area, not cell count or the full administrative land area. */
export function summarizeArea(observation, districtId = null) {
  if (!Array.isArray(observation?.cells)) return null;
  const areas = { gain: 0, loss: 0, neutral: 0, total: 0 };
  let weightedDelta = 0, cellCount = 0;
  for (const cell of observation.cells) {
    let area = cell.area_m2;
    if (districtId !== null) {
      const parts = cell.districts?.filter(part => String(part.id) === String(districtId)) || [];
      if (!parts.length) continue;
      if (parts.length !== 1) return null;
      area = parts[0].area_m2;
      if (!finite(area) || area < 0 || area > cell.area_m2 + 1e-6) return null;
      if (area === 0) continue;
    }
    if (!finite(area) || area <= 0 || ![cell.from, cell.to, cell.delta].every(finite) ||
        cell.from < 0 || cell.to < 0 || cell.delta !== cell.to - cell.from) return null;
    const sign = signOfChange(cell.delta);
    areas[sign > 0 ? 'gain' : sign < 0 ? 'loss' : 'neutral'] += area;
    areas.total += area;
    weightedDelta += cell.delta * area;
    cellCount++;
  }
  if (areas.total <= 0) return null;
  const fractions = Object.fromEntries(['gain', 'loss', 'neutral'].map(key => [key, areas[key] / areas.total]));
  return { areas, fractions, meanDelta: weightedDelta / areas.total, cellCount,
    baseline: observation.baseline, year: observation.year };
}

/** A statement about observed distribution, never a claim about its cause. */
export function describeArea(summary, { baseline = summary?.baseline, year = summary?.year, name = '이 지역' } = {}) {
  if (!summary?.fractions || ![summary.meanDelta, ...Object.values(summary.fractions)].every(finite)) return null;
  const { gain, loss, neutral } = summary.fractions;
  if (![gain, loss, neutral].every(value => finite(value) && value >= 0 && value <= 1)) return null;
  if (baseline === year) return { title: '모든 변화의 출발점입니다.',
    body: `${name}의 첫 관측을 기준으로 삼았습니다. 같은 관측끼리의 차이는 0입니다. 다음 시점에서 같은 자리가 어떻게 달라지는지 살펴보세요.`,
    readingText: '같은 관측끼리의 차이는 0입니다. 다음 시점을 고르면 같은 자리가 어떻게 달라졌는지 살펴볼 수 있습니다.',
    note: '기준 시점과의 차이 · 밝기 자체가 0이라는 뜻은 아닙니다.' };
  let title;
  const meanSign = signOfChange(summary.meanDelta);
  if (neutral >= .7) title = '변화가 작은 자리가 넓게 남아 있습니다.';
  else if (gain >= .2 && loss >= .2) title = meanSign > 0 ? '평균은 밝아졌지만,\n어두워진 자리도 넓습니다.' : meanSign < 0 ? '평균은 어두워졌지만,\n밝아진 자리도 남아 있습니다.' : '평균 차이가 작아도,\n서로 다른 변화가 있습니다.';
  else if (gain >= loss && gain >= neutral) title = '밝아진 자리가 더 넓게 나타납니다.';
  else if (loss >= gain && loss >= neutral) title = '어두워진 자리가 더 넓게 나타납니다.';
  else title = '작은 변화 사이에,\n서로 다른 방향이 드러납니다.';
  // Language thresholds describe observed area only. "Similar" means that
  // both directions occupy at least 20%, within ten percentage points.
  // Neither these thresholds nor the neutral display rule test significance.
  let readingText;
  if (neutral >= .5) {
    readingText = '공통 관측 면적의 절반 이상은 두 시점의 차이가 ±0.5 이내입니다. ' +
      (gain > 0 && loss > 0 ? '금빛과 푸른빛으로 표시된 자리에서는 서로 다른 방향의 변화가 남아 있습니다.' :
        gain > 0 ? '그 사이에 금빛으로 표시된 자리는 이 기준을 넘어 밝아진 곳입니다.' :
          loss > 0 ? '그 사이에 푸른빛으로 표시된 자리는 이 기준을 넘어 어두워진 곳입니다.' :
            '이 표시 기준을 넘어 증가하거나 감소한 자리는 없습니다.');
  } else if (gain >= .2 && loss >= .2 && Math.abs(gain - loss) <= .1 + 1e-9) {
    readingText = '밝아진 면적과 어두워진 면적이 비슷하게 남아 있습니다. ' +
      (meanSign > 0 ? '전체 평균이 높아져도, 그 안의 감소한 자리는 사라지지 않습니다.' :
        meanSign < 0 ? '전체 평균이 낮아져도, 그 안의 증가한 자리는 사라지지 않습니다.' :
          '서로 다른 방향의 변화를 평균 하나로 합치면 그 차이가 희미해집니다.');
  } else if (gain > loss && meanSign < 0) {
    readingText = '밝아진 면적이 더 넓지만, 전체 평균은 낮아졌습니다. 감소한 곳의 변화량이 얼마나 큰지 함께 살펴볼 필요가 있습니다.';
  } else if (loss > gain && meanSign > 0) {
    readingText = '어두워진 면적이 더 넓지만, 전체 평균은 높아졌습니다. 증가한 곳의 변화량이 얼마나 큰지 함께 살펴볼 필요가 있습니다.';
  } else if (gain > loss) {
    readingText = '밝아진 면적이 어두워진 면적보다 넓습니다. ' +
      (neutral >= .25 ? '변화가 작은 자리도 함께 남아 있어, 밝아지는 흐름이 지역 전체에 똑같이 나타나지는 않습니다.' :
        loss > 0 ? (meanSign > 0 ? '그 사이에 남은 푸른 표식을 보면, 평균의 상승과 다른 방향으로 변한 자리를 찾을 수 있습니다.' : '그 사이에 남은 푸른 표식은 밝아진 자리들과 반대 방향으로 변한 곳입니다.') :
          '표식의 크기를 따라가면 밝아진 정도가 같은지, 어느 곳의 변화가 더 큰지 볼 수 있습니다.');
  } else if (loss > gain) {
    readingText = '어두워진 면적이 밝아진 면적보다 넓습니다. ' +
      (neutral >= .25 ? '변화가 작은 자리도 함께 남아 있어, 어두워지는 흐름이 지역 전체에 똑같이 나타나지는 않습니다.' :
        gain > 0 ? (meanSign < 0 ? '그 사이에 남은 금빛 표식을 보면, 평균의 하락과 다른 방향으로 변한 자리를 찾을 수 있습니다.' : '그 사이에 남은 금빛 표식은 어두워진 자리들과 반대 방향으로 변한 곳입니다.') :
          '표식의 크기를 따라가면 어두워진 정도가 같은지, 어느 곳의 변화가 더 큰지 볼 수 있습니다.');
  } else {
    readingText = '밝아진 면적과 어두워진 면적의 비중이 같습니다. 표식의 크기는 각 자리에서 변한 빛의 양이 같지는 않을 수 있음을 보여 줍니다.';
  }
  const percent = value => (value * 100).toFixed(1);
  return { title, readingText,
    body: `${name}의 공통 관측 면적에서 밝아진 자리는 ${percent(gain)}%, 어두워진 자리는 ${percent(loss)}%입니다. 변화가 작은 자리는 ${percent(neutral)}%입니다.`,
    note: '행정구역 전체 면적이 아닌 공통 관측 면적 기준 · ±0.5 이내는 작은 변화로 표시' };
}

/**
 * Reviewed local context appears only on the reviewed edition's last year.
 * Historical playback never acquires facts or interpretations from its future.
 * Its own comparison period remains explicit; it is not a district mean.
 */
export function verifiedContexts(manifest, grid, year, districtId = null) {
  if (!grid || year !== manifest?.years?.at(-1) || year !== grid.years?.at(-1) ||
      JSON.stringify(grid.years) !== JSON.stringify(manifest.years) ||
      !Array.isArray(grid.cells)) return [];
  return eligiblePlaceStories(manifest).filter(story => story.region === grid.region &&
    story.observation.sourceHash === grid.source?.series_sha256 &&
    story.basis.interactionHash === grid.source?.interaction_sha256).flatMap(story => {
      const projected = projectPlace(story, grid);
      const observed = observationSummary(story);
      if (!projected || !observed) return [];
      if (districtId !== null) {
        const [x0, y0, x1, y1] = projected.bounds;
        const half = grid.grid.cell_m * grid.coordinates.utm_to_world_scale / 2;
        const touches = grid.cells.some(cell => cell.x + half > x0 + 1e-8 && cell.x - half < x1 - 1e-8 &&
          cell.y + half > y0 + 1e-8 && cell.y - half < y1 - 1e-8 &&
          cell.districts?.some(part => String(part.id) === String(districtId) && part.area_m2 > 0));
        if (!touches) return [];
      }
      return [{ id: story.id, title: story.title, label: story.location.label,
        fromYear: story.fromYear, toYear: story.toYear,
        period: `${story.fromYear}–${story.toYear} · 별도 장소 범위의 관측`,
        observation: { from: observed.from, to: observed.to, delta: observed.change },
        scope: { label: story.observation.scopeLabel, areaKm2: story.observation.areaKm2,
          coveragePct: story.observation.coveragePct, commonCoveragePct: story.observation.commonCoveragePct,
          squareAreaKm2: story.observation.squareAreaKm2, cellCount: story.observation.cellCount,
          units: story.observation.units, mask: story.observation.mask },
        series: story.observation.series.map(item => ({ year: item.year, mean: item.mean })),
        fact: story.event.fact, eventDate: story.event.date,
        interpretation: story.interpretation, question: story.question, limits: story.limits,
        sources: story.event.sources.map(source => ({ ...source })),
        href: `./records.html?region=${encodeURIComponent(story.region)}&story=${encodeURIComponent(story.id)}#place-story-panel`,
        point: [...projected.point], bounds: [...projected.bounds] }];
    });
}

/** Only a reviewed story ID can select a historical pair on the records page. */
export function requestedPlaceStory(manifest, search = '') {
  const params = new URLSearchParams(search);
  const id = params.get('story'), region = params.get('region');
  if (!id) return null;
  return eligiblePlaceStories(manifest).find(story => story.id === id && (!region || region === story.region)) || null;
}

/** Actual observation endpoints for a small history trace; no invented years. */
export function cellHistory(grid, cellId, baseline = grid?.years?.[0]) {
  const cell = grid?.cells?.find(item => item.id === cellId);
  const baselineIndex = grid?.years?.indexOf(baseline) ?? -1;
  if (!cell || baselineIndex < 0 || !Array.isArray(grid.years) || !Array.isArray(cell.values) ||
      cell.values.length !== grid.years.length || !cell.values.every(finite)) return [];
  return grid.years.map((year, index) => ({ year, value: cell.values[index], delta: cell.values[index] - cell.values[baselineIndex] }));
}


/** A vetted case changes the comparison period, never the observation grid.
 * Case summaries stay on the separately reviewed fixed footprint. They are
 * deliberately not recomputed by counting every cell touched by its outline.
 */
export function caseScene(manifest, grid, id) {
  const context = verifiedContexts(manifest, grid, manifest?.years?.at(-1)).find(item => item.id === id);
  if (!context || !grid.years.includes(context.fromYear) || !grid.years.includes(context.toYear) ||
      context.fromYear >= context.toYear || !context.series.every(item =>
        Number.isSafeInteger(item.year) && finite(item.mean) && item.mean >= 0)) return null;
  // The records page follows this case beyond 2018. This map scene stops at
  // the reviewed opening comparison, so its narrative must stop there too.
  const narrative = context.id === 'jeju-tourism' ? {
    title: '개장하던 시기, 빛은 어떻게 달라졌을까',
    interpretation: '공사 중이던 2016년부터 2018년까지, 같은 주변 관측 범위의 빛은 높아졌다. 2017–2018년의 단계별 개장 기록과 시기가 겹친다. 빛의 변화와 개장 기록을 나란히 놓고, 이 장소가 어떻게 쓰이기 시작했는지 살펴본다.',
    question: '빛이 늘었다는 관측과 시설이 문을 열었다는 기록은, 이 장소를 서로 어떻게 다르게 보여 줄까?',
    limits: '2016년은 이미 공사 중이며 개발 이전의 자연 상태가 아니다. 초기 값이 작아 증가율이 크게 보인다. 호텔·도로·주차장 등이 함께 관측되므로, 밝기 증가를 특정 시설의 효과나 방문객·매출 증가로 해석할 수 없다. 이 지도 장면은 2016–2018년만 비교한다.'
  } : {};
  return { ...context, ...narrative, baseline: context.fromYear, year: context.toYear,
    years: grid.years.filter(year => year >= context.fromYear && year <= context.toYear),
    geometryNote: '사각형은 고정 1.5 × 1.5km의 주변 관측 범위이며 공식 사업 경계가 아닙니다.',
    scopeNote: '사례 수치는 사각형 안에서 검토한 공통 관측의 면적 가중 평균입니다. 도시·행정구역 전체 평균이 아닙니다.' };
}

/** An actual case endpoint only; no interpolated numbers or inferred years. */
export function caseReading(scene, year) {
  if (!scene?.years?.includes(year)) return null;
  const from = scene.series?.find(item => item.year === scene.baseline)?.mean;
  const to = scene.series?.find(item => item.year === year)?.mean;
  if (![from, to].every(finite) || from < 0 || to < 0) return null;
  return { baseline: scene.baseline, year, from, to, delta: to - from,
    percent: from > 0 ? (to - from) / from * 100 : null,
    scope: { ...scene.scope } };
}

const stableId = value => String(value);
function representativeCell(cells, districtId, sign) {
  const candidates = cells.flatMap(cell => {
    const area = cell.districts?.find(part => String(part.id) === districtId)?.area_m2;
    return signOfChange(cell.delta) === sign && finite(area) && area > 0 &&
      [cell.x, cell.y, cell.from, cell.to, cell.delta].every(finite) ? [{ cell, area }] : [];
  });
  if (!candidates.length) return null;
  // Prefer cells whose observation belongs predominantly to this district.
  // Border cells are retained only if no predominant candidate exists.
  const interior = candidates.filter(item => item.area >= item.cell.area_m2 * .95);
  const pool = interior.length ? interior : candidates;
  pool.sort((a, b) => Math.abs(a.cell.delta) - Math.abs(b.cell.delta) ||
    stableId(a.cell.id).localeCompare(stableId(b.cell.id)));
  const total = pool.reduce((sum, item) => sum + item.area, 0);
  let accumulated = 0, median = pool.at(-1);
  for (const item of pool) { accumulated += item.area; if (accumulated >= total / 2) { median = item; break; } }
  const c = median.cell;
  return { id: c.id, x: c.x, y: c.y, from: c.from, to: c.to, delta: c.delta,
    sign, districtAreaM2: median.area };
}

/** A repeatable invitation to notice coexistence, not a ranking of change.
 * Select the district with the largest smaller-side area share, then choose
 * each sign's area-weighted median cell rather than a dramatic extreme.
 */
export function guidedContrast(grid, observed, districtId = null) {
  if (!Array.isArray(grid?.districts) || !Array.isArray(observed?.cells) ||
      observed.year === observed.baseline || !grid.years?.includes(observed.year) ||
      !grid.years?.includes(observed.baseline)) return null;
  const candidates = grid.districts.flatMap(district => {
    const id = String(district.id);
    if (districtId !== null && id !== String(districtId)) return [];
    const summary = summarizeArea(observed, id);
    if (!summary || summary.areas.gain <= 0 || summary.areas.loss <= 0) return [];
    const gain = representativeCell(observed.cells, id, 1), loss = representativeCell(observed.cells, id, -1);
    if (!gain || !loss) return [];
    return [{ districtId: id, districtName: district.name, summary, gain, loss,
      score: Math.min(summary.fractions.gain, summary.fractions.loss) }];
  });
  candidates.sort((a, b) => b.score - a.score || a.districtId.localeCompare(b.districtId));
  const found = candidates[0];
  if (!found) return null;
  const { score, ...result } = found;
  return { ...result, baseline: observed.baseline, year: observed.year,
    title: '같은 지역, 서로 다른 두 자리',
    body: `${found.districtName} 안에서도 기준보다 밝아진 자리와 어두워진 자리가 함께 있습니다. 두 표식을 살펴본 뒤 전체 도시로 돌아가 보세요.`,
    rationale: '증가·감소 면적이 함께 나타나는 지역을 먼저 고르고, 경계에 덜 걸친 셀을 우선해 각 방향의 면적 가중 중앙값에 해당하는 실제 셀을 선택했습니다. 최대·최소 변화 순위나 사건의 원인을 뜻하지 않습니다.' };
}
