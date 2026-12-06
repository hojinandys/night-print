import { signOfChange } from './read-study-model.mjs?v=abfcac43f4d1';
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
export function cellHistory(grid, cellId) {
  const cell = grid?.cells?.find(item => item.id === cellId);
  if (!cell || !Array.isArray(grid.years) || !Array.isArray(cell.values) ||
      cell.values.length !== grid.years.length || !cell.values.every(finite)) return [];
  return grid.years.map((year, index) => ({ year, value: cell.values[index], delta: cell.values[index] - cell.values[0] }));
}
