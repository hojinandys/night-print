import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const read = name => readFileSync(new URL(`../dist/${name}`, import.meta.url), 'utf8');
function appFunction(name) {
  const start = source.search(new RegExp(`^  (?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0);
  const next = source.slice(start + 1).search(/^  (?:async )?function /m);
  assert.ok(next >= 0);
  return source.slice(start, start + 1 + next);
}
const regions = ['seoul', 'busan', 'jeju'].map(id => ({ id }));
function routes(href, selected = 'busan') {
  const location = new URL(href);
  const context = vm.createContext({ URL, URLSearchParams, window: { location }, state: { region: selected, data: { regions } } });
  vm.runInContext(appFunction('recordsEditionHref') + appFunction('initialRegion'), context);
  return context;
}

test('annual and monthly edition choices stay in records and retain the selected region', () => {
  const annual = routes('https://example.test/night-print/records.html?region=busan');
  assert.equal(annual.recordsEditionHref('./'), 'https://example.test/night-print/records.html?region=busan');
  assert.equal(annual.recordsEditionHref('./recent/'), 'https://example.test/night-print/recent/records.html?region=busan');
  const recent = routes('https://example.test/night-print/recent/records.html', 'jeju');
  assert.equal(recent.recordsEditionHref('../'), 'https://example.test/night-print/records.html?region=jeju');
  assert.equal(recent.recordsEditionHref('./index.html'), 'https://example.test/night-print/recent/records.html?region=jeju');
});

test('record links preserve external destinations and never propagate an unknown region', () => {
  const context = routes('https://example.test/night-print/records.html', 'unlisted');
  assert.equal(context.recordsEditionHref('https://source.test/'), 'https://source.test/');
  assert.equal(context.recordsEditionHref('./recent/'), 'https://example.test/night-print/recent/records.html');
});

test('records accept only manifest regions or the explicit all-regions overview', () => {
  const context = routes('https://example.test/night-print/records.html');
  for (const id of [...regions.map(r => r.id), 'all']) {
    assert.equal(context.initialRegion({ regions }, { search: `?region=${id}`, hash: '' }), id);
  }
  assert.equal(context.initialRegion({ regions }, { search: '?region=unknown', hash: '' }), 'seoul');
  assert.equal(context.initialRegion({ regions }, { search: '?region=%3Cscript%3E', hash: '' }), 'seoul');
  assert.equal(context.initialRegion({ regions }, { search: '', hash: '#jeju' }), 'jeju');
  assert.equal(context.initialRegion({ regions }, { search: '', hash: '#region=busan' }), 'busan');
  assert.equal(context.initialRegion({ regions: [{ id: 'first' }] }, { search: '?region=seoul', hash: '' }), 'first');
});

test('gallery and records boot independent documents instead of sharing hidden application panels', () => {
  const gallery = read('index.html'), records = read('records.html');
  assert.match(gallery, /src="\.\/gallery\.js(?:\?[^\"]*)?"/);
  assert.match(gallery, /href="\.\/gallery\.css(?:\?[^\"]*)?"/);
  assert.doesNotMatch(gallery, /src="\.\/app\.js/);
  assert.doesNotMatch(gallery, /id="(?:year-slider|place-panel|compare-toggle)"/);
  assert.match(records, /src="\.\/app\.js(?:\?[^\"]*)?"/);
  assert.doesNotMatch(records, /src="\.\/gallery\.js/);
  assert.match(records, /class="[^"]*records-page[^"]*records-open/);
  assert.match(records, /aria-label="밤의 지문 작품으로"/);
  const ids = [...gallery.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  for (const id of ['gallery-canvas', 'gallery-status', 'gallery-region-name', 'gallery-period', 'gallery-records', 'gallery-replay', 'gallery-fold', 'gallery-speed', 'gallery-reset', 'gallery-note']) {
    assert.equal(ids.filter(value => value === id).length, 1, `${id} is an unambiguous renderer contract`);
  }
  for (const { id } of regions) assert.match(gallery, new RegExp(`data-gallery-region="${id}"`));
});


test('choosing another region refreshes existing edition links even when the page URL still names Seoul', () => {
  const context = routes('https://example.test/night-print/records.html?region=seoul', 'seoul');
  const links = ['./', './recent/'].map(href => ({ href: context.recordsEditionHref(href) }));
  links.push({ href: 'https://source.test/' });
  const nodes = new Map();
  context.$ = id => {
    if (!nodes.has(id)) nodes.set(id, { hidden: false, scrollIntoView() {}, appendChild(node) { node.parentElement = this; }, querySelectorAll: () => links });
    return nodes.get(id);
  };
  const timelineHost = context.$('detail-timeline'); context.$('timeline').parentElement = timelineHost;
  Object.assign(context, {
    leaveGuide() {}, clearPlaceStory() {}, stopPlay() {}, syncExploration() {}, renderHeading() {},
    renderGuide() {}, renderPlaceStories() {}, fitImmersiveCanvas() {}, preloadNext() {},
    renderComparison() {}, renderDetail: () => true, announce() {},
    region: () => regions.find(region => region.id === context.state.region), label: region => region.id,
    reducedMotion: { matches: true }, viewer: null, mapToken: 0, loadingKey: '',
  });
  vm.runInContext(['syncEditionLinks', 'render', 'setRegion'].map(appFunction).join('\n'), context);
  context.setRegion('busan');
  assert.equal(context.window.location.search, '?region=seoul', 'No navigation or URL mutation is needed to refresh the links');
  assert.equal(links[0].href, 'https://example.test/night-print/records.html?region=busan');
  assert.equal(links[1].href, 'https://example.test/night-print/recent/records.html?region=busan');
  assert.equal(links[2].href, 'https://source.test/');
  context.state.region = 'jeju'; context.render();
  assert.equal(links[1].href, 'https://example.test/night-print/recent/records.html?region=jeju', 'Story-selected regions share the same render synchronization');
  context.setRegion('all');
  assert.equal(links[0].href, 'https://example.test/night-print/records.html?region=all');
});
