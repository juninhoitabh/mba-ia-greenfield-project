import { countParts, partSize } from './upload-geometry.util';
import { MAX_VIDEO_SIZE_BYTES, PART_SIZE_BYTES } from './videos.constants';

describe('upload geometry', () => {
  it.each([
    { size: 1, parts: 1, last: 1 },
    { size: PART_SIZE_BYTES, parts: 1, last: PART_SIZE_BYTES },
    { size: PART_SIZE_BYTES + 1, parts: 2, last: 1 },
    { size: MAX_VIDEO_SIZE_BYTES, parts: 160, last: PART_SIZE_BYTES },
  ])('should split $size bytes into $parts parts', ({ size, parts, last }) => {
    expect(countParts(size)).toBe(parts);
    expect(partSize(size, parts)).toBe(last);

    let total = 0;
    for (let part = 1; part <= parts; part++) total += partSize(size, part);
    expect(total).toBe(size);
  });
});
