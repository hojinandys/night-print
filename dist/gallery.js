import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { RoomEnvironment } from './vendor/RoomEnvironment.js';
import { packet, charcoalGround } from './viewer3d.js?v=258a8cfa4d64';
import { createSurfaceSequence, sampleSurfaceMotion } from './gallery-surface.mjs?v=379f1fcb43df';
import { adjacentReading, locationGuide, districtReadings, strongestDistricts } from './gallery-reading.mjs?v=d53145ee4a31';
import { prepareDistrictBoundaries, updateDistrictBoundaries } from './gallery-boundaries.mjs?v=ac4d01fa582b';
import { radianceReading, magnitudeStrength, pairSummary } from './gallery-magnitude.mjs?v=9131ae11ac7a';
import { createGalleryPlayback, tickGalleryPlayback, toggleGalleryPlayback } from './gallery-playback.mjs?v=494cb6c0f330';

// The artwork moves the original observed surface. History is surviving
// display-height gain, not a stack of radiance sums or metal contour wires.
const $ = id => document.getElementById(id);
const host = $('gallery-canvas'), status = $('gallery-status');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const regionButtons = [...document.querySelectorAll('[data-gallery-region]')];
const actions = [$('gallery-replay'), $('gallery-fold'), $('gallery-reset'), $('gallery-speed')];
const names = { seoul: '서울', busan: '부산', jeju: '제주' };
let manifest, currentRegion, generation = 0, sculpture, surface, sequence, observations, player;
let renderer, scene, camera, controls, home, bloom, previousTime = null, dirty = true, contextLost = false;
let guide = null, markers = [], guideCameraPoint, readings = [], magnitudeReadings = [];
let guideRegion, guideInteraction, districtPairs = [], guidePairKey = null, pinnedDistrict = null, guidePaths = new Map(), districtLines = [], preparedBoundaries = null;
let traces = true, speed = 1, lastSample = '', sample = {}, traceBlend = 1;
const traceUniform = { value: 1 };
actions.forEach(button => { button.disabled = true; });

function dispose(group) {
  const geometries = new Set(), materials = new Set();
  group?.traverse(item => { if (item.geometry) geometries.add(item.geometry); if (item.material) materials.add(item.material); });
  geometries.forEach(item => item.dispose()); materials.forEach(item => item.dispose()); group?.clear();
}
function meshGeometry(snapshot) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(snapshot.positions.slice(), 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setIndex(new THREE.BufferAttribute(snapshot.indices, 1));
  geometry.setAttribute('lightField', new THREE.BufferAttribute(new Float32Array(snapshot.z.length * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('materialHeight', new THREE.BufferAttribute(snapshot.z.slice(), 1).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('changeField', new THREE.BufferAttribute(new Float32Array(snapshot.z.length * 2), 2).setUsage(THREE.DynamicDrawUsage));
  geometry.computeVertexNormals(); geometry.computeBoundingSphere();
  return geometry;
}
const vertexData = `varying vec3 vLight; varying vec3 vRelief; varying float vMaterialHeight; varying vec2 vChange; attribute vec2 changeField; attribute vec3 lightField; attribute float materialHeight;`;
const attachedTraceShader = `
  float traceHash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
  float traceNoise(vec2 p){
    vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
    return mix(mix(traceHash(i),traceHash(i+vec2(1.,0.)),f.x),mix(traceHash(i+vec2(0.,1.)),traceHash(i+vec2(1.,1.)),f.x),f.y);
  }
  float tracePattern(vec2 p){return .75*traceNoise(p*3.2)+.25*traceNoise(p*9.7);}
  float survivingCoat(float retained,vec2 p){
    float coverage=1.-exp(-max(0.,retained)/.12);
    return coverage*smoothstep(tracePattern(p)-.06,tracePattern(p)+.06,coverage);
  }
`;
// Comparison colors share a fixed radiance-difference scale across cities and
// observations. Sparse contours encode actual change, while grain is material.
function surfaceMaterial() {
  const material = new THREE.MeshStandardMaterial({ color: new THREE.Color(.018, .019, .021), metalness: .62, roughness: .40, envMapIntensity: .06, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.uniforms.uTrace = traceUniform;
    shader.vertexShader = vertexData + '\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvLight = lightField; vRelief = position; vMaterialHeight = materialHeight; vChange = changeField;');
    shader.fragmentShader = `varying vec3 vLight; varying vec3 vRelief; varying float vMaterialHeight; varying vec2 vChange; uniform float uTrace;\n${attachedTraceShader}\n` + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      // A signed radiance difference is interpolated BEFORE separating signs.
      // Neutral <= 0.5; one fixed symmetric asinh response, saturated at >=10.
      float deltaRadiance = vChange.x - vChange.y;
      float amount = abs(deltaRadiance);
      float strength = clamp((log(amount + sqrt(amount*amount+1.0)) - .4812118251) / 2.5170111252, 0.0, 1.0);
      float gaining = deltaRadiance > 0.0 ? strength : 0.0;
      float losing = deltaRadiance < 0.0 ? strength : 0.0;
      float changed = max(gaining, losing);
      float memory = survivingCoat(vLight.x,vRelief.xy) * uTrace;
      float rise = (1.0 - exp(-max(0.0,vLight.y) / .035)) * uTrace * .20;
      float coverage=1.-exp(-max(0.,vLight.x)/.12);
      float edge=exp(-abs(tracePattern(vRelief.xy)-coverage)/.075);
      float retreat = (1.0 - exp(-max(0.0,vLight.z) / .035)) * uTrace * (.04 + edge*.18);
      float grain = fract(sin(dot(vRelief.xy, vec2(127.1,311.7))) * 43758.5453);

      diffuseColor.rgb *= .86 + grain * .19;
      diffuseColor.rgb *= 1.0 + memory*.10 + rise*.08;
      diffuseColor.rgb *= 1.0 - retreat*.08;
      diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.65,.23,.012),gaining*.96);
      diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.008,.15,.60),losing*.96);
    `);
    // Memory remains attached to the surface as a restrained neutral sheen;
    // it must not repaint a current decrease or a small change as gold.
    shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', `
      #include <roughnessmap_fragment>
      roughnessFactor = clamp(roughnessFactor - memory*.045 - rise*.025 + retreat*.025, .33, .46);
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `
      #include <emissivemap_fragment>
      totalEmissiveRadiance += vec3(.012) * (memory*.35 + rise*.25);
      totalEmissiveRadiance += vec3(1.,.25,.002)*gaining*.22 + vec3(.008,.32,1.)*losing*.18;
    `);
    // Preserve physical relief shading while retaining the data hue after
    // the filmic tone mapper. Specular white must not erase the sign of change.
    shader.fragmentShader = shader.fragmentShader.replace('#include <colorspace_fragment>', `
      #include <colorspace_fragment>
      float reliefLuma = dot(gl_FragColor.rgb,vec3(.2126,.7152,.0722));
      float reliefShade = .68 + .62 * smoothstep(.03,.90,reliefLuma);
      vec3 dataInk = mix(vec3(48.,48.,51.)/255., deltaRadiance > 0.0 ? vec3(1.,.647,.118) : vec3(.102,.533,1.), strength);
      float sheen = pow(clamp(reliefLuma,0.,1.),5.)*.055;
      // Sparse contours are actual |radiance difference| = 2, 5, 10.
      // They do not trace display height and are not yearly layers.
      float contourDistance = min(abs(amount-2.),min(abs(amount-5.),abs(amount-10.)));
      float contourWidth = clamp(fwidth(amount)*.65,.02,.25);
      float changeContour = amount > .5 ? 1. - smoothstep(contourWidth,contourWidth*2.0,contourDistance) : 0.;
      vec3 contourInk = deltaRadiance > 0. ? vec3(1.,.82,.42) : vec3(.45,.77,1.);
      vec3 encodedColor = dataInk * reliefShade + vec3(sheen) + contourInk*changeContour*.16;
      // Compress the whole RGB vector together to preserve hue in highlights.
      float peakChannel = max(encodedColor.r,max(encodedColor.g,encodedColor.b));
      gl_FragColor.rgb = encodedColor / max(1.,peakChannel);
    `);
  };
  material.customProgramCacheKey = () => 'night-print-quantified-fields-8';
  return material;
}
function createSurface(snapshot, base) {
  const group = new THREE.Group(), geometry = meshGeometry(snapshot), material = surfaceMaterial();
  const body = new THREE.Mesh(geometry, material); body.castShadow = true; body.receiveShadow = true; body.frustumCulled = false; group.add(body);
  // The original non-observation plinth restores a physical edge underneath
  // the measured surface. Its flat height is never interpreted as radiance.
  if (base?.base_positions?.length && base.base_triangles?.length) {
    const foundation = new THREE.BufferGeometry();
    foundation.setAttribute('position',new THREE.BufferAttribute(base.base_positions.slice(),3));
    foundation.setIndex(new THREE.BufferAttribute(base.base_triangles,1));
    if(base.base_normals) foundation.setAttribute('normal',new THREE.BufferAttribute(base.base_normals.slice(),3));
    else foundation.computeVertexNormals();
    const plinth = new THREE.Mesh(foundation,new THREE.MeshStandardMaterial({color:new THREE.Color(.0006,.0007,.0009),metalness:0,roughness:.96,envMapIntensity:0,flatShading:true,side:THREE.DoubleSide}));
    plinth.castShadow=true;plinth.receiveShadow=true;plinth.scale.z=2.4;group.add(plinth);
  }
  return { group, body, snapshot, index: snapshot.indices, crossfade: null };
}
function updateGeometry(geometry, values, field, materialHeight, normals = true) {
  geometry.attributes.position.array.set(values); geometry.attributes.position.needsUpdate = true;
  geometry.attributes.lightField.array.set(field); geometry.attributes.lightField.needsUpdate = true;
  geometry.attributes.materialHeight.array.set(materialHeight); geometry.attributes.materialHeight.needsUpdate = true;
  if (normals) geometry.computeVertexNormals();
}
function setReading(motion) {
  const values = surface.body.geometry.attributes.changeField.array;
  const quantity = motion ? magnitudeReadings[motion.from.index] : null;
  for(let i=0;i<values.length/2;i++) {
    values[i*2]=quantity?.gain[i]||0; values[i*2+1]=quantity?.loss[i]||0;
  }
  surface.body.geometry.attributes.changeField.needsUpdate=true;
}
function setSurface(snapshot) {
  const field = surface.body.geometry.attributes.lightField.array;
  for (let i = 0; i < snapshot.z.length; i++) { field[i*3] = snapshot.retained[i]; field[i*3+1] = 0; field[i*3+2] = 0; }
  if (surface.index !== snapshot.indices) { surface.body.geometry.setIndex(new THREE.BufferAttribute(snapshot.indices, 1)); surface.index = snapshot.indices; }
  updateGeometry(surface.body.geometry, snapshot.positions, field, snapshot.z);
  clearCrossfade(); surface.body.material.opacity = 1; surface.body.material.transparent = false; surface.body.material.depthWrite = true;
  surface.snapshot = snapshot; dirty = true;
}
function clearCrossfade() {
  if (surface?.crossfade) { surface.group.remove(surface.crossfade); dispose(surface.crossfade); surface.crossfade = null; }
}
function applySample(value) {
  if (value.mode === 'crossfade') {
    // Coverage changes never interpolate a zero-height surface into a hole.
    if (!surface.crossfade) {
      setSurface(value.from);
      const candidate = createSurface(value.to);
      surface.crossfade = candidate.group; surface.crossfade.userData.body = candidate.body;
      surface.group.add(candidate.group);
    }
    surface.body.material.transparent = true; surface.body.material.depthWrite = false; surface.body.material.opacity = value.fromOpacity;
    surface.crossfade.userData.body.material.transparent = true; surface.crossfade.userData.body.material.depthWrite = false; surface.crossfade.userData.body.material.opacity = value.toOpacity;
    dirty = true; return;
  }
  clearCrossfade();
  const field = surface.body.geometry.attributes.lightField.array;
  for (let i = 0; i < value.z.length; i++) {
    field[i*3] = value.retained[i];
    // The light front and surviving coat remain on this one observed mesh.
    field[i*3+1] = value.riseFront[i];
    field[i*3+2] = value.retreatFront[i];
  }
  if (surface.index !== value.indices) { surface.body.geometry.setIndex(new THREE.BufferAttribute(value.indices,1)); surface.index = value.indices; }
  updateGeometry(surface.body.geometry, value.positions, field, value.materialHeight);
  dirty = true;
}

// Low-resolution optical bloom only diffuses the surface's existing light.
// It never moves geometry, fills a missing cell, or supplies a data sample.
function createBloom() {
  const size = new THREE.Vector2(), targets = [0,1].map(index=>new THREE.WebGLRenderTarget(1,1,{depthBuffer:index===0}));
  const quadScene = new THREE.Scene(), quadCamera = new THREE.OrthographicCamera(-1,1,1,-1,0,1);
  const vertexShader = 'varying vec2 vUv; void main(){vUv=uv; gl_Position=vec4(position.xy,0.,1.);}';
  const blur = new THREE.ShaderMaterial({ uniforms:{ tInput:{value:null},uStep:{value:new THREE.Vector2()} }, depthTest:false,depthWrite:false,vertexShader,
    fragmentShader:'varying vec2 vUv; uniform sampler2D tInput; uniform vec2 uStep; void main(){vec3 c=texture2D(tInput,vUv).rgb*.227027; c+=(texture2D(tInput,vUv+uStep*1.384615).rgb+texture2D(tInput,vUv-uStep*1.384615).rgb)*.316216; c+=(texture2D(tInput,vUv+uStep*3.230769).rgb+texture2D(tInput,vUv-uStep*3.230769).rgb)*.070270; gl_FragColor=vec4(c,1.);}' });
  const composite = new THREE.ShaderMaterial({uniforms:{tInput:{value:targets[0].texture}},transparent:true,blending:THREE.AdditiveBlending,depthTest:false,depthWrite:false,vertexShader,
    fragmentShader:'varying vec2 vUv; uniform sampler2D tInput; void main(){gl_FragColor=vec4(texture2D(tInput,vUv).rgb*.16,1.);}' });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2,2),blur); quadScene.add(quad);
  const glowScene = new THREE.Scene(); glowScene.background=new THREE.Color(0);
  const glowMaterial = new THREE.ShaderMaterial({uniforms:{uTrace:traceUniform},side:THREE.DoubleSide,toneMapped:false,
    vertexShader:`${vertexData}\nvoid main(){vLight=lightField;vRelief=position;vMaterialHeight=materialHeight;vChange=changeField;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec3 vLight; varying vec3 vRelief; varying float vMaterialHeight; varying vec2 vChange; uniform float uTrace; ${attachedTraceShader} void main(){float m=survivingCoat(vLight.x,vRelief.xy)*uTrace;float r=(1.-exp(-max(0.,vLight.y)/.035))*uTrace;gl_FragColor=vec4(vec3(.55)*(m*.012+r*.008),1.);}` });
  let glow;
  return {
    resize(width,height){size.set(Math.max(1,Math.round(width*.4)),Math.max(1,Math.round(height*.4))); targets.forEach(t=>t.setSize(size.x,size.y));},
    bind(){if(glow)glowScene.remove(glow);glow=new THREE.Mesh(surface.body.geometry,glowMaterial);glow.position.copy(sculpture.position);glow.frustumCulled=false;glowScene.add(glow);},
    render(){
      renderer.setRenderTarget(null);renderer.render(scene,camera);
      if(!glow||traceBlend<.001||surface.crossfade)return;
      renderer.setRenderTarget(targets[0]);renderer.render(glowScene,camera);
      quad.material=blur;blur.uniforms.tInput.value=targets[0].texture;blur.uniforms.uStep.value.set(2/size.x,0);renderer.setRenderTarget(targets[1]);renderer.render(quadScene,quadCamera);
      blur.uniforms.tInput.value=targets[1].texture;blur.uniforms.uStep.value.set(0,2/size.y);renderer.setRenderTarget(targets[0]);renderer.render(quadScene,quadCamera);
      quad.material=composite;renderer.setRenderTarget(null);renderer.autoClear=false;renderer.render(quadScene,quadCamera);renderer.autoClear=true;
    },
  };
}
function setup() {
  renderer = new THREE.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
  renderer.setPixelRatio(Math.min(devicePixelRatio||1,1.65));renderer.outputColorSpace=THREE.SRGBColorSpace;
  renderer.toneMapping=THREE.AgXToneMapping;renderer.toneMappingExposure=1.24;
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.VSMShadowMap;
  const canvas=renderer.domElement;canvas.tabIndex=0;canvas.setAttribute('role','img');host.append(canvas);
  scene=new THREE.Scene();scene.background=new THREE.Color('#080b10');scene.fog=new THREE.Fog('#080b10',45,110);
  camera=new THREE.PerspectiveCamera(36,1,.1,180);camera.up.set(0,0,1);
  controls=new OrbitControls(camera,canvas);controls.enableDamping=!reduced.matches;controls.dampingFactor=.075;controls.rotateSpeed=.6;
  controls.minPolarAngle=.13;controls.maxPolarAngle=Math.PI*.48;controls.enablePan=false;
  controls.addEventListener('change',()=>{dirty=true;});
  const pmrem=new THREE.PMREMGenerator(renderer),room=new RoomEnvironment();scene.environment=pmrem.fromScene(room,.04).texture;scene.environmentIntensity=.16;room.dispose();pmrem.dispose();
  scene.add(new THREE.HemisphereLight(0xcdd0d6,0x17191c,.65));
  const lamp=(color,intensity,position,cast=false)=>{
    const light=new THREE.DirectionalLight(color,intensity);light.position.set(...position);light.castShadow=cast;
    if(cast){light.shadow.mapSize.set(1536,1536);Object.assign(light.shadow.camera,{left:-15,right:15,top:15,bottom:-15,near:.1,far:55});light.shadow.bias=-.0002;light.shadow.normalBias=.018;light.shadow.radius=7;light.shadow.blurSamples=12;}
    scene.add(light,light.target);
  };
  lamp(0xf4f4f4,3.3,[-5,-2,10],true);lamp(0xe8edf2,1.6,[3,8,10]);lamp(0xf4f4f4,2.0,[8,0,6]);lamp(0xe4e8ee,.75,[-2,-10,5]);
  const floor=new THREE.Mesh(new THREE.PlaneGeometry(200,200),new THREE.MeshBasicMaterial({map:charcoalGround(),toneMapped:false}));
  const shadow=new THREE.Mesh(new THREE.PlaneGeometry(200,200),new THREE.ShadowMaterial({opacity:.25,depthWrite:false}));
  floor.position.z=-.6;shadow.position.z=-.595;shadow.receiveShadow=true;scene.add(floor,shadow);
  bloom=createBloom();
  const resize=()=>{const {width,height}=host.getBoundingClientRect();if(!width||!height)return;renderer.setSize(width,height,false);bloom.resize(width,height);camera.aspect=width/height;camera.updateProjectionMatrix();if(home)resetView();dirty=true;};
  new ResizeObserver(resize).observe(host);resize();
  canvas.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','=','-','r','R'].includes(event.key))return;
    event.preventDefault();if(event.key.toLowerCase()==='r')return resetView();
    const offset=camera.position.clone().sub(controls.target);
    if(['+','=','-'].includes(event.key))offset.multiplyScalar(event.key==='-'?1.12:.9);
    else{const s=new THREE.Spherical().setFromVector3(new THREE.Vector3(offset.x,offset.z,-offset.y));if(event.key==='ArrowLeft')s.theta+=.08;if(event.key==='ArrowRight')s.theta-=.08;if(event.key==='ArrowUp')s.phi=Math.max(.13,s.phi-.07);if(event.key==='ArrowDown')s.phi=Math.min(Math.PI*.48,s.phi+.07);const v=new THREE.Vector3().setFromSpherical(s);offset.set(v.x,-v.z,v.y);}
    offset.clampLength(controls.minDistance,controls.maxDistance);camera.position.copy(controls.target).add(offset);controls.update();dirty=true;
  });
  canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();contextLost=true;generation++;regionButtons.forEach(b=>{b.disabled=true;});actions.forEach(b=>{b.disabled=true;});status.textContent='작품 화면을 다시 열어 주세요. 관측 자료는 기록에서 볼 수 있습니다.';renderer.setAnimationLoop(null);});
  reduced.addEventListener('change',()=>{controls.enableDamping=!reduced.matches;if(reduced.matches&&player){player.playing=false;player.phase=player.index===sequence.snapshots.length-1?'complete':'hold';player.progress=0;player.elapsed=0;setSurface(sequence.snapshots[player.index]);setReading(readings[player.phase==='transition'?player.index:player.index-1]||null);updateGuideSurface();syncPlayback();}dirty=true;});
  document.addEventListener('visibilitychange',()=>{previousTime=null;});
  renderer.setAnimationLoop(time=>{
    if(document.hidden){previousTime=null;return;}
    const dt=previousTime===null?0:Math.max(0,time-previousTime);previousTime=time;
    if(player?.playing){tickGalleryPlayback(player,Math.min(dt,100),speed);renderPlayback();}
    const target=traces?1:0;
    if(Math.abs(traceBlend-target)>.001){traceBlend=reduced.matches?target:traceBlend+(target-traceBlend)*(1-Math.exp(-Math.min(dt,100)/180));traceUniform.value=traceBlend;dirty=true;}
    controls.update();if(dirty){bloom.render();positionGuide();dirty=false;}
  });
}
function setupGuide(base, selected, interaction) {
  guide=locationGuide(base,selected.webgl.district_anchors||[],selected.id);
  guideRegion=selected;guideInteraction=interaction;guidePairKey=null;pinnedDistrict=null;
  markers=[];guidePaths=new Map();districtLines=[];preparedBoundaries=null;
  $('gallery-markers').replaceChildren();$('gallery-leaders').replaceChildren();$('gallery-map-labels').replaceChildren();$('gallery-map-districts').replaceChildren();
  $('gallery-locator').hidden=!guide;
  if(!guide)return;
  $('gallery-map-outline').setAttribute('d',guide.path);
  $('gallery-map').setAttribute('viewBox',guide.viewBox);
  $('gallery-map').setAttribute('aria-label',`${names[selected.id]} 구역 지도, 위쪽이 북쪽. 구역을 누르면 작품의 같은 위치에 이름과 평균 변화가 표시됩니다.`);
  const mapPoint=(x,y)=>[x*guide.scale+guide.offsetX,guide.offsetY-y*guide.scale];
  for(const district of interaction?.districts||[]){
    const parts=[];
    for(const polygon of district.polygons||[])for(const ring of [polygon.outer,...(polygon.holes||[])]){
      if(!ring?.length)continue;
      parts.push(ring.map(([x,y],i)=>`${i?'L':'M'}${mapPoint(x,y).join(' ')}`).join(' ')+'Z');
    }
    const node=document.createElementNS('http://www.w3.org/2000/svg','path');
    node.setAttribute('d',parts.join(' '));node.setAttribute('class','guide-district');node.setAttribute('fill-rule','evenodd');
    node.setAttribute('tabindex','0');node.setAttribute('role','button');node.setAttribute('aria-label',`${district.name} 위치와 평균 변화 보기`);
    const title=document.createElementNS('http://www.w3.org/2000/svg','title');title.textContent=district.name;node.append(title);
    const select=()=>{pinnedDistrict=pinnedDistrict===String(district.id)?null:String(district.id);guidePairKey=null;syncLocationReading(readings[player.phase==='transition'?player.index:player.index-1]||null);dirty=true;};
    node.addEventListener('click',select);node.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();select();}});
    $('gallery-map-districts').append(node);guidePaths.set(String(district.id),node);
  }
  const first=sequence.snapshots[0];
  const commonTopology=sequence.snapshots.every(snapshot=>snapshot.indices.length===first.indices.length&&snapshot.indices.every((value,i)=>value===first.indices[i]));
  preparedBoundaries=commonTopology?prepareDistrictBoundaries(base,first,interaction):null;
  for(const district of preparedBoundaries?.districts||[]){
    const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(district.positions,3).setUsage(THREE.DynamicDrawUsage));
    const material=new THREE.LineBasicMaterial({color:0xd3dce1,transparent:true,opacity:.23,depthWrite:false,toneMapped:false});
    const line=new THREE.LineSegments(geometry,material);line.frustumCulled=false;line.renderOrder=3;sculpture.add(line);districtLines.push({id:String(district.id),line});
  }
  guideCameraPoint=new THREE.Vector3();
}
function signedQuantity(value, digits=2){
  if(!Number.isFinite(value))return '—';
  if(value===0)return (0).toFixed(digits);
  const sign=value>0?'+':'−',absolute=Math.abs(value),minimum=10**(-digits);
  return sign+(absolute<minimum?`<${minimum.toFixed(digits)}`:absolute.toFixed(digits));
}
function syncLocationReading(reading){
  if(!guide||!guideRegion)return;
  const key=`${reading?.from.index??'none'}/${pinnedDistrict}`;if(guidePairKey===key)return;guidePairKey=key;
  const entries=reading?districtPairs[reading.from.index]||[]:[],strong=strongestDistricts(entries);
  const highlighted=new Map(strong.map(entry=>[entry.id,entry]));
  if(pinnedDistrict){const selected=entries.find(entry=>entry.id===pinnedDistrict);if(selected)highlighted.set(selected.id,selected);}
  const allAnchors=guideRegion.webgl.district_anchors||[];
  const anchorIds=[...new Set([...highlighted.keys(),...(pinnedDistrict?[pinnedDistrict]:[]),...guide.anchors.map(anchor=>String(anchor.id))])];
  markers=[];$('gallery-markers').replaceChildren();$('gallery-leaders').replaceChildren();$('gallery-map-labels').replaceChildren();
  for(const id of anchorIds){
    const anchor=allAnchors.find(item=>String(item.id)===id);if(!anchor)continue;
    const entry=entries.find(item=>item.id===id),direction=entry?.delta>0?'gain':entry?.delta<0?'loss':'neutral';
    const node=document.createElement('div');node.className=`gallery-marker ${entry?'is-reading':''} ${highlighted.has(id)?'is-highlight':''} marker-${direction}`;
    const name=document.createElement('span');name.textContent=anchor.name;node.append(name);
    if(entry){
      const amount=document.createElement('strong');amount.className='marker-amount';amount.textContent=signedQuantity(entry.delta);node.append(amount);
      const detail=document.createElement('small');detail.className='marker-values';detail.textContent=`${entry.from.toFixed(1)} → ${entry.to.toFixed(1)} · ${entry.percent===null?'비율 없음':signedQuantity(entry.percent,1)+'%'}`;node.append(detail);
      const meter=document.createElement('div');meter.className='marker-meter';const bar=document.createElement('i');const strength=magnitudeStrength(entry.delta);bar.style.width=`${strength*50}%`;bar.style.left=entry.delta<0?`${50-strength*50}%`:'50%';meter.append(bar);node.append(meter);
    }
    $('gallery-markers').append(node);
    const mapLabel=document.createElementNS('http://www.w3.org/2000/svg','text');
    const x=anchor.xyz[0]*guide.scale+guide.offsetX,y=guide.offsetY-anchor.xyz[1]*guide.scale;
    mapLabel.setAttribute('x',x);mapLabel.setAttribute('y',y);mapLabel.setAttribute('class',`guide-name ${entry?'map-'+direction:''}`);mapLabel.textContent=anchor.name;$('gallery-map-labels').append(mapLabel);
    let nearest=-1,distance=Infinity;const snapshot=sequence.snapshots[0];
    for(let i=0;i<snapshot.z.length;i++)if(snapshot.observed[i]){const d=(snapshot.positions[i*3]-anchor.xyz[0])**2+(snapshot.positions[i*3+1]-anchor.xyz[1])**2;if(d<distance){distance=d;nearest=i;}}
    const leader=document.createElementNS('http://www.w3.org/2000/svg','line');leader.setAttribute('class',`leader-${direction}`);$('gallery-leaders').append(leader);
    markers.push({node,anchor,nearest,leader,priority:id===pinnedDistrict?4:highlighted.has(id)?3:0});
  }
  for(const [id,node] of guidePaths){
    const entry=entries.find(item=>item.id===id),strength=entry?magnitudeStrength(entry.delta):0;
    const target=entry?.delta>0?[255,165,30]:[26,136,255],base=[48,48,51];
    node.style.fill=`rgb(${base.map((v,i)=>Math.round(v+(target[i]-v)*strength)).join(' ')})`;
    node.setAttribute('class',`guide-district${highlighted.has(id)?entry?.delta>0?' map-gain':' map-loss':''}${id===pinnedDistrict?' is-pinned':''}`);
    node.setAttribute('aria-pressed',String(id===pinnedDistrict));
    const district=guideRegion.districts.find(item=>String(item.id)===id);node.setAttribute('aria-label',`${district?.name||id} 위치와 평균 변화 보기${entry?`, 평균 변화 ${signedQuantity(entry.delta)} nW/cm²/sr`:''}`);
    const title=node.querySelector('title');if(title)title.textContent=entry?`${entry.name} · 평균 ${entry.from.toFixed(2)} → ${entry.to.toFixed(2)} · ${signedQuantity(entry.delta)} nW/cm²/sr`:district?.name||id;
  }
  for(const {id,line} of districtLines){const entry=highlighted.get(id);line.material.color.set(entry?entry.delta>0?0xffcf70:0x78cbff:0xb0c2cd);line.material.opacity=entry ? .95 : .23;}
  $('gallery-location-caption').textContent=reading?'지도·이름표: 구역 평균 변화량':'북쪽이 위입니다 · 구역을 눌러 위치를 찾아보세요';
  const summary=reading?pairSummary(guideInteraction,observations[reading.from.index].year,observations[reading.to.index].year):null;
  $('gallery-reading-places').textContent=summary?`전체 평균 ${signedQuantity(summary.delta)}${summary.percent===null?'':` (${signedQuantity(summary.percent,1)}%)`}`:'';
  $('gallery-area').hidden=!summary;
  if(summary){
    for(const [name,key] of [['lower','lower'],['small','small'],['higher','higher']])$('gallery-area-'+name).style.width=`${summary[key]}%`;
    $('gallery-area-text').textContent=`감소 ${summary.lower.toFixed(1)}% · 작은 차이 ${summary.small.toFixed(1)}% · 증가 ${summary.higher.toFixed(1)}%`;
  }
  $('gallery-scale').hidden=!reading;
  $('gallery-height-key').textContent=reading?'높이 = 빛의 세기 · 색면과 선 = 변화량':'높이는 빛의 세기입니다. 다음 관측부터 변화량을 봅니다.';

}
function positionGuide(){
  if(!guide||!surface||!sculpture)return;
  const {width,height}=host.getBoundingClientRect(),positions=surface.body.geometry.attributes.position.array;
  const placed=[];
  for(const {node,anchor,nearest,leader,priority} of [...markers].sort((a,b)=>b.priority-a.priority)){
    const z=nearest>=0?positions[nearest*3+2]:0;
    guideCameraPoint.set(anchor.xyz[0],anchor.xyz[1],z+.20).add(sculpture.position).project(camera);
    const anchorX=(guideCameraPoint.x+1)*width/2+host.offsetLeft,anchorY=(1-guideCameraPoint.y)*height/2;
    node.hidden=false;const w=node.offsetWidth||100,h=node.offsetHeight||28;
    const x=Math.max(w/2+10,Math.min(width+host.offsetLeft-w/2-10,anchorX));
    const topLimit=width<760?280:150;
    const candidates=[0,-h-8,h+8,-2*h-16,2*h+16].map(shift=>Math.max(topLimit+h,Math.min(height-45,anchorY+shift)));
    let chosen=null;
    for(const y of candidates){const rect={left:x-w/2,right:x+w/2,top:y-h,bottom:y};if(!placed.some(r=>rect.left<r.right+5&&rect.right>r.left-5&&rect.top<r.bottom+5&&rect.bottom>r.top-5)){chosen={y,rect};break;}}
    node.hidden=guideCameraPoint.z< -1||guideCameraPoint.z>1||anchorX<0||anchorX>width||anchorY<0||anchorY>height||!chosen;
    leader.style.display=node.hidden?'none':'';
    if(node.hidden)continue;
    node.style.transform=`translate(${x}px,${chosen.y}px) translate(-50%,-100%)`;placed.push(chosen.rect);
    leader.setAttribute('x1',anchorX);leader.setAttribute('y1',anchorY);leader.setAttribute('x2',x);leader.setAttribute('y2',chosen.y);
  }
}
function updateGuideSurface(){
  if(!preparedBoundaries||!surface)return;
  const compatible=player.phase!=='transition'||sequence.motions[player.index]?.compatible;
  for(const {line} of districtLines)line.visible=compatible;
  if(!compatible)return;
  const valid=updateDistrictBoundaries(preparedBoundaries,surface.body.geometry.attributes.position.array);
  for(const {line} of districtLines){line.visible=!!valid;line.geometry.attributes.position.needsUpdate=!!valid;}
}
function resetView() {
  if(!home)return;
  const vfov=THREE.MathUtils.degToRad(camera.fov),hfov=2*Math.atan(Math.tan(vfov/2)*Math.max(.35,camera.aspect));
  const distance=home.radius/Math.sin(Math.min(vfov,hfov)/2)*(.86-.08*Math.max(0,Math.min(1,(camera.aspect-1)/.35)));
  controls.target.copy(home.center);camera.position.copy(home.center).addScaledVector(new THREE.Vector3(0,-1.25,2.2).normalize(),distance);
  controls.maxDistance=distance*1.8;controls.minDistance=distance*.35;controls.update();dirty=true;
}
function label(value){return manifest.period?.labels?.[String(value)]||String(value);}
function syncPlayback(){
  if(!player)return;
  $('gallery-replay').textContent=reduced.matches?(player.phase==='complete'?'처음 관측':'다음 관측'):player.playing?'머무르기':player.phase==='complete'?'처음부터 보기':player.index===0&&player.elapsed===0?'시간 흐르기':'계속 흐르기';
  $('gallery-replay').setAttribute('aria-pressed',String(player.playing));
  const from=label(observations[player.index].year),to=player.phase==='transition'?label(observations[player.index+1].year):null;
  const reading=readings[player.phase==='transition'?player.index:player.index-1]||null;
  const a=reading?label(observations[reading.from.index].year):null,b=reading?label(observations[reading.to.index].year):null;
  $('gallery-reading-region').textContent=names[currentRegion];
  $('gallery-reading-period').textContent=reading?`${a} → ${b}`:to?`${from} → ${to}`:from;
  $('gallery-reading-caption').textContent=reading?(player.phase==='transition'?'두 관측 사이의 변화':'도착한 관측 · 색은 앞선 관측과 비교'):player.index===0&&player.phase!=='transition'?'첫 관측 · 이 장면에서 시작합니다':'관측 범위가 달라 색으로 비교하지 않습니다';
  $('gallery-reading-key').hidden=!reading;
  syncLocationReading(reading);
  renderer.domElement.dataset.changeBasis=reading?`${a}/${b}`:'none';
  $('gallery-period').textContent=to?`${from} → ${to}`:from;
  renderer.domElement.dataset.observation=from;renderer.domElement.dataset.phase=player.phase;
  renderer.domElement.dataset.progress=String(Math.round(player.progress*1000)/1000);
  renderer.domElement.setAttribute('aria-label',`${names[currentRegion]} ${to?`${from}에서 ${to}으로 변하는`:from} 빛의 입체 표면. 증가한 곳은 차오르고 감소한 곳의 흔적은 걷힙니다. 드래그나 방향키 회전, 더하기와 빼기로 확대, R로 처음 시점.`);
}
function renderPlayback(){
  const key=`${player.index}/${player.phase}/${player.progress}`;
  if(lastSample!==key){
    if(player.phase==='transition'){sample=sampleSurfaceMotion(sequence.motions[player.index],player.progress,sample);applySample(sample);}
    else setSurface(sequence.snapshots[player.index]);
    setReading(readings[player.phase==='transition'?player.index:player.index-1]||null);
    updateGuideSurface();lastSample=key;syncPlayback();
  }
}
async function loadRegion(id){
  if(contextLost)return;
  const selected=manifest?.regions.find(region=>region.id===id);if(!selected)return;
  let candidate=null;const request=++generation;
  status.textContent=`${names[id]}의 빛을 불러오고 있습니다.`;actions.forEach(b=>{b.disabled=true;});
  try{
    const ordered=[...selected.webgl.frames.absolute].sort((a,b)=>a.year-b.year);
    if(!ordered.length||ordered.some(item=>!Number.isFinite(Number(item.year))||!item.url)||new Set(ordered.map(item=>Number(item.year))).size!==ordered.length)throw new Error('Invalid observation timeline');
    const [base,interaction,...frames]=await Promise.all([packet(selected.webgl.static_url),selected.interaction_url?fetch(selected.interaction_url).then(response=>response.ok?response.json():null).catch(()=>null):null,...ordered.map(item=>packet(item.url))]);
    if(request!==generation)return;
    const model=createSurfaceSequence(base,frames);if(!model)throw new Error('Invalid observed surface');
    const validatedReadings=model.motions.map((_,i)=>adjacentReading(model,i,'transition'));
    candidate=createSurface(model.snapshots[0],base);
    const bounds=new THREE.Box3();
    for(const snapshot of model.snapshots)for(let i=0;i<model.count;i++)if(snapshot.observed[i])bounds.expandByPoint(new THREE.Vector3(snapshot.positions[i*3],snapshot.positions[i*3+1],snapshot.z[i]));
    if(base.base_positions) for(let i=0;i<base.base_positions.length;i+=3) bounds.expandByPoint(new THREE.Vector3(base.base_positions[i],base.base_positions[i+1],base.base_positions[i+2]*2.4));
    const center=bounds.getCenter(new THREE.Vector3());candidate.group.position.set(-center.x,-center.y,.12);
    const old=sculpture;surface=candidate;sculpture=candidate.group;candidate=null;
    scene.add(sculpture);sequence=model;readings=validatedReadings;magnitudeReadings=validatedReadings.map(radianceReading);observations=ordered;districtPairs=ordered.slice(1).map((entry,i)=>districtReadings(selected,ordered[i].year,entry.year));currentRegion=id;sample={};lastSample='';
    player=createGalleryPlayback(model.snapshots.length,{hold:2400,firstHold:4000});if(reduced.matches)player.playing=false;
    home={center:new THREE.Vector3(0,0,center.z+.12),radius:bounds.getBoundingSphere(new THREE.Sphere()).radius};
    setupGuide(base,selected,interaction);bloom.bind();if(old){scene.remove(old);dispose(old);}resetView();renderPlayback();
    $('gallery-region-name').textContent=names[id];$('gallery-records').href=`./records.html?region=${id}`;
    regionButtons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.galleryRegion===id)));
    renderer.domElement.dataset.observationLayers=String(ordered.length);renderer.domElement.dataset.region=id;
    renderer.domElement.dataset.representation='observed-surface-with-surviving-light';
    status.textContent='';actions.forEach(b=>{b.disabled=false;});previousTime=null;dirty=true;
  }catch(error){
    dispose(candidate?.group);if(request!==generation)return;
    console.error('Gallery observation could not be displayed',error);status.textContent='이 관측의 표면을 불러오지 못했습니다. 지역을 다시 고르거나 기록을 열어 주세요.';
    if(sculpture)actions.forEach(b=>{b.disabled=false;});
  }
}
$('gallery-reset').addEventListener('click',resetView);
$('gallery-fold').addEventListener('click',()=>{traces=!traces;$('gallery-fold').textContent=traces?'흔적 덜어내기':'흔적 함께 보기';$('gallery-fold').setAttribute('aria-pressed',String(traces));dirty=true;});
$('gallery-speed').addEventListener('change',()=>{const value=Number($('gallery-speed').value);speed=[.5,1,2].includes(value)?value:1;});
$('gallery-replay').addEventListener('click',()=>{
  if(!player)return;
  if(reduced.matches){player.index=(player.index+1)%sequence.snapshots.length;player.phase=player.index===sequence.snapshots.length-1?'complete':'hold';player.progress=0;player.elapsed=0;player.playing=false;status.textContent='동작 줄이기 설정에 따라 다음 관측을 정지 화면으로 보여 줍니다.';}
  else toggleGalleryPlayback(player);
  renderPlayback();syncPlayback();previousTime=null;
});
regionButtons.forEach(button=>button.addEventListener('click',()=>loadRegion(button.dataset.galleryRegion)));
try{
  setup();const response=await fetch('./data/manifest.json',{cache:'no-cache'});if(!response.ok)throw new Error('Observation manifest unavailable');
  manifest=await response.json();const requested=new URLSearchParams(location.search).get('region');await loadRegion(names[requested]?requested:'seoul');
}catch(error){renderer?.setAnimationLoop(null);controls?.dispose();console.error('Gallery unavailable',error);status.textContent='이 환경에서 3D 작품을 열지 못했습니다. 기록에서 관측 자료와 기존 작품을 볼 수 있습니다.';}
