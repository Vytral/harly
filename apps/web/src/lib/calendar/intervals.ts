/** The blocks with `hole` cut out of them. */
export function withoutInterval<T extends { start: Date; end: Date }>(
  blocks: readonly T[],
  hole: { start: Date; end: Date },
): { start: Date; end: Date }[] {
  return blocks.flatMap((block) => {
    if (block.end <= hole.start || block.start >= hole.end) return [{ start: block.start, end: block.end }];
    return [
      ...(block.start < hole.start ? [{ start: block.start, end: hole.start }] : []),
      ...(block.end > hole.end ? [{ start: hole.end, end: block.end }] : []),
    ];
  });
}
