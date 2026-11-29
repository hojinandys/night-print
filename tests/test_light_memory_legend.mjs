import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const start = source.indexOf('  function renderLegend() {');
assert.ok(start >= 0);
const finish = source.indexOf('  function renderHeading()', start);
const renderLegend = source.slice(start, finish);
function legend(overrides = {}) {
  const node = {};
  const context = vm.createContext({
    $: () => node,
    state: { mode: 'absolute', compare: false, region: 'seoul', ...overrides.state },
    viewerReady: true, webglUnavailable: false, rendererUnavailable: false,
    viewer: { regionId: 'seoul' }, observation: () => '연평균 관측값',
    ...Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== 'state')),
  });
  vm.runInContext(renderLegend + '\nrenderLegend();', context);
  return node.innerHTML;
}

test('a ready single brightness sculpture identifies the added thin traces without calling all gold historical', () => {
  const text = legend();
  assert.match(text, /얇은 덧선: 남은 빛의 흔적/);
  assert.match(text, /높이: 연평균 관측값/);
  assert.doesNotMatch(text, /금빛: 남은 흔적/);
});

test('overview, comparison, loading and fallback images retain their contour legend', () => {
  for (const options of [
    { state: { region: 'all' } }, { state: { compare: true } },
    { viewerReady: false }, { webglUnavailable: true }, { rendererUnavailable: true },
    { viewer: { regionId: 'busan' } },
  ]) {
    const text = legend(options);
    assert.match(text, /선: 같은 표시 높이/);
    assert.doesNotMatch(text, /남은 빛의 흔적/);
  }
});

test('signed change retains its baseline increase/decrease legend', () => {
  const text = legend({ state: { mode: 'change' } });
  assert.match(text, /금빛: 증가/);
  assert.match(text, /푸른빛: 감소/);
  assert.match(text, /높이: 기준 관측과의 차이/);
  assert.doesNotMatch(text, /덧선/);
});
