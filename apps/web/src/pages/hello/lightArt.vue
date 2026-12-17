<template>
  <div class="lightArt" aria-hidden="true">
    <canvas ref="glCanvas" />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

// ACT: 取提示词 LOOK[3]（The Sun）的暖色，与暗房暖光呼应；球体大小恒定，只做自转与沸腾，不接受任何输入。
const look = {
  c0: [1, 0.26, 0.01],
  c1: [2.3, 1, 0.12],
  c2: [3.6, 2.9, 1.3],
  glow: [1.8, 0.68, 0.1],
  gI: 1,
  freq: 3.4,
  warp: 1.1,
  cells: 0,
  gas: 0,
  shell: 0,
  boil: 1.1,
};
const radius = 0.17;
const centerY = 0.13;
const spin = 0.22;
const fadeDuration = 500;
const maxPixelRatio = 1.5;
const uniformNames = ["res", "sc", "rad", "cx", "cy", "fade", "t", "evo", "rot", "blur", "starX", "freq", "warp", "cells", "gas", "shell", "gI", "flick", "c0", "c1", "c2", "glow"];

const vertexSource = `attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}`;
const fragmentSource = `precision highp float;
uniform vec2 res;
uniform float sc, rad, cx, cy, fade, t, evo, rot, blur, starX, freq, warp, cells, gas, shell, gI, flick;
uniform vec3 c0, c1, c2, glow;
float h(vec3 p){ p = fract(p*.3183099 + .1); p *= 17.; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float n3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.-2.*f);
  return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x), mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x), f.y),
             mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x), mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x), f.y), f.z); }
float fbm(vec3 p){ float a=.5, s=0.; for(int i=0;i<5;i++){ s+=a*n3(p); p=p*2.03+vec3(1.7,9.2,3.1); a*=.5; } return s; }
vec3 stars(vec2 uv){
  vec2 q = (uv + vec2(starX, 0.))*34., id = floor(q), f = fract(q)-.5;
  float r = fract(sin(dot(id,vec2(127.1,311.7)))*43758.5453);
  vec2 o = vec2(fract(r*17.3),fract(r*91.7))-.5;
  float tw = .55+.45*sin(t*(.7+r*1.8)+r*40.);
  vec2 g = f-o*.7; g.x *= 1./(1.+blur*7.);
  return vec3(smoothstep(.975,1.,r)*smoothstep(.06,.0,length(g))*tw*.55);
}
void main(){
  vec2 uv = (gl_FragCoord.xy - .5*res)/res.y, p = (uv - vec2(cx, cy))/sc;
  float d = length(p), e = max(d-rad, 0.);
  vec3 col = stars(uv);

  // tight halo that ends completely a short way off the ball, the page stays pure black
  vec2 dir = p/max(d,1e-4);
  float rays = .72 + .56*fbm(vec3(dir*2.4, evo*.5));
  float hal = exp(-e/(rad*.11))*smoothstep(rad*.6, rad*.12, e);
  col += glow*gI*.7*hal*rays*flick;

  // soft pool of light under the ball, standing in for the reference's contact shadow
  float py = (p.y + rad + .065)/.0135, px = p.x/(rad*1.02);
  float pool = max(0., 1.-px*px) * exp(-py*py);
  col += glow*min(gI,1.)*.1*pool*pool;

  if(d < rad + .02){
    float k = min(d/rad, 1.);
    vec3 nrm = vec3(p/rad, sqrt(max(1.-k*k, 0.)));
    float cr = cos(rot), sr = sin(rot);
    vec3 n = vec3(nrm.x*cr + nrm.z*sr, nrm.y, -nrm.x*sr + nrm.z*cr);
    // spinning fast smears the surface along its axis of rotation
    float sq = 1./(1.+blur*3.2);
    vec3 q = vec3(n.x*sq, n.y, n.z*sq);
    float w1 = fbm(q*freq + vec3(0.,0.,evo*.28)), w2 = fbm(q*freq*.9 + 7. - vec3(evo*.22,0.,0.));
    float v = fbm(q*freq*1.7 + warp*2.2*vec3(w1, w2, w1-w2));
    float vein = 1.-abs(2.*fbm(q*freq*1.5 + warp*1.3*vec3(w2, w1, 0.))-1.);
    vein = pow(vein, 9.);
    float s = smoothstep(.24,.76,v);
    s = mix(s, clamp(vein*1.25 + s*.14,0.,1.), cells);
    vec3 c = mix(c0, c1, smoothstep(.0,.55,s));
    c = mix(c, c2, smoothstep(.5,1.,s));
    float mu = nrm.z;
    if(shell > .001){
      // planetary nebula: a hot point, a teal cavity and a filament shell seen through the ball
      vec3 sh = c0 + c1*smoothstep(.95,.3,k)*(.25+v*1.2);
      float fil = smoothstep(.5,.82,k)*smoothstep(1.,.8,k)*pow(v+.32,3.)*3.2;
      sh += c2*fil + vec3(3.5,4.,5.)*exp(-k*k/.012);
      c = mix(c, sh, shell);
    } else {
      c *= mix(mix(.34, .8, gas), 1., pow(mu,.5));
    }
    c += glow*pow(1.-mu,2.6)*.42*min(gI,1.)*(1.-gas);
    float edge = smoothstep(1., .985, k);
    float soft = smoothstep(1., .58, k + (fbm(q*3.4 + evo*.1)-.5)*.62) * smoothstep(1., .9, k);
    float a = mix(edge, soft, gas);
    col = mix(col, c, a);
  }
  col = 1. - exp(-col*1.15);
  gl_FragColor = vec4(pow(col, vec3(.4545))*fade, 1.);
}`;

const glCanvas = ref<HTMLCanvasElement>();
const uniforms: Record<string, WebGLUniformLocation | null> = {};
let gl: WebGLRenderingContext | null = null;
let resizeObserver: ResizeObserver | undefined;
let reducedMotion: MediaQueryList | undefined;
let animationFrame = 0;
let startTime = 0;
let lastTime = 0;
let rotation = 0;
let evolution = 0;
let scale = 1;
let offsetX = 0;

function compile(type: number, source: string) {
  const shader = gl?.createShader(type);
  if (!gl || !shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
}

function setup() {
  if (!gl) return false;
  const vertex = compile(gl.VERTEX_SHADER, vertexSource);
  const fragment = compile(gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return false;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const attribute = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(attribute);
  gl.vertexAttribPointer(attribute, 2, gl.FLOAT, false, 0, 0);
  for (const name of uniformNames) uniforms[name] = gl.getUniformLocation(program, name);
  return true;
}

function draw(now: number) {
  const canvas = glCanvas.value;
  if (!gl || !canvas) return;
  const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.05) : 0;
  lastTime = now;
  rotation += spin * dt;
  evolution += dt * look.boil;
  const time = (now - startTime) / 1000;
  gl.uniform2f(uniforms.res!, canvas.width, canvas.height);
  gl.uniform1f(uniforms.sc!, scale);
  gl.uniform1f(uniforms.rad!, radius);
  gl.uniform1f(uniforms.cx!, offsetX);
  gl.uniform1f(uniforms.cy!, centerY);
  gl.uniform1f(uniforms.fade!, Math.min(1, (now - startTime) / fadeDuration));
  gl.uniform1f(uniforms.t!, time);
  gl.uniform1f(uniforms.evo!, evolution);
  gl.uniform1f(uniforms.rot!, rotation);
  gl.uniform1f(uniforms.blur!, 0);
  gl.uniform1f(uniforms.starX!, 0);
  gl.uniform1f(uniforms.freq!, look.freq);
  gl.uniform1f(uniforms.warp!, look.warp);
  gl.uniform1f(uniforms.cells!, look.cells);
  gl.uniform1f(uniforms.gas!, look.gas);
  gl.uniform1f(uniforms.shell!, look.shell);
  gl.uniform1f(uniforms.gI!, look.gI);
  gl.uniform1f(uniforms.flick!, 1 + 0.1 * Math.sin(time * 2.1) + 0.06 * Math.sin(time * 5.3));
  gl.uniform3fv(uniforms.c0!, look.c0);
  gl.uniform3fv(uniforms.c1!, look.c1);
  gl.uniform3fv(uniforms.c2!, look.c2);
  gl.uniform3fv(uniforms.glow!, look.glow);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function resize() {
  const canvas = glCanvas.value;
  if (!gl || !canvas) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) {
    cancelAnimationFrame(animationFrame);
    animationFrame = 0;
    return;
  }
  const ratio = Math.min(window.devicePixelRatio || 1, maxPixelRatio);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  scale = Math.min(1, (width / height) * 1.5);
  // ACT: 球固定在右半区中心，全屏铺开时不会挡住左侧表单。
  offsetX = (width / height) * 0.25;
  gl.viewport(0, 0, canvas.width, canvas.height);
  draw(performance.now());
}

function tick(now: number) {
  animationFrame = 0;
  if (document.hidden || reducedMotion?.matches) return;
  draw(now);
  animationFrame = requestAnimationFrame(tick);
}

function sync() {
  cancelAnimationFrame(animationFrame);
  animationFrame = 0;
  const canvas = glCanvas.value;
  if (!gl || !canvas?.clientWidth || !canvas.clientHeight) return;
  // ACT: 减少动态效果时只画静止一帧，直接跳过入场淡入。
  if (reducedMotion?.matches) startTime = Math.min(startTime, performance.now() - fadeDuration);
  lastTime = 0;
  draw(performance.now());
  if (!document.hidden && !reducedMotion?.matches) animationFrame = requestAnimationFrame(tick);
}

onMounted(() => {
  const canvas = glCanvas.value;
  if (!canvas) return;
  gl = canvas.getContext("webgl", { antialias: false, alpha: false });
  // ACT: WebGL 不可用时保留样式层的光晕渐变，避免右侧出现纯黑空面板。
  if (!gl || !setup()) {
    gl = null;
    return;
  }
  reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  startTime = performance.now();
  resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  document.addEventListener("visibilitychange", sync);
  reducedMotion.addEventListener("change", sync);
  resize();
  sync();
});

onBeforeUnmount(() => {
  cancelAnimationFrame(animationFrame);
  resizeObserver?.disconnect();
  document.removeEventListener("visibilitychange", sync);
  reducedMotion?.removeEventListener("change", sync);
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  gl = null;
});
</script>

<style lang="scss" scoped>
.lightArt {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: radial-gradient(circle at 50% 43%, #2a1a10 0%, #120c08 42%, #000 100%);
  pointer-events: none;

  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
}
</style>