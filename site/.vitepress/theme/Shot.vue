<script setup lang="ts">
import { withBase } from 'vitepress';

// A screenshot of the application in the light and the dark look; the one that fits the reader's choice is shown.
// The files come from docs/assets/screenshots (site/scripts/screenshots.mjs).
defineProps<{ name: string; alt: string; phone?: boolean }>();
</script>

<template>
  <figure class="m-shot" :class="{ 'm-shot-phone': phone }">
    <div class="m-shot-frame">
      <img class="m-shot-light" :src="withBase(`/screenshots/light/${name}.webp`)" :alt="alt" loading="lazy" decoding="async" />
      <img class="m-shot-dark" :src="withBase(`/screenshots/dark/${name}.webp`)" :alt="alt" loading="lazy" decoding="async" />
    </div>
    <figcaption v-if="$slots.default"><slot /></figcaption>
  </figure>
</template>
