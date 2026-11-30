import { expect, it } from 'vitest';

it('различает пути модулей без расширения на файловых системах без учёта регистра', () => {
  const files = Object.keys(import.meta.glob('/src/**/*.{js,jsx,ts,tsx,mjs,mts,json}'));
  expect(files.length).toBeGreaterThan(0);

  const pathsByStem = new Map<string, string>();
  const collisions: string[] = [];
  for (const path of files) {
    const stem = path.replace(/\.[^.]+$/, '').toLowerCase();
    const previous = pathsByStem.get(stem);
    if (previous) collisions.push(`${previous} ↔ ${path}`);
    else pathsByStem.set(stem, path);
  }
  expect(collisions).toEqual([]);
});
