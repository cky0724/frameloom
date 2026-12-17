<template>
  <canvas ref="beamCanvas" class="beamBackdrop" aria-hidden="true" />
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const props = withDefaults(defineProps<{ beams?: number; color?: string }>(), {
  beams: 5,
  color: "#ffb454",
});

interface Beam { x: number; width: number; alpha: number; phase: number; speed: number }

const beamCanvas = ref<HTMLCanvasElement>();
const pointer = { x: 0.5 };
let context: CanvasRenderingContext2D | null = null;
let resizeObserver: ResizeObserver | undefined;
let reducedMotion: MediaQueryList | undefined;
let animationFrame = 0;
let startTime = 0;
let width = 0;
let height = 0;
let pixelRatio = 1;
let beams: Beam[] = [];

function seed() {
  beams = Array.from({ length: props.beams }, (_, index) => ({
    x: (index + 0.5) / props.beams,
    width: 70 + Math.random() * 130,
    alpha: 0.045 + Math.random() * 0.06,
    phase: Math.random() * Math.PI * 2,
    speed: 0.18 + Math.random() * 0.28,
  }));
}

function draw(now: number) {
  if (!context || !width || !height) return;
  const time = (now - startTime) / 1000;
  context.clearRect(0, 0, width, height);
  for (const beam of beams) {
    // ACT: 光束缓慢摆动并轻微跟随指针，用横向渐变实现软边，不画硬线条。
    const center = (beam.x + Math.sin(time * beam.speed + beam.phase) * 0.06 + (pointer.x - 0.5) * 0.08) * width;
    const gradient = context.createLinearGradient(center - beam.width, 0, center + beam.width, 0);
    gradient.addColorStop(0, "transparent");
    gradient.addColorStop(0.5, props.color);
    gradient.addColorStop(1, "transparent");
    context.globalAlpha = beam.alpha;
    context.fillStyle = gradient;
    context.fillRect(center - beam.width, 0, beam.width * 2, height);
  }
  context.globalAlpha = 1;
}

function resize() {
  const canvas = beamCanvas.value;
  if (!canvas) return;
  width = canvas.clientWidth;
  height = canvas.clientHeight;
  if (!width || !height) {
    cancelAnimationFrame(animationFrame);
    animationFrame = 0;
    return;
  }
  pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  context?.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  if (!beams.length) seed();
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
  if (!width || !height) return;
  draw(performance.now());
  if (!document.hidden && !reducedMotion?.matches) animationFrame = requestAnimationFrame(tick);
}

onMounted(() => {
  const canvas = beamCanvas.value;
  if (!canvas) return;
  context = canvas.getContext("2d");
  if (!context) return;
  startTime = performance.now();
  reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  document.addEventListener("visibilitychange", sync);
  reducedMotion.addEventListener("change", sync);
  canvas.parentElement?.addEventListener("pointermove", (event) => {
    const bounds = canvas.getBoundingClientRect();
    pointer.x = bounds.width ? (event.clientX - bounds.left) / bounds.width : 0.5;
  }, { passive: true });
  resize();
  sync();
});

onBeforeUnmount(() => {
  cancelAnimationFrame(animationFrame);
  resizeObserver?.disconnect();
  document.removeEventListener("visibilitychange", sync);
  reducedMotion?.removeEventListener("change", sync);
});
</script>

<style scoped>
.beamBackdrop {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>