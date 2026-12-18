import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { DetectionsService } from './detections.service.js';
import {
  Detection,
  DetectionStatus,
  MediaType,
} from './entities/detection.entity.js';
import type { FileStorageService } from './file-storage.service.js';

describe('DetectionsService', () => {
  const file = {
    originalname: 'a.jpg',
    size: 123,
    mimetype: 'image/jpeg',
    path: 'temporary',
  };
  const stored = {
    mediaType: MediaType.IMAGE,
    inputKey: 'unique.jpg',
    path: 'private/unique.jpg',
  };

  function setup() {
    const storage = {
      validateAndStore: vi.fn().mockResolvedValue(stored),
      remove: vi.fn(),
    };
    const repository = {
      save: vi.fn(async (values) => ({ ...values, id: 42 })),
    };
    const service = new DetectionsService(
      repository as unknown as Repository<Detection>,
      storage as unknown as FileStorageService,
    );
    return { service, repository, storage };
  }

  it('binds the JWT owner and returns only public fields', async () => {
    const { service, repository, storage } = setup();
    const response = await service.create(7, file);
    const fields = {
      originalName: 'a.jpg',
      fileSize: 123,
      status: DetectionStatus.PENDING,
      mediaType: MediaType.IMAGE,
    };
    expect(repository.save).toHaveBeenCalledWith({
      ...fields,
      userId: 7,
      inputKey: stored.inputKey,
    });
    expect(response).toEqual({ ...fields, id: 42 });
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it('removes the temporary file if the JWT subject is invalid', async () => {
    const { service, storage, repository } = setup();
    await expect(service.create(0, file)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(storage.remove).toHaveBeenCalledWith(file.path);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('removes invalid content before writing to MySQL', async () => {
    const { service, storage, repository } = setup();
    storage.validateAndStore.mockRejectedValue(new BadRequestException());
    await expect(service.create(7, file)).rejects.toThrow(BadRequestException);
    expect(storage.remove).toHaveBeenCalledWith(file.path);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('removes the renamed file if MySQL fails', async () => {
    const { service, storage, repository } = setup();
    repository.save.mockRejectedValue(new Error('database unavailable'));
    await expect(service.create(7, file)).rejects.toThrow(
      'database unavailable',
    );
    expect(storage.remove).toHaveBeenCalledWith(stored.path);
  });
});
