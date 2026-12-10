import { describe, expect, it } from 'vitest';

import { boxplotLanes } from './boxplotLanes';

describe('Строки выбросов боксплота', () => {
  it('сохраняет отдельное место для каждой точки с той же длительностью', () => {
    expect(boxplotLanes([540, 540, 540], 4)).toEqual({ lanes: [0, 1, 2], count: 3 });
  });

  it('переиспользует строки при достаточном расстоянии между точками', () => {
    expect(boxplotLanes([540, 541, 544, 545], 4)).toEqual({ lanes: [0, 1, 0, 1], count: 2 });
    expect(boxplotLanes([], 4)).toEqual({ lanes: [], count: 0 });
  });
});
