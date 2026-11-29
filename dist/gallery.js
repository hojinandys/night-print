import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { RoomEnvironment } from './vendor/RoomEnvironment.js';
import { packet, charcoalGround } from './viewer3d.js?v=258a8cfa4d64';
import { buildContourRibbons } from './gallery-geometry.mjs?v=63a0b9d970cb';

// The gallery is a temporal sculpture; records.html retains the original
// single-observation relief, values, geographic map and comparison tools.
const $ = id => document.getElementById(id);
const host = $('gallery-canvas'), status = $('gallery-status');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const regionButtons = [...document.querySelectorAll('[data-gallery-region]')];
const actions = [$('gallery-replay'), $('gallery-fold'), $('gallery-reset')];
const names = { seoul: '서울', busan: '부산', jeju: '제주' };
let manifest, currentRegion, generation = 0, sculpture, layers = [], folded = false;
let renderer, scene, camera, controls, floor, shadow, home, replay = null, foldMotion = null, dirty = true;
let clock = 0, previousTime = null, contextLost = false;
const gapOpen = .82, gapClosed = .085;
const smooth = t => t * t * (3 - 2 * t);
actions.forEach(button => { button.disabled = true; });

function dispose(group) {
  group?.traverse(item => { item.geometry?.dispose(); item.material?.dispose(); });
  group?.clear();
}
function geometry(data) {
  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  result.setIndex(new THREE.BufferAttribute(data.indices, 1));
  result.computeVertexNormals(); result.computeBoundingSphere();
  return result;
}
function setup() {
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping; renderer.toneMappingExposure = 1.18;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  const canvas = renderer.domElement; canvas.tabIndex = 0; canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '여러 해의 실제 빛 윤곽으로 만든 금속 리본 조각. 드래그나 방향키로 회전, 더하기와 빼기로 확대, R로 처음 시점.');
  host.append(canvas);
  scene = new THREE.Scene(); scene.background = new THREE.Color('#080b10'); scene.fog = new THREE.Fog('#080b10', 45, 110);
  camera = new THREE.PerspectiveCamera(36, 1, .1, 160); camera.up.set(0, 0, 1);
  controls = new OrbitControls(camera, canvas); controls.enableDamping = !reduced.matches;
  controls.dampingFactor = .075; controls.rotateSpeed = .6; controls.minPolarAngle = .13; controls.maxPolarAngle = Math.PI * .51;
  controls.enablePan = false; controls.minDistance = 7; controls.maxDistance = 55;
  controls.addEventListener('change', () => { dirty = true; });
  const pmrem = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, .04).texture; scene.environmentIntensity = .35; room.dispose(); pmrem.dispose();
  scene.add(new THREE.HemisphereLight(0xbac8de, 0x251605, .7));
  const light = (color, intensity, position, casts = false) => {
    const lamp = new THREE.DirectionalLight(color, intensity); lamp.position.set(...position); lamp.castShadow = casts;
    if (casts) { lamp.shadow.mapSize.set(1536, 1536); Object.assign(lamp.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: .1, far: 55 }); lamp.shadow.bias = -.0002; lamp.shadow.normalBias = .018; }
    scene.add(lamp, lamp.target);
  };
  light(0xffd4a3, 3.3, [-9, -6, 16], true); light(0x94bde9, 2.7, [8, 9, 13]);
  light(0xffdfa7, 2.6, [10, -2, 7]); light(0xe4eef7, 1.1, [-3, -12, 4]);
  floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshBasicMaterial({ map: charcoalGround(), toneMapped: false }));
  shadow = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.ShadowMaterial({ opacity: .3, depthWrite: false }));
  floor.position.z = -.9; shadow.position.z = -.895; shadow.receiveShadow = true; scene.add(floor, shadow);
  const resize = () => {
    const { width, height } = host.getBoundingClientRect(); if (!width || !height) return;
    renderer.setSize(width, height, false); camera.aspect = width / height; camera.updateProjectionMatrix(); dirty = true;
    if (home) resetView();
  };
  new ResizeObserver(resize).observe(host); resize();
  canvas.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '=', '-', 'r', 'R'].includes(event.key)) return;
    event.preventDefault();
    if (event.key.toLowerCase() === 'r') return resetView();
    const offset = camera.position.clone().sub(controls.target);
    if (['+', '=', '-'].includes(event.key)) offset.multiplyScalar(event.key === '-' ? 1.12 : .9);
    else {
      const spherical = new THREE.Spherical().setFromVector3(new THREE.Vector3(offset.x, offset.z, -offset.y));
      if (event.key === 'ArrowLeft') spherical.theta += .08;
      if (event.key === 'ArrowRight') spherical.theta -= .08;
      if (event.key === 'ArrowUp') spherical.phi = Math.max(.13, spherical.phi - .07);
      if (event.key === 'ArrowDown') spherical.phi = Math.min(Math.PI * .51, spherical.phi + .07);
      const v = new THREE.Vector3().setFromSpherical(spherical); offset.set(v.x, -v.z, v.y);
    }
    offset.clampLength(controls.minDistance, controls.maxDistance); camera.position.copy(controls.target).add(offset); controls.update(); dirty = true;
  });
  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); contextLost = true; generation++; regionButtons.forEach(b => { b.disabled = true; }); status.textContent = '작품 화면을 다시 열어 주세요. 관측 자료는 기록에서 볼 수 있습니다.'; actions.forEach(b => { b.disabled = true; }); renderer.setAnimationLoop(null); });
  reduced.addEventListener('change', () => { controls.enableDamping = !reduced.matches; if (reduced.matches) { finishReveal(); if (foldMotion) { applyGap(foldMotion.to); foldMotion = null; } } dirty = true; });
  renderer.setAnimationLoop(time => {
    if (document.hidden) { previousTime = null; return; }
    if (previousTime !== null) clock += Math.min(100, time - previousTime);
    previousTime = time;
    if (replay?.playing) {
      const elapsed = clock - replay.start;
      layers.forEach((layer, index) => {
        const t = Math.max(0, Math.min(1, (elapsed - index * 1700) / 2500));
        layer.mesh.geometry.setDrawRange(0, Math.floor(layer.indexCount * smooth(t) / 3) * 3);
        layer.edge.geometry.setDrawRange(0, Math.floor(layer.edgeCount * smooth(t) / 2) * 2);
      });
      dirty = true;
      if (elapsed >= (layers.length - 1) * 1700 + 2500) finishReveal();
    }
    if (foldMotion) {
      const t = Math.min(1, (clock - foldMotion.start) / 1800);
      applyGap(THREE.MathUtils.lerp(foldMotion.from, foldMotion.to, smooth(t)));
      if (t === 1) foldMotion = null;
    }
    controls.update(); if (dirty) { renderer.render(scene, camera); dirty = false; }
  });
}
function resetView() {
  if (!home) return;
  const aspect = Math.max(.35, camera.aspect);
  // Fit the same complete sculpture on narrow screens without clipping it.
  const verticalFov = THREE.MathUtils.degToRad(camera.fov), horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * aspect);
  const distance = home.radius / Math.sin(Math.min(verticalFov, horizontalFov) / 2) * 1.04;
  const direction = new THREE.Vector3(1.12, -1.65, .76).normalize();
  controls.target.copy(home.center); camera.position.copy(home.center).addScaledVector(direction, distance);
  controls.maxDistance = distance * 1.8; controls.minDistance = distance * .35; camera.updateProjectionMatrix(); controls.update(); dirty = true;
}
function applyGap(gap) {
  layers.forEach((layer, i) => { layer.group.position.z = i * gap; });
  if (sculpture) {
    sculpture.userData.gap = gap;
    sculpture.position.z = sculpture.userData.baseZ + (layers.length - 1) * (gapOpen - gap) / 2;
  }
  dirty = true;
}
function finishReveal() {
  for (const layer of layers) { layer.mesh.geometry.setDrawRange(0, layer.indexCount); layer.edge.geometry.setDrawRange(0, layer.edgeCount); }
  replay = null; $('gallery-replay').textContent = '다시 새기기'; $('gallery-replay').setAttribute('aria-pressed', 'false'); dirty = true;
}
async function loadRegion(id) {
  if (contextLost) return;
  let candidate = null;
  const selected = manifest?.regions.find(region => region.id === id); if (!selected) return;
  const request = ++generation; status.textContent = `${names[id]}의 밤을 겹치고 있습니다.`;
  actions.forEach(button => { button.disabled = true; });
  try {
    const observations = [...selected.webgl.frames.absolute].sort((a, b) => a.year - b.year);
    if (!observations.length || observations.some(item => !Number.isFinite(Number(item.year)) || !item.url) || new Set(observations.map(item => Number(item.year))).size !== observations.length) throw new Error('Invalid observation timeline');
    const frames = await Promise.all(observations.map(observation => packet(observation.url)));
    if (request !== generation) return;
    const next = candidate = new THREE.Group(), nextLayers = [];
    frames.forEach((frame, i) => {
      const data = buildContourRibbons(frame, { width: .045, depth: .03 }); if (!data) throw new Error('Invalid observation contours');
      const g = geometry(data), age = frames.length > 1 ? i / (frames.length - 1) : 1;
      const material = new THREE.MeshStandardMaterial({ color: new THREE.Color(.26 + age * .18, .12 + age * .12, .034 + age * .065), metalness: .78, roughness: .3, envMapIntensity: .6, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, material); mesh.castShadow = true; mesh.receiveShadow = true;
      const edgeGeometry = new THREE.BufferGeometry(); edgeGeometry.setAttribute('position', new THREE.BufferAttribute(data.edges, 3));
      const edge = new THREE.LineSegments(edgeGeometry, new THREE.LineBasicMaterial({ color: new THREE.Color(.45 + .4 * age, .23 + .34 * age, .065 + .2 * age), transparent: true, opacity: .2, toneMapped: false, depthWrite: false }));
      const group = new THREE.Group(); group.add(mesh, edge); group.position.z = i * gapOpen; next.add(group);
      nextLayers.push({ group, mesh, edge, indexCount: data.indices.length, edgeCount: data.edges.length / 3, year: observations[i].year });
    });
    const bounds = new THREE.Box3().setFromObject(next), center = bounds.getCenter(new THREE.Vector3());
    next.position.x = -center.x; next.position.y = -center.y;
    // A time layer is a separate rigid placement; no radiance is added.
    next.position.z = -bounds.min.z + .1;
    if (sculpture) { scene.remove(sculpture); dispose(sculpture); }
    sculpture = next; layers = nextLayers; scene.add(next); candidate = null; currentRegion = id; folded = false; foldMotion = null; replay = null;
    next.userData.gap = gapOpen; next.userData.baseZ = next.position.z;
    const fitted = new THREE.Box3().setFromObject(next), sphere = fitted.getBoundingSphere(new THREE.Sphere());
    home = { center: sphere.center, radius: sphere.radius }; resetView(); finishReveal();
    $('gallery-fold').textContent = '시간 모으기'; $('gallery-fold').setAttribute('aria-pressed', 'false');
    $('gallery-region-name').textContent = names[id];
    const label = value => manifest.period?.labels?.[String(value)] || String(value);
    $('gallery-period').textContent = `${label(observations[0].year)}–${label(observations.at(-1).year)}`;
    $('gallery-records').href = `./records.html?region=${id}`;
    regionButtons.forEach(button => { button.setAttribute('aria-pressed', String(button.dataset.galleryRegion === id)); });
    renderer.domElement.dataset.observationLayers = String(layers.length);
    renderer.domElement.dataset.region = id;
    renderer.domElement.setAttribute('aria-label', `${names[id]}의 ${label(observations[0].year)}부터 ${label(observations.at(-1).year)}까지 ${layers.length}개 관측을 겹친 금속 리본 조각. 드래그나 방향키로 회전, 더하기와 빼기로 확대, R로 처음 시점.`);
    status.textContent = ''; actions.forEach(button => { button.disabled = false; }); dirty = true;
  } catch (error) {
    dispose(candidate);
    if (request !== generation) return;
    console.error('Gallery observation could not be displayed', error);
    status.textContent = '이 관측의 조각을 불러오지 못했습니다. 지역을 다시 고르거나 기록을 열어 주세요.';
    if (sculpture) actions.forEach(button => { button.disabled = false; });
  }
}
$('gallery-reset').addEventListener('click', resetView);
$('gallery-fold').addEventListener('click', () => {
  folded = !folded; const to = folded ? gapClosed : gapOpen;
  $('gallery-fold').textContent = folded ? '시간 펼치기' : '시간 모으기'; $('gallery-fold').setAttribute('aria-pressed', String(folded));
  if (reduced.matches) applyGap(to); else foldMotion = { from: sculpture.userData.gap, to, start: clock };
});
$('gallery-replay').addEventListener('click', () => {
  if (reduced.matches) { finishReveal(); status.textContent = '동작 줄이기 설정에 따라 모든 관측층을 함께 보여 줍니다.'; return; }
  if (replay?.playing) { replay.playing = false; replay.elapsed = clock - replay.start; $('gallery-replay').textContent = '계속 새기기'; $('gallery-replay').setAttribute('aria-pressed', 'false'); }
  else { replay = replay ? { ...replay, start: clock - replay.elapsed, playing: true } : { start: clock, playing: true }; $('gallery-replay').textContent = '머무르기'; $('gallery-replay').setAttribute('aria-pressed', 'true'); }
});
regionButtons.forEach(button => button.addEventListener('click', () => loadRegion(button.dataset.galleryRegion)));
try {
  setup();
  const response = await fetch('./data/manifest.json', { cache: 'no-cache' }); if (!response.ok) throw new Error('Observation manifest unavailable');
  manifest = await response.json(); const requested = new URLSearchParams(location.search).get('region');
  await loadRegion(names[requested] ? requested : 'seoul');
} catch (error) {
  renderer?.setAnimationLoop(null); controls?.dispose();
  console.error('Gallery unavailable', error); status.textContent = '이 환경에서 3D 작품을 열지 못했습니다. 기록에서 관측 자료와 기존 작품을 볼 수 있습니다.';
}
