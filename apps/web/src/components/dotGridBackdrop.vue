<template>
  <canvas ref="gridCanvas" class="dotGridBackdrop" aria-hidden="true" />
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const props = withDefaults(defineProps<{ gap?: number; color?: string; radius?: number }>(), {
  gap: 28,
  color: "#ffb454",
  radius: 150,
});

const gridCanvas = ref<HTMLCanvasElement>();
const pointer = { x: -9999, y: -9999 };
let context: CanvasRenderingContext2D | null = null;
let resizeObserver: ResizeObserver | undefined;
let reducedMotion: MediaQueryList | undefined;
let animationFrame = 0;
let startTime = 0;
let width = 0;
let height = 0;
let pixelRatio = 1;

function draw(now: number) {
  if (!context || !width || !height) return;
  const time = (now - startTime) / 1000;
  context.clearRect(0, 0, width, height);
  context.fillStyle = props.color;
  for (let x = props.gap / 2; x < width; x += props.gap) {
    for (let y = props.gap / 2; y < height; y += props.gap) {
      const distance = Math.hypot(x - pointer.x, y - pointer.y);
      const proximity = Math.max(0, 1 - distance / props.radius);
      // ACT: 波纹让点阵缓慢起伏，指针附近额外点亮；规则网格与粒子的随机漂浮区分开。
      const wave = 0.5 + 0.5 * Math.sin(time * 0.9 + (x + y) * 0.012);
      context.globalAlpha = 0.06 + wave * 0.07 + proximity * 0.55;
      context.beginPath();
      context.arc(x, y, 1.1 + proximity * 1.4, 0, Math.PI * 2);
      context.fill();
    }
  }
  context.globalAlpha = 1;
}

function resize() {
  const canvas = gridCanvas.value;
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
  const canvas = gridCanvas.value;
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
    pointer.x = event.clientX - bounds.left;
    pointer.y = event.clientY - bounds.top;
  }, { passive: true });
  canvas.parentElement?.addEventListener("pointerleave", () => { pointer.x = -9999; pointer.y = -9999; }, { passive: true });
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
.dotGridBackdrop {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>