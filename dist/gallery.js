import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { RoomEnvironment } from './vendor/RoomEnvironment.js';
import { packet, charcoalGround } from './viewer3d.js?v=258a8cfa4d64';
import { createSurfaceSequence, sampleSurfaceMotion } from './gallery-surface.mjs?v=17892c11f740';
import { sampleLightSkin } from './gallery-light-skin.mjs?v=09f90f9652b5';
import { createGalleryPlayback, tickGalleryPlayback, toggleGalleryPlayback } from './gallery-playback.mjs?v=58d27be5ecf2';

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
let traces = true, speed = 1, lastSample = '', sample = {}, skinSample = {}, traceBlend = 1;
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
  geometry.computeVertexNormals(); geometry.computeBoundingSphere();
  return geometry;
}
const vertexData = `varying vec3 vLight; varying vec3 vRelief; attribute vec3 lightField;`;
// All luminous responses use one fixed display-height scale across cities and
// years. Fine engraving and grain are material, never additional observations.
function surfaceMaterial() {
  const material = new THREE.MeshStandardMaterial({ color: new THREE.Color(.018, .014, .009), metalness: .68, roughness: .34, envMapIntensity: .075, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.uniforms.uTrace = traceUniform;
    shader.vertexShader = vertexData + '\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvLight = lightField; vRelief = position;');
    shader.fragmentShader = `varying vec3 vLight; varying vec3 vRelief; uniform float uTrace;\n` + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      float memory = (1.0 - exp(-max(0.0,vLight.x) / .20)) * uTrace;
      float rise = (1.0 - exp(-max(0.0,vLight.y) / .035)) * uTrace * .20;
      float retreat = (1.0 - exp(-max(0.0,vLight.z) / .035)) * uTrace * .16;
      float grain = fract(sin(dot(vRelief.xy, vec2(127.1,311.7))) * 43758.5453);
      float linePhase = vRelief.z / .055;
      float lineDistance = abs(fract(linePhase + .5) - .5);
      float engraving = 1.0 - smoothstep(.045, .045 + max(fwidth(linePhase)*.65,.025), lineDistance);
      diffuseColor.rgb *= .86 + grain * .19;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.07,.036,.011), memory*.18 + rise*.10);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.020,.042,.065), retreat*.32);
      diffuseColor.rgb += engraving * vec3(.11,.058,.018) * (.6 + memory*.35);
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `
      #include <emissivemap_fragment>
      totalEmissiveRadiance += vec3(.8,.29,.035) * memory * .045;
      totalEmissiveRadiance += vec3(1.8,.73,.11) * rise * .11;
      totalEmissiveRadiance += vec3(.055,.13,.18) * retreat * .12;
      vec3 engravedLight = mix(vec3(.80,.45,.13), vec3(.10,.46,.76), retreat*.92);
      totalEmissiveRadiance += engraving * engravedLight * (.52 + memory*.42 + rise*1.70);
    `);
  };
  material.customProgramCacheKey = () => 'night-print-luminous-surface-4';
  return material;
}
// These moving skins are optical motion emphasis, not measured heights.
// They share the relief's fine material but move independently of its data.
function lightSkinMaterial(kind) {
  const growing = kind === 'gain';
  const material = new THREE.MeshStandardMaterial({color:new THREE.Color(.018,.014,.009),metalness:.68,roughness:.34,envMapIntensity:.075,side:THREE.DoubleSide,transparent:true,depthWrite:false});
  material.onBeforeCompile = shader => {
    shader.uniforms.uTrace = traceUniform;
    shader.vertexShader = vertexData + '\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nvLight=lightField;vRelief=position;');
    shader.fragmentShader = 'varying vec3 vLight; varying vec3 vRelief; uniform float uTrace;\n' + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      float presence = vLight.y * uTrace;
      if(presence < .002) discard;
      diffuseColor.a *= presence * ${growing ? '.94' : '.82'};
      float phase=vRelief.z/.055;
      float distanceToLine=abs(fract(phase+.5)-.5);
      float engraving=1.-smoothstep(.045,.045+max(fwidth(phase)*.65,.025),distanceToLine);
      float grain=fract(sin(dot(vRelief.xy,vec2(127.1,311.7)))*43758.5453);
      diffuseColor.rgb *= .86+grain*.19;
      diffuseColor.rgb += ${growing ? 'vec3(.08,.038,.009)' : 'vec3(.012,.035,.049)'} * (.28+engraving*.16);
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `
      #include <emissivemap_fragment>
      totalEmissiveRadiance += ${growing ? 'vec3(1.,.49,.13)' : 'vec3(.14,.40,.60)'} * (.09 + engraving*.20) * (.45+vLight.x*.55);
    `);
  };
  material.customProgramCacheKey = () => `night-print-geometric-light-${kind}-3`;
  return material;
}
function createCurtain(snapshot) {
  // Only the actual observed footprint's boundary receives connecting sides.
  // No face is introduced across a data hole or an interior observation cell.
  const edges = new Map();
  for(let i=0;i<snapshot.indices.length;i+=3) {
    const triangle=[snapshot.indices[i],snapshot.indices[i+1],snapshot.indices[i+2]];
    for(let j=0;j<3;j++) {
      const a=triangle[j],b=triangle[(j+1)%3],key=a<b?`${a}/${b}`:`${b}/${a}`;
      if(edges.has(key)) edges.get(key).count++;
      else edges.set(key,{a,b,count:1});
    }
  }
  const rim=[...edges.values()].filter(edge=>edge.count===1), mapping=[];
  for(const {a,b} of rim) mapping.push([a,0],[b,0],[b,1],[a,0],[b,1],[a,1]);
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(mapping.length*3),3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('lightField',new THREE.BufferAttribute(new Float32Array(mapping.length*3),3).setUsage(THREE.DynamicDrawUsage));
  const mesh=new THREE.Mesh(geometry,lightSkinMaterial('gain'));
  mesh.visible=false;mesh.frustumCulled=false;mesh.renderOrder=2;
  return {mesh,mapping,indices:snapshot.indices};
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
    const plinth = new THREE.Mesh(foundation,new THREE.MeshStandardMaterial({color:new THREE.Color(.012,.017,.025),metalness:.62,roughness:.37,envMapIntensity:.05,flatShading:true,side:THREE.DoubleSide}));
    plinth.castShadow=true;plinth.receiveShadow=true;plinth.scale.z=2.4;group.add(plinth);
  }
  const skins = ['gain','loss'].map(kind => {
    const mesh=new THREE.Mesh(meshGeometry(snapshot),lightSkinMaterial(kind));
    mesh.visible=false;mesh.frustumCulled=false;mesh.renderOrder=kind==='gain'?3:4;group.add(mesh);
    return {mesh,kind};
  });
  const curtain=createCurtain(snapshot);group.add(curtain.mesh);
  return { group, body, skins, curtain, snapshot, index: snapshot.indices, crossfade: null };
}
function updateGeometry(geometry, values, field, normals = true) {
  geometry.attributes.position.array.set(values); geometry.attributes.position.needsUpdate = true;
  geometry.attributes.lightField.array.set(field); geometry.attributes.lightField.needsUpdate = true;
  if (normals) geometry.computeVertexNormals();
}
function setSurface(snapshot) {
  const field = surface.body.geometry.attributes.lightField.array;
  for (let i = 0; i < snapshot.z.length; i++) { field[i*3] = snapshot.retained[i]; field[i*3+1] = 0; field[i*3+2] = 0; }
  if (surface.index !== snapshot.indices) { surface.body.geometry.setIndex(new THREE.BufferAttribute(snapshot.indices, 1)); surface.index = snapshot.indices; }
  updateGeometry(surface.body.geometry, snapshot.positions, field);
  surface.skins.forEach(({mesh}) => { mesh.visible = false; }); surface.curtain.mesh.visible=false;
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
      candidate.skins.forEach(({mesh}) => { mesh.visible = false; }); candidate.curtain.mesh.visible=false;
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
    // Sustained, sign-specific accents follow the actual local change. They
    // settle into the unchanged material, independently of the delayed skin.
    field[i*3+1] = value.gain[i] * value.activity;
    field[i*3+2] = value.loss[i] * value.activity;
  }
  if (surface.index !== value.indices) { surface.body.geometry.setIndex(new THREE.BufferAttribute(value.indices,1)); surface.index = value.indices; }
  updateGeometry(surface.body.geometry, value.positions, field);
  skinSample=sampleLightSkin(sequence.motions[player.index],value.progress,value,skinSample);
  for(const {mesh,kind} of surface.skins) {
    if(skinSample.mode!=='skin'){mesh.visible=false;continue;}
    updateGeometry(mesh.geometry,skinSample[`${kind}Positions`],skinSample[`${kind}Field`]);
    if(mesh.geometry.index.array!==value.indices)mesh.geometry.setIndex(new THREE.BufferAttribute(value.indices,1));
    mesh.visible=value.progress>0&&value.progress<1;
  }
  if(surface.curtain.indices!==value.indices){
    surface.group.remove(surface.curtain.mesh);dispose(surface.curtain.mesh);
    surface.curtain=createCurtain({indices:value.indices});surface.group.add(surface.curtain.mesh);
  }
  const curtain=surface.curtain;
  curtain.mesh.visible=skinSample.mode==='skin'&&value.progress>0&&value.progress<1;
  if(curtain.mesh.visible){
    const p=curtain.mesh.geometry.attributes.position.array,f=curtain.mesh.geometry.attributes.lightField.array;
    for(let n=0;n<curtain.mapping.length;n++){
      const [i,top]=curtain.mapping[n],source=top?skinSample.gainPositions:value.positions;
      for(let c=0;c<3;c++){p[n*3+c]=source[i*3+c];f[n*3+c]=skinSample.gainField[i*3+c];}
      if(!top)f[n*3+1]*=.22;
    }
    curtain.mesh.geometry.attributes.position.needsUpdate=true;curtain.mesh.geometry.attributes.lightField.needsUpdate=true;
    curtain.mesh.geometry.computeVertexNormals();
  }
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
    vertexShader:`${vertexData}\nvoid main(){vLight=lightField;vRelief=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:'varying vec3 vLight; varying vec3 vRelief; uniform float uTrace; void main(){float m=(1.-exp(-max(0.,vLight.x)/.20))*uTrace;float r=(1.-exp(-max(0.,vLight.y)/.035))*uTrace;float d=abs(fract(vRelief.z/.055+.5)-.5);float line=1.-smoothstep(.045,.045+max(fwidth(vRelief.z/.055)*.65,.025),d);gl_FragColor=vec4(vec3(1.,.43,.10)*(m*.15+r*.13)*line,1.);}' });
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
  scene.add(new THREE.HemisphereLight(0xbac8de,0x251605,.65));
  const lamp=(color,intensity,position,cast=false)=>{
    const light=new THREE.DirectionalLight(color,intensity);light.position.set(...position);light.castShadow=cast;
    if(cast){light.shadow.mapSize.set(1536,1536);Object.assign(light.shadow.camera,{left:-15,right:15,top:15,bottom:-15,near:.1,far:55});light.shadow.bias=-.0002;light.shadow.normalBias=.018;light.shadow.radius=7;light.shadow.blurSamples=12;}
    scene.add(light,light.target);
  };
  lamp(0xffd4a3,3.3,[-5,-2,10],true);lamp(0x94bde9,2.3,[3,8,10]);lamp(0xffdfa7,2.2,[8,0,6]);lamp(0xe4eef7,.85,[-2,-10,5]);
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
  reduced.addEventListener('change',()=>{controls.enableDamping=!reduced.matches;if(reduced.matches&&player){player.playing=false;player.phase=player.index===sequence.snapshots.length-1?'complete':'hold';player.progress=0;player.elapsed=0;setSurface(sequence.snapshots[player.index]);syncPlayback();}dirty=true;});
  document.addEventListener('visibilitychange',()=>{previousTime=null;});
  renderer.setAnimationLoop(time=>{
    if(document.hidden){previousTime=null;return;}
    const dt=previousTime===null?0:Math.max(0,time-previousTime);previousTime=time;
    if(player?.playing){tickGalleryPlayback(player,Math.min(dt,100),speed);renderPlayback();}
    const target=traces?1:0;
    if(Math.abs(traceBlend-target)>.001){traceBlend=reduced.matches?target:traceBlend+(target-traceBlend)*(1-Math.exp(-Math.min(dt,100)/180));traceUniform.value=traceBlend;dirty=true;}
    controls.update();if(dirty){bloom.render();dirty=false;}
  });
}
function resetView() {
  if(!home)return;
  const vfov=THREE.MathUtils.degToRad(camera.fov),hfov=2*Math.atan(Math.tan(vfov/2)*Math.max(.35,camera.aspect));
  const distance=home.radius/Math.sin(Math.min(vfov,hfov)/2)*(1.06-.28*Math.max(0,Math.min(1,(camera.aspect-1)/.35)));
  controls.target.copy(home.center);camera.position.copy(home.center).addScaledVector(new THREE.Vector3(1.05,-1.5,1.28).normalize(),distance);
  controls.maxDistance=distance*1.8;controls.minDistance=distance*.35;controls.update();dirty=true;
}
function label(value){return manifest.period?.labels?.[String(value)]||String(value);}
function syncPlayback(){
  if(!player)return;
  $('gallery-replay').textContent=reduced.matches?(player.phase==='complete'?'처음 관측':'다음 관측'):player.playing?'머무르기':player.phase==='complete'?'처음부터 보기':player.index===0&&player.elapsed===0?'시간 흐르기':'계속 흐르기';
  $('gallery-replay').setAttribute('aria-pressed',String(player.playing));
  const from=label(observations[player.index].year),to=player.phase==='transition'?label(observations[player.index+1].year):null;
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
    lastSample=key;syncPlayback();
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
    const [base,...frames]=await Promise.all([packet(selected.webgl.static_url),...ordered.map(item=>packet(item.url))]);
    if(request!==generation)return;
    const model=createSurfaceSequence(base,frames);if(!model)throw new Error('Invalid observed surface');
    candidate=createSurface(model.snapshots[0],base);
    const bounds=new THREE.Box3();
    for(const snapshot of model.snapshots)for(let i=0;i<model.count;i++)if(snapshot.observed[i])bounds.expandByPoint(new THREE.Vector3(snapshot.positions[i*3],snapshot.positions[i*3+1],snapshot.z[i]));
    if(base.base_positions) for(let i=0;i<base.base_positions.length;i+=3) bounds.expandByPoint(new THREE.Vector3(base.base_positions[i],base.base_positions[i+1],base.base_positions[i+2]*2.4));
    const center=bounds.getCenter(new THREE.Vector3());candidate.group.position.set(-center.x,-center.y,.12);
    const old=sculpture;surface=candidate;sculpture=candidate.group;candidate=null;
    scene.add(sculpture);sequence=model;observations=ordered;currentRegion=id;sample={};skinSample={};lastSample='';
    player=createGalleryPlayback(model.snapshots.length);if(reduced.matches)player.playing=false;
    home={center:new THREE.Vector3(0,0,center.z+.12),radius:bounds.getBoundingSphere(new THREE.Sphere()).radius};
    bloom.bind();if(old){scene.remove(old);dispose(old);}resetView();renderPlayback();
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
