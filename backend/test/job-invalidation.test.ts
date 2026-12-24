import { expect, it } from 'vitest';
import { JobInvalidation } from '../src/jobs/job-invalidation.service.js';

it('hands the keys to every registered handler and returns how many things they ended together', () => {
  const invalidation = new JobInvalidation();
  const first: string[][] = [];
  const second: string[][] = [];
  invalidation.register((keys) => {
    first.push([...keys]);
    return 2;
  });
  invalidation.register((keys) => {
    second.push([...keys]);
    return 3;
  });

  const ended = invalidation.invalidate(['button:1', 'device:2']);

  expect(first).toEqual([['button:1', 'device:2']]);
  expect(second).toEqual([['button:1', 'device:2']]);
  expect(ended).toBe(5);
});
