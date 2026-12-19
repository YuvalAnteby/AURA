import { expect, it } from 'vitest';
import { roomSchema } from './form';

it('trims mixed-language names and enforces the API limits after trimming', () => {
  const description = 'א'.repeat(500);
  const name = 'חדר TV'.padEnd(50, 'a');
  expect(roomSchema.parse({ name: `  ${name} `, description: `${description} ` })).toEqual({
    name,
    description,
  });
  expect(roomSchema.safeParse({ name: '  ', description }).success).toBe(false);
  expect(roomSchema.safeParse({ name: `${name}x`, description }).success).toBe(false);
  expect(roomSchema.safeParse({ name, description: `${description}x` }).success).toBe(false);
});
