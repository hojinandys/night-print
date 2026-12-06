import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { RoomEnvironment } from './vendor/RoomEnvironment.js';
import { packet, charcoalGround } from './viewer3d.js?v=258a8cfa4d64';
import { createSurfaceSequence } from './gallery-surface.mjs?v=379f1fcb43df';
import { createBaselineSequence, sampleBaselineMotion } from './gallery-baseline.mjs?v=751e37f5822e';
import { prepareDistrictBoundaries, updateDistrictBoundaries } from './gallery-boundaries.mjs?v=ac4d01fa582b';
import { locationGuide } from './gallery-reading.mjs?v=d53145ee4a31';
import { LineSegments2 } from './vendor/LineSegments2.js';
import { LineSegmentsGeometry } from './vendor/LineSegmentsGeometry.js';
import { LineMaterial } from './vendor/LineMaterial.js';

const $=id=>document.getElementById(id),host=$('study-canvas');
// One signed display scale for both directions and every region.
const studyHeightAtTen=1.2,studyElevation=66;
const baselineHeightScale={value:studyHeightAtTen/Math.asinh(10)};
const reliefRatio={value:studyHeightAtTen/1.6};
const decreaseTexture={value:null},decreaseDepth={value:null},decreaseSize={value:new THREE.Vector2(1,1)};
const featherPixels={value:12},cameraRange={value:new THREE.Vector2(.1,180)};
const traceUniform={value:0}; // No legacy absolute-height memory in this study.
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
function surfaceMaterial(ghost=false) {
  const material = new THREE.MeshStandardMaterial({ color: new THREE.Color(.018, .019, .021), metalness: .62, roughness: .40, envMapIntensity: .06, side: THREE.DoubleSide });
  material.transparent=ghost;material.depthWrite=!ghost;
  material.onBeforeCompile = shader => {
    shader.uniforms.uTrace = traceUniform;
    shader.uniforms.uBaselineScale = baselineHeightScale;
    shader.uniforms.uDecreaseTexture = decreaseTexture;
    shader.uniforms.uDecreaseDepth = decreaseDepth;
    shader.uniforms.uDecreaseSize = decreaseSize;
    shader.uniforms.uFeatherPixels = featherPixels;
    shader.uniforms.uCameraRange = cameraRange;
    shader.vertexShader = vertexData + '\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvLight = lightField; vRelief = position; vMaterialHeight = materialHeight; vChange = changeField;');
    shader.fragmentShader = `varying vec3 vLight; varying vec3 vRelief; varying float vMaterialHeight; varying vec2 vChange; uniform float uTrace; uniform float uBaselineScale; uniform sampler2D uDecreaseTexture; uniform sampler2D uDecreaseDepth; uniform vec2 uDecreaseSize; uniform float uFeatherPixels; uniform vec2 uCameraRange;\nfloat viewDistance(float depth){return uCameraRange.x*uCameraRange.y/(uCameraRange.y-depth*(uCameraRange.y-uCameraRange.x));}\nfloat negativeSupport(vec2 uv){return texture2D(uDecreaseTexture,uv).a;}\n${attachedTraceShader}\n` + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      // Recover the represented radiance difference from signed display height.
      // Neutral <= 0.5; one fixed symmetric asinh response, saturated at >=10.
      // Color follows the displayed signed-height interpolation, so the
      // exact same zero crossing separates the raised and recessed surface.
      float q = vRelief.z / uBaselineScale;
      float deltaRadiance = .5 * (exp(q) - exp(-q));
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
      // Retain the metal's directional shading, but keep recessed blue legible
      // under the datum instead of letting its darkest facets disappear.
      float reliefShade = deltaRadiance < 0.0 ? .86 + .48 * smoothstep(.03,.90,reliefLuma) + .45 * sqrt(strength) : .68 + .62 * smoothstep(.03,.90,reliefLuma);
      vec3 dataInk = mix(vec3(48.,48.,51.)/255., deltaRadiance > 0.0 ? vec3(1.,.647,.118) : vec3(.12,.92,1.), strength);
      float sheen = pow(clamp(reliefLuma,0.,1.),5.)*.055;
      // Sparse contours are actual |radiance difference| = 2, 5, 10.
      // They do not trace display height and are not yearly layers.
      float contourDistance = min(abs(amount-2.),min(abs(amount-5.),abs(amount-10.)));
      float contourWidth = clamp(fwidth(amount)*.65,.02,.25);
      // Only a positive fragment IN FRONT OF real negative relief is opened.
      // Exact center-texel coverage preserves holes; feather probes alone are filtered.
      vec2 screenUV=gl_FragCoord.xy/uDecreaseSize;
      float negativeCoverage=texelFetch(uDecreaseTexture,ivec2(gl_FragCoord.xy),0).a;
      float negativeDepth=texture2D(uDecreaseDepth,screenUV).r;
      float separation=viewDistance(negativeDepth)-viewDistance(gl_FragCoord.z);
      bool obscuresDecrease=vRelief.z>0.0 && negativeCoverage>.5 && separation>.0001;
      ${ghost?'if(!obscuresDecrease)discard;':'if(obscuresDecrease)discard;'}
      float changeContour = amount > .5 ? 1. - smoothstep(contourWidth,contourWidth*2.0,contourDistance) : 0.;
      vec3 contourInk = deltaRadiance > 0. ? vec3(1.,.82,.42) : vec3(.45,.77,1.);
      vec3 encodedColor = dataInk * reliefShade + vec3(sheen) + contourInk*changeContour*.16;
      // Compress the whole RGB vector together to preserve hue in highlights.
      float peakChannel = max(encodedColor.r,max(encodedColor.g,encodedColor.b));
      gl_FragColor.rgb = encodedColor / max(1.,peakChannel);
      ${ghost?`// Feather only INSIDE real overlap, from fully opaque gold to a
      // substantial gold veil. Narrow projected valleys use a smaller radius.
      vec2 radius=vec2(uFeatherPixels)/uDecreaseSize;
      float coarseSupport=min(min(negativeSupport(screenUV+vec2(radius.x,0.)),
        negativeSupport(screenUV-vec2(radius.x,0.))),min(negativeSupport(screenUV+vec2(0.,radius.y)),
        negativeSupport(screenUV-vec2(0.,radius.y))));
      radius*=mix(.25,1.,smoothstep(.25,.8,coarseSupport));
      vec2 diagonal=radius*.70710678;
      float support=(negativeSupport(screenUV+vec2(radius.x,0.))
        +negativeSupport(screenUV-vec2(radius.x,0.))
        +negativeSupport(screenUV+vec2(0.,radius.y))
        +negativeSupport(screenUV-vec2(0.,radius.y))
        +negativeSupport(screenUV+diagonal)+negativeSupport(screenUV-diagonal)
        +negativeSupport(screenUV+vec2(diagonal.x,-diagonal.y))
        +negativeSupport(screenUV+vec2(-diagonal.x,diagonal.y)))*.125;
      float edgeFeather=smoothstep(.5,1.,support);
      float negativeLevel=texelFetch(uDecreaseTexture,ivec2(gl_FragCoord.xy),0).r;
      float reveal=edgeFeather*smoothstep(0.,1.,negativeLevel)*smoothstep(0.,.24,separation);
      // A restrained neutral reflection transmits the real blue behind gold
      // without cutting a deeper opening or repainting the foreground blue.
      // Only the already-revealed overlap changes; its original sheen remains.
      float veilLuma=dot(gl_FragColor.rgb,vec3(.2126,.7152,.0722));
      vec3 neutralVeil=vec3(veilLuma*.42)+vec3(1.,.82,.55)*sheen;
      gl_FragColor.rgb=mix(gl_FragColor.rgb,neutralVeil,reveal*.85);
      gl_FragColor.a=1.0-.72*reveal;`:''}
    `);
  };
  material.customProgramCacheKey = () => ghost?'night-print-balanced-view-1':'night-print-fixed-baseline-study-8';
  return material;
}

function createDecreaseMask(geometry){
  const material=new THREE.ShaderMaterial({uniforms:{uReliefRatio:reliefRatio},depthWrite:true,depthTest:true,side:THREE.DoubleSide,toneMapped:false,
    vertexShader:`varying float vSignedHeight;
      void main(){vSignedHeight=position.z;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
    fragmentShader:`varying float vSignedHeight;uniform float uReliefRatio;
      void main(){if(vSignedHeight>=0.0)discard;float level=clamp(-vSignedHeight/(.45*uReliefRatio),0.0,1.0);gl_FragColor=vec4(level,0.0,0.0,1.0);}`});
  const mask=new THREE.Mesh(geometry,material);mask.frustumCulled=false;mask.matrixAutoUpdate=false;
  return mask;
}
function renderDecreaseMask(){
  if(!decreaseMaskMesh||!group)return;
  group.updateMatrixWorld();decreaseMaskMesh.matrix.copy(group.matrixWorld);
  const previousTarget=renderer.getRenderTarget(),previousAlpha=renderer.getClearAlpha();
  renderer.getClearColor(maskClearColor);
  try{renderer.setRenderTarget(decreaseTarget);renderer.setClearColor(0,0);renderer.clear();renderer.render(decreaseScene,camera);}
  finally{renderer.setRenderTarget(previousTarget);renderer.setClearColor(maskClearColor,previousAlpha);}
}
function resizeDecreaseMask(){
  renderer.getDrawingBufferSize(decreaseSize.value);
  featherPixels.value=12*renderer.getPixelRatio();
  decreaseTarget.setSize(decreaseSize.value.x,decreaseSize.value.y);
}

function createDatumSurface(geometry){
  // Share the actual observed topology and current positions with the relief.
  // Only this guide's vertex shader projects to zero; observations stay intact.
  const material=new THREE.ShaderMaterial({transparent:true,depthWrite:false,depthTest:true,side:THREE.DoubleSide,toneMapped:false,
    vertexShader:`varying vec2 vDatumXY; varying float vSignedHeight;
      void main(){vDatumXY=position.xy;vSignedHeight=position.z;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position.xy,0.0,1.0);}`,
    fragmentShader:`varying vec2 vDatumXY; varying float vSignedHeight;
      void main(){
        // Evaluate derivatives for the full fragment quad before discarding
        // the part on or above zero, including at a mixed-sign triangle edge.
        float axis=(vDatumXY.x+vDatumXY.y)*1.65;
        float crossAxis=(vDatumXY.x-vDatumXY.y)*1.65;
        float width=max(fwidth(axis),.001);
        float heightWidth=max(fwidth(vSignedHeight),.000001);
        // Zero is the geometric datum. The color legend's 0.5 threshold is
        // deliberately NOT used to classify a region as below the datum.
        if(vSignedHeight>=0.0)discard;
        float lineDistance=abs(fract(axis)-.5);
        float hatch=(1.0-smoothstep(width*.40,width*1.05,lineDistance))*step(fract(crossAxis),.34);
        float rim=1.0-smoothstep(heightWidth*.30,heightWidth*1.50,-vSignedHeight);
        float alpha=max(hatch*.58,rim*.82);
        if(alpha<.025)discard;
        gl_FragColor=vec4(.38,.86,1.,alpha);
      }`});
  const datum=new THREE.Mesh(geometry,material);datum.frustumCulled=false;datum.renderOrder=3;
  return datum;
}

const renderer=new THREE.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
renderer.setPixelRatio(Math.min(devicePixelRatio,1.65));renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.AgXToneMapping;renderer.toneMappingExposure=1.24;
renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;host.append(renderer.domElement);
const decreaseTarget=new THREE.WebGLRenderTarget(1,1,{minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter,depthBuffer:true,stencilBuffer:false});
decreaseTarget.depthTexture=new THREE.DepthTexture(1,1,THREE.UnsignedIntType);
decreaseTarget.depthTexture.minFilter=THREE.NearestFilter;decreaseTarget.depthTexture.magFilter=THREE.NearestFilter;
decreaseTexture.value=decreaseTarget.texture;decreaseDepth.value=decreaseTarget.depthTexture;
const decreaseScene=new THREE.Scene(),maskClearColor=new THREE.Color();let decreaseMaskMesh=null;
const scene=new THREE.Scene();scene.background=new THREE.Color('#080b10');
const camera=new THREE.PerspectiveCamera(36,1,cameraRange.value.x,cameraRange.value.y);camera.up.set(0,0,1);
const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.enablePan=false;controls.minPolarAngle=.18;controls.maxPolarAngle=Math.PI*.47;
const pmrem=new THREE.PMREMGenerator(renderer),room=new RoomEnvironment();scene.environment=pmrem.fromScene(room,.04).texture;scene.environmentIntensity=.16;room.dispose();pmrem.dispose();
scene.add(new THREE.HemisphereLight(0xcdd0d6,0x17191c,.65));
for(const [intensity,xyz] of [[3.3,[-5,-2,10]],[1.6,[3,8,10]],[2,[8,0,6]],[.75,[-2,-10,5]],[1.2,[0,-6,-4]]]){const lamp=new THREE.DirectionalLight(0xf0f2f4,intensity);lamp.position.set(...xyz);scene.add(lamp);}
const floor=new THREE.Mesh(new THREE.PlaneGeometry(200,200),new THREE.MeshBasicMaterial({map:charcoalGround(),toneMapped:false}));scene.add(floor);
let group,body,model,base,interaction,region,guide,prepared,indexRef,boundaries=[],labels=[],sample={},progress=0,playing=false,lastTime=null,generation=0,manifest;
let decreasePin=null;
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const names={seoul:'서울',busan:'부산',jeju:'제주'};
const dispose=object=>{const geometries=new Set(),materials=new Set();object?.traverse(item=>{if(item.geometry)geometries.add(item.geometry);if(Array.isArray(item.material))item.material.forEach(m=>materials.add(m));else if(item.material)materials.add(item.material);});geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());};
function line(positions,color,width=1,opacity=.6){const geometry=new LineSegmentsGeometry().setPositions(positions instanceof Float32Array?positions:new Float32Array(positions));const material=new LineMaterial({color,linewidth:width,transparent:true,opacity,depthWrite:false,toneMapped:false});const result=new LineSegments2(geometry,material);result.frustumCulled=false;group.add(result);return result;}
function refreshBoundary(snapshot){
 if(indexRef===snapshot.indices)return;indexRef=snapshot.indices;
 for(const item of boundaries){group.remove(item.line);dispose(item.line);}boundaries=[];
 prepared=prepareDistrictBoundaries(base,snapshot,interaction);
 for(const district of prepared?.districts||[])if(district.positions.length){const stroke=line(district.positions,0xe2ebf1,1,.42);stroke.geometry.attributes.instanceStart.data.setUsage(THREE.DynamicDrawUsage);boundaries.push({id:district.id,line:stroke});}
}
function draw(value){
 const geometry=body.geometry;geometry.attributes.position.array.set(value.positions);geometry.attributes.position.needsUpdate=true;
 geometry.attributes.materialHeight.array.set(value.z);geometry.attributes.materialHeight.needsUpdate=true;
 const field=geometry.attributes.changeField.array;
 for(let i=0;i<value.z.length;i++){field[i*2]=value.gain[i];field[i*2+1]=value.loss[i];}
 geometry.attributes.changeField.needsUpdate=true;
 if(geometry.index.array!==value.indices)geometry.setIndex(new THREE.BufferAttribute(value.indices,1));geometry.computeVertexNormals();
 const snapshot=model.snapshots.find(item=>item.indices===value.indices);if(snapshot)refreshBoundary(snapshot);
 if(prepared){updateDistrictBoundaries(prepared,value.positions);for(const {line:stroke} of boundaries)stroke.geometry.attributes.instanceStart.data.needsUpdate=true;}
 if(decreasePin){const z=value.z[decreasePin.index];const positions=decreasePin.shaft.geometry.attributes.position;positions.setZ(1,z);positions.needsUpdate=true;decreasePin.tip.position.z=z;decreasePin.tip.visible=Math.abs(z)>.12*reliefRatio.value;}
 $('study-progress').value=Math.round(progress*1000);$('study-phase').textContent=progress===0?'출발선 · 첫 관측과의 차이는 아직 없습니다':progress===1?'변화가 남은 표면':'같은 자리의 빛이 형태로 바뀝니다';
 renderer.domElement.dataset.progress=String(progress);renderer.domElement.dataset.region=region.id;
 renderer.domElement.setAttribute('aria-label',`${names[region.id]} 첫 관측 대비 빛 변화 입체. 기준보다 늘어난 곳은 위로, 줄어든 곳은 아래로 움직입니다.`);
}
function setProgress(next){progress=Math.max(0,Math.min(1,next));sample=sampleBaselineMotion(model.motions[0],progress,sample);draw(sample);}
function projectLabels(){
 if(!group||!sample.positions)return;
 const rect=host.getBoundingClientRect(),placed=[];const point=new THREE.Vector3();
 if(decreasePin){point.set(decreasePin.x,decreasePin.y,0).add(group.position).project(camera);const x=(point.x+1)*rect.width/2,y=(1-point.y)*rect.height/2;decreasePin.label.style.transform=`translate(${x}px,${y-12}px) translate(-50%,-100%)`;decreasePin.label.hidden=progress<.05;placed.push({l:x-63,r:x+63,t:y-55,b:y-8});}
 for(const item of labels){const z=sample.z[item.nearest];point.set(item.x,item.y,z+.12).add(group.position).project(camera);const ax=(point.x+1)*rect.width/2,ay=(1-point.y)*rect.height/2;
  const w=item.node.offsetWidth||55,h=22;let chosen=null;
  for(const dy of [0,-25,25,-50,50]){const r={l:ax-w/2,r:ax+w/2,t:ay-h+dy,b:ay+dy};if(r.l<14||r.r>rect.width-14||r.t<130||r.b>rect.height-48)continue;if(placed.some(q=>r.l<q.r+4&&r.r>q.l-4&&r.t<q.b+3&&r.b>q.t-3))continue;chosen=r;break;}
  item.node.hidden=!chosen||point.z< -1||point.z>1;if(!chosen)continue;placed.push(chosen);item.node.style.transform=`translate(${ax}px,${chosen.b}px) translate(-50%,-100%)`;
 }
}
function fit(){if(!model)return;
 // Shift the full Jeju composition upward without moving islands or cropping data.
 const {width,height}=host.getBoundingClientRect(),offsetY=(width<700?-40:0)+(region?.id==='jeju'?height*.08:0);
 if(offsetY)camera.setViewOffset(width,height,0,offsetY,width,height);else camera.clearViewOffset();camera.updateProjectionMatrix();
 const bounds=new THREE.Box3();for(const snapshot of model.snapshots)for(let i=0;i<snapshot.z.length;i++)if(snapshot.observed[i])bounds.expandByPoint(new THREE.Vector3(snapshot.positions[i*3],snapshot.positions[i*3+1],snapshot.z[i]));
 const center=bounds.getCenter(new THREE.Vector3());group.position.set(-center.x,-center.y,0);const radius=bounds.getBoundingSphere(new THREE.Sphere()).radius;
 const vfov=THREE.MathUtils.degToRad(camera.fov),hfov=2*Math.atan(Math.tan(vfov/2)*camera.aspect),distance=radius/Math.sin(Math.min(vfov,hfov)/2)*.93;
 controls.target.set(0,0,0);camera.position.copy(controls.target).addScaledVector(new THREE.Vector3(0,-Math.cos(THREE.MathUtils.degToRad(studyElevation)),Math.sin(THREE.MathUtils.degToRad(studyElevation))),distance);controls.minDistance=distance*.45;controls.maxDistance=distance*1.7;controls.update();}
async function load(id){const request=++generation;playing=false;$('study-status').textContent='실제 관측으로 변화 표면을 만들고 있습니다.';
 try{const selected=manifest.regions.find(r=>r.id===id),frames=[...selected.webgl.frames.absolute].sort((a,b)=>a.year-b.year),first=frames[0],last=frames.at(-1);
  const [fixed,from,to,geography]=await Promise.all([packet(selected.webgl.static_url),packet(first.url),packet(last.url),fetch(selected.interaction_url).then(r=>{if(!r.ok)throw Error('Geography unavailable');return r.json();})]);if(request!==generation)return;
  const transformed=createBaselineSequence(createSurfaceSequence(fixed,[from,to]),{heightScale:baselineHeightScale.value});if(!transformed)throw Error('Cannot compare the same observed coverage');
  if(group){scene.remove(group);dispose(group);}group=new THREE.Group();scene.add(group);model=transformed;baselineHeightScale.value=model.heightScale;base=fixed;interaction=geography;region=selected;guide=locationGuide(base,selected.webgl.district_anchors,id);sample={};indexRef=null;prepared=null;boundaries=[];
  const initial=model.snapshots[0],geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(initial.positions.slice(),3).setUsage(THREE.DynamicDrawUsage));geometry.setIndex(new THREE.BufferAttribute(initial.indices,1));
  geometry.setAttribute('lightField',new THREE.BufferAttribute(new Float32Array(initial.z.length*3),3));geometry.setAttribute('materialHeight',new THREE.BufferAttribute(initial.z.slice(),1).setUsage(THREE.DynamicDrawUsage));geometry.setAttribute('changeField',new THREE.BufferAttribute(new Float32Array(initial.z.length*2),2).setUsage(THREE.DynamicDrawUsage));geometry.computeVertexNormals();
  body=new THREE.Mesh(geometry,surfaceMaterial());body.frustumCulled=false;group.add(body);
  const ghost=new THREE.Mesh(geometry,surfaceMaterial(true));ghost.frustumCulled=false;ghost.renderOrder=2;group.add(ghost);
  group.add(createDatumSurface(geometry));
  if(decreaseMaskMesh){decreaseScene.remove(decreaseMaskMesh);decreaseMaskMesh.material.dispose();}
  decreaseMaskMesh=createDecreaseMask(geometry);decreaseScene.add(decreaseMaskMesh);
  // The thin footprint is a datum, never a second opaque observation surface.
  const flat=[];let offset=0;for(const length of base.outline_lengths){for(let i=1;i<length;i++)flat.push(base.outline_points[(offset+i-1)*2],base.outline_points[(offset+i-1)*2+1],0,base.outline_points[(offset+i)*2],base.outline_points[(offset+i)*2+1],0);offset+=length;}line(flat,0xd4e3ec,1.4,.64);
  const {minX,maxX,minY,maxY}=guide.bounds,margin=.65;
  line([minX-margin,minY-margin,0,maxX+margin,minY-margin,0,maxX+margin,minY-margin,0,maxX+margin,maxY+margin,0,maxX+margin,maxY+margin,0,minX-margin,maxY+margin,0,minX-margin,maxY+margin,0,minX-margin,minY-margin,0],0xd5e7f2,1.2,.58);
  floor.position.z=Math.min(...model.snapshots[1].z)-1.5;
  $('study-labels').replaceChildren();labels=[];decreasePin=null;
  let minimum=-1;for(let i=0;i<initial.z.length;i++)if(initial.observed[i]&&(minimum<0||model.snapshots[1].deltaRadiance[i]<model.snapshots[1].deltaRadiance[minimum]))minimum=i;
  if(minimum>=0&&model.snapshots[1].deltaRadiance[minimum]<-.5){
   const x=initial.positions[minimum*3],y=initial.positions[minimum*3+1];
   const datumGeometry=new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x-.65,y,0),new THREE.Vector3(x+.65,y,0)]);
   const datum=new THREE.Line(datumGeometry,new THREE.LineDashedMaterial({color:0xf1f6fa,dashSize:.09,gapSize:.07,depthTest:false,transparent:true,opacity:.9,toneMapped:false}));datum.computeLineDistances();datum.renderOrder=9;group.add(datum);
   const shaft=new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x,y,0),new THREE.Vector3(x,y,0)]),new THREE.LineBasicMaterial({color:0x8bc7ff,depthTest:false,transparent:true,opacity:.9,toneMapped:false}));shaft.renderOrder=9;group.add(shaft);
   const tip=new THREE.Mesh(new THREE.ConeGeometry(.085,.23,12),new THREE.MeshBasicMaterial({color:0x8bc7ff,depthTest:false}));tip.rotation.x=-Math.PI/2;tip.position.set(x,y,0);tip.renderOrder=10;group.add(tip);
   const label=document.createElement('div');label.className='study-reference';label.innerHTML='출발 높이<span>기준보다 어두워진 자리</span>';$('study-labels').append(label);decreasePin={index:minimum,x,y,shaft,tip,label};
  }
  for(const anchor of selected.webgl.district_anchors){let nearest=-1,dist=Infinity;for(let i=0;i<initial.z.length;i++)if(initial.observed[i]){const d=(initial.positions[i*3]-anchor.xyz[0])**2+(initial.positions[i*3+1]-anchor.xyz[1])**2;if(d<dist){nearest=i;dist=d;}}if(nearest<0)continue;
   const node=document.createElement('button');node.className='study-name';node.textContent=anchor.name;node.addEventListener('click',()=>{for(const item of boundaries){item.line.material.linewidth=item.id===String(anchor.id)?2.8:1;item.line.material.opacity=item.id===String(anchor.id)?1:.28;}$('study-location').textContent=anchor.name+' · 안쪽의 솟은 부분과 파인 부분을 보세요';});$('study-labels').append(node);labels.push({node,nearest,x:anchor.xyz[0],y:anchor.xyz[1]});}
  $('study-region').textContent=names[id];$('study-period').textContent=`${manifest.period?.labels?.[String(first.year)]||first.year} → ${manifest.period?.labels?.[String(last.year)]||last.year}`;$('study-basis').textContent='밝은 테두리 = 첫 관측과 차이가 없는 기준면';$('study-location').textContent='지역 이름을 누르면 그 경계를 짚어 줍니다';
  document.querySelectorAll('[data-region]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.region===id)));$('study-status').textContent='';fit();setProgress(reduced.matches?1:0);playing=!reduced.matches;lastTime=null;$('study-replay').textContent=playing?'멈춰 보기':'변화 다시 보기';
 }catch(error){console.error('Change study unavailable',error);$('study-status').textContent='같은 관측 범위를 비교할 수 없어 이 시안을 표시하지 못했습니다.';}
}
new ResizeObserver(()=>{const {width,height}=host.getBoundingClientRect();renderer.setSize(width,height,false);resizeDecreaseMask();camera.aspect=width/height;camera.updateProjectionMatrix();fit();}).observe(host);
$('study-replay').addEventListener('click',()=>{if(!model)return;if(playing){playing=false;$('study-replay').textContent='계속 보기';}else{if(progress>=1)setProgress(0);playing=true;lastTime=null;$('study-replay').textContent='멈춰 보기';}});
$('study-baseline').addEventListener('click',()=>{if(!model)return;playing=false;setProgress(0);$('study-replay').textContent='변화 보기';});
$('study-progress').addEventListener('input',()=>{if(!model)return;playing=false;setProgress(Number($('study-progress').value)/1000);$('study-replay').textContent=progress>=1?'변화 다시 보기':'계속 보기';});
$('study-reset').addEventListener('click',fit);document.querySelectorAll('[data-region]').forEach(button=>button.addEventListener('click',()=>load(button.dataset.region)));
renderer.setAnimationLoop(time=>{const dt=lastTime===null?0:Math.min(100,time-lastTime);lastTime=time;if(playing&&model){setProgress(progress+dt/6500);if(progress>=1){playing=false;$('study-replay').textContent='변화 다시 보기';}}controls.update();projectLabels();renderDecreaseMask();renderer.render(scene,camera);});
try{const response=await fetch('./data/manifest.json');if(!response.ok)throw Error('Manifest unavailable');manifest=await response.json();await load('seoul');}catch(error){console.error(error);$('study-status').textContent='관측 자료를 불러오지 못했습니다.';}
