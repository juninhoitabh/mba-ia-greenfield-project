import { generatePublicId } from './public-id.util';

describe('generatePublicId', () => {
  it('should return 11 URL-safe characters', () => {
    for (let i = 0; i < 50; i++) {
      expect(generatePublicId()).toMatch(/^[A-Za-z0-9_-]{11}$/);
    }
  });
});
