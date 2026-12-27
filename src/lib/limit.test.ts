import { expect, it } from 'vitest';
import { createLimit } from './limit';

it('runs a few tasks at a time and continues after a failure', async () => {
  const limit = createLimit(2);
  let running = 0;
  let most = 0;
  const results = await Promise.allSettled(
    [1, 2, 3, 4, 5].map((n) =>
      limit(async () => {
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        if (n === 2) throw new Error('failed');
        return n;
      }),
    ),
  );
  expect(most).toBe(2);
  expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
});
