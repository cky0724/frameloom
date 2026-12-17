<template>
  <canvas ref="fieldCanvas" class="particleBackdrop" aria-hidden="true" />
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const props = withDefaults(defineProps<{ count?: number; color?: string; linkDistance?: number; speed?: number }>(), {
  count: 54,
  color: "#ffb454",
  linkDistance: 128,
  speed: 0.32,
});

interface Particle { x: number; y: number; vx: number; vy: number; size: number; alpha: number }

const fieldCanvas = ref<HTMLCanvasElement>();
const pointer = { x: -9999, y: -9999 };
let context: CanvasRenderingContext2D | null = null;
let resizeObserver: ResizeObserver | undefined;
let reducedMotion: MediaQueryList | undefined;
let animationFrame = 0;
let width = 0;
let height = 0;
let pixelRatio = 1;
let particles: Particle[] = [];

function seed() {
  particles = Array.from({ length: props.count }, () => ({
    x: Math.random() * width,
    y: Math.random() * height,
    vx: (Math.random() - 0.5) * props.speed,
    vy: (Math.random() - 0.5) * props.speed,
    size: 1 + Math.random() * 1.6,
    alpha: 0.25 + Math.random() * 0.45,
  }));
}

function resize() {
  const canvas = fieldCanvas.value;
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
  if (!particles.length) seed();
  draw();
}

function draw() {
  if (!context || !width || !height) return;
  context.clearRect(0, 0, width, height);
  for (const particle of particles) {
    particle.x += particle.vx;
    particle.y += particle.vy;
    if (particle.x < 0 || particle.x > width) particle.vx *= -1;
    if (particle.y < 0 || particle.y > height) particle.vy *= -1;
    // ACT: 指针靠近时粒子被推开，形成可感知的互动而不用拦截事件。
    const dx = particle.x - pointer.x;
    const dy = particle.y - pointer.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 110 && distance > 0) {
      particle.x += (dx / distance) * 1.1;
      particle.y += (dy / distance) * 1.1;
    }
    context.globalAlpha = particle.alpha;
    context.fillStyle = props.color;
    context.beginPath();
    context.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2);
    context.fill();
  }
  context.globalAlpha = 1;
  context.strokeStyle = props.color;
  context.lineWidth = 0.6;
  for (let i = 0; i < particles.length; i++) {
    for (let j = i + 1; j < particles.length; j++) {
      const a = particles[i]!;
      const b = particles[j]!;
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (distance < props.linkDistance) {
        context.globalAlpha = (1 - distance / props.linkDistance) * 0.22;
        context.beginPath();
        context.moveTo(a.x, a.y);
        context.lineTo(b.x, b.y);
        context.stroke();
      }
    }
  }
  context.globalAlpha = 1;
}

function tick() {
  animationFrame = 0;
  if (document.hidden || reducedMotion?.matches) return;
  draw();
  animationFrame = requestAnimationFrame(tick);
}

function sync() {
  cancelAnimationFrame(animationFrame);
  animationFrame = 0;
  if (!width || !height) return;
  draw();
  if (!document.hidden && !reducedMotion?.matches) animationFrame = requestAnimationFrame(tick);
}

onMounted(() => {
  const canvas = fieldCanvas.value;
  if (!canvas) return;
  context = canvas.getContext("2d");
  if (!context) return;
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
.particleBackdrop {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>