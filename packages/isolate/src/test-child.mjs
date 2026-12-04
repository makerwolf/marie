// A tiny child for the runner tests. It loads the child helper from the TypeScript source (Node strips the types), so the tests need no build.
import { runChild } from './child.ts';

const hold = [];

runChild({
  echo: (payload) => payload,
  sum: (payload) => payload.reduce((a, b) => a + b, 0),
  // Allocates and touches memory outside the V8 heap, like inflated data does.
  hog: async (payload) => {
    for (let i = 0; i < payload.megabytes; i++) {
      hold.push(Buffer.alloc(1024 * 1024, 7));
      if (i % 16 === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
    return 'survived';
  },
  sleep: (payload) => new Promise((resolve) => setTimeout(() => resolve('woke'), payload.ms)),
  big: (payload) => Buffer.alloc(payload.bytes, 1),
  crash: () => process.kill(process.pid, 'SIGKILL'),
  exit: () => process.exit(3),
  fail: () => {
    throw new Error('went wrong');
  },
  env: () => Object.keys(process.env),
});
