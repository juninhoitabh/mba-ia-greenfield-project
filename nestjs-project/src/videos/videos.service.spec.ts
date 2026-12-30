import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { Video } from './entities/video.entity';
import { NewVideo, VideosService } from './videos.service';

function uniqueViolation(column: string): QueryFailedError {
  return Object.assign(new QueryFailedError('INSERT', [], new Error()), {
    code: '23505',
    detail: `Key (${column})=(value) already exists.`,
  });
}

describe('VideosService', () => {
  const repository = { create: jest.fn(), insert: jest.fn() };
  const draft = { id: 'video-id' } as NewVideo;
  let service: VideosService;

  beforeEach(async () => {
    jest.resetAllMocks();
    repository.create.mockImplementation((video: Video) => video);
    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  it('should try another public ID when the first one is taken', async () => {
    repository.insert.mockRejectedValueOnce(uniqueViolation('public_id'));

    const created = await service.createDraft(draft);

    const [[first], [second]] = repository.insert.mock.calls;
    expect(repository.insert).toHaveBeenCalledTimes(2);
    expect(second.public_id).not.toBe(first.public_id);
    expect(created).toBe(second);
  });

  it('should give up after three collisions', async () => {
    const error = uniqueViolation('public_id');
    repository.insert.mockRejectedValue(error);

    await expect(service.createDraft(draft)).rejects.toBe(error);
    expect(repository.insert).toHaveBeenCalledTimes(3);
  });

  it('should not retry other errors', async () => {
    const error = uniqueViolation('id');
    repository.insert.mockRejectedValue(error);

    await expect(service.createDraft(draft)).rejects.toBe(error);
    expect(repository.insert).toHaveBeenCalledTimes(1);
  });
});
