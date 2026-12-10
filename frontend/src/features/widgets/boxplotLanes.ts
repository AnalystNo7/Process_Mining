/** Раскладывает отсортированные точки по строкам, сохраняя их координаты X. */
export function boxplotLanes(values: number[], gap: number) {
  const laneEnds: number[] = [];
  const queue: number[] = [];
  let head = 0;
  const lanes = values.map((value) => {
    const oldest = queue[head];
    const lane = oldest !== undefined && value - laneEnds[oldest] >= gap ? oldest : laneEnds.length;
    if (lane === oldest) head += 1;
    laneEnds[lane] = value;
    queue.push(lane);
    return lane;
  });
  return { lanes, count: laneEnds.length };
}
