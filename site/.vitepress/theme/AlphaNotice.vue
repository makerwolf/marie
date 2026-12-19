<script setup lang="ts">
import { computed } from 'vue';
import { useData, withBase } from 'vitepress';

// Above every handbook page: what the README says about the state of MARIE, in its words.
const { page } = useData();
const shown = computed(() => page.value.relativePath.startsWith('handbuch/'));
</script>

<template>
  <aside v-if="shown" class="m-alpha" aria-label="Stand von MARIE">
    <strong>Alpha, nicht für die echte Buchhaltung bereit.</strong>
    MARIE wurde mit Testdaten geprüft. Nichts hier wurde von einer Steuerberaterin oder einem Steuerberater geprüft;
    MARIE ist keine Steuerberatung.
    <a :href="withBase('/mitmachen')">Rückmeldungen sind willkommen.</a>
  </aside>
</template>
