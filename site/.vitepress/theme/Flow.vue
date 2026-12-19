<script setup lang="ts">
// The path of a piece of work through MARIE. Read from the end, the first letters of the five English words give
// the name.
const props = defineProps<{ english?: boolean }>();
const stages = [
  { letter: 'E', word: 'Estimates', german: 'Angebot', text: 'Sie wissen, was Sie verdienen werden.', textEn: 'You know what you will earn.' },
  { letter: 'I', word: 'Invoices', german: 'Rechnung', text: 'Sie haben Ihr Geld verlangt.', textEn: 'You asked for your money.' },
  { letter: 'R', word: 'Receipts', german: 'Beleg', text: 'Zu jedem Euro gibt es ein Dokument.', textEn: 'Every euro has a piece of paper.' },
  { letter: 'A', word: 'Accounting', german: 'Buchhaltung', text: 'Die Bücher sind gemacht.', textEn: 'Your books are done.' },
  { letter: 'M', word: 'Money', german: 'Geld', text: 'Sie wissen, was Ihnen gehört und was dem Finanzamt.', textEn: 'You know what is yours and what belongs to the tax office.' },
];
</script>

<template>
  <ol class="m-flow">
    <li v-for="stage in stages" :key="stage.letter">
      <span class="m-flow-letter" aria-hidden="true">{{ stage.letter }}</span>
      <span class="m-flow-name">{{ props.english ? stage.word : stage.german }}</span>
      <span v-if="!props.english" class="m-flow-word">{{ stage.word }}</span>
      <span class="m-flow-text">{{ props.english ? stage.textEn : stage.text }}</span>
    </li>
  </ol>
</template>
