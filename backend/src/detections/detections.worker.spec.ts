import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import { DetectionsWorker } from './detections.worker.js';
import type { Detection } from './entities/detection.entity.js';
import type { FileStorageService } from './file-storage.service.js';

describe('DetectionsWorker', () => {
  const job = { id: 7, inputKey: 'input_abc.png' };
  const pending = { mediaType: 'IMAGE', status: 'PENDING' };
  const processing = { id: job.id, status: 'PROCESSING' };

  function setup() {
    const repository = {
      findOne: vi.fn().mockResolvedValue(job),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
    };
    const storage = {
      openImage: vi.fn().mockResolvedValue(new Blob(['png'])),
      saveResult: vi
        .fn()
        .mockResolvedValue({ outputKey: 'out.jpg', path: '/out.jpg' }),
      remove: vi.fn(),
    };
    const fetchImage = vi
      .fn()
      .mockResolvedValue(
        new Response('jpeg', { headers: { 'content-type': 'image/jpeg' } }),
      );
    vi.stubGlobal('fetch', fetchImage);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const worker = new DetectionsWorker(
      repository as unknown as Repository<Detection>,
      storage as unknown as FileStorageService,
      new ConfigService({ AI_SERVICE_URL: 'http://ai:8000' }),
    );
    return { worker, repository, storage, fetchImage };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('claims the oldest pending image and saves the JPEG before completion', async () => {
    const { worker, repository, storage, fetchImage } = setup();
    await worker.processNext();
    expect(repository.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: pending,
        order: { createdAt: 'ASC', id: 'ASC' },
      }),
    );
    expect(repository.update).toHaveBeenNthCalledWith(
      1,
      { id: job.id, ...pending },
      { status: 'PROCESSING' },
    );
    const [url, options] = fetchImage.mock.calls[0];
    expect(url.href).toBe('http://ai:8000/predict/image');
    expect(options.body.get('file').name).toBe(job.inputKey);
    expect(storage.saveResult).toHaveBeenCalledWith(
      job.inputKey,
      Buffer.from('jpeg'),
    );
    expect(repository.update).toHaveBeenLastCalledWith(
      processing,
      expect.objectContaining({
        status: 'COMPLETED',
        outputKey: 'out.jpg',
        processingTimeMs: expect.any(Number),
        completedAt: expect.any(Date),
      }),
    );
  });

  it('skips a job already claimed by another worker', async () => {
    const { worker, repository, fetchImage } = setup();
    repository.update.mockResolvedValueOnce({ affected: 0 });
    expect(await worker.processNext()).toBe(false);
    expect(fetchImage).not.toHaveBeenCalled();
  });

  it('recovers only interrupted images and stops polling on shutdown', async () => {
    const { worker, repository } = setup();
    repository.findOne.mockResolvedValue(null);
    await worker.onApplicationBootstrap();
    await worker.onModuleDestroy();
    expect(repository.update).toHaveBeenCalledExactlyOnceWith(
      { mediaType: 'IMAGE', status: 'PROCESSING' },
      { status: 'PENDING' },
    );
  });

  it.each(['missing', 'timeout', 'offline', 'http', 'wrong type', 'disk'])(
    'marks the job failed on %s without deleting the input',
    async (reason) => {
      const { worker, repository, storage, fetchImage } = setup();
      if (reason === 'missing')
        storage.openImage.mockRejectedValue(new Error('private path'));
      if (reason === 'timeout')
        fetchImage.mockRejectedValue(new DOMException('', 'TimeoutError'));
      if (reason === 'offline')
        fetchImage.mockRejectedValue(new Error('offline'));
      if (reason === 'http')
        fetchImage.mockResolvedValue(new Response(null, { status: 500 }));
      if (reason === 'wrong type')
        fetchImage.mockResolvedValue(new Response('not jpeg'));
      if (reason === 'disk')
        storage.saveResult.mockRejectedValue(new Error('disk full'));
      await worker.processNext();
      expect(repository.update).toHaveBeenLastCalledWith(
        processing,
        expect.objectContaining({
          status: 'FAILED',
          errorMessage:
            reason === 'timeout'
              ? 'AI xử lý ảnh quá thời gian cho phép'
              : 'Không thể xử lý ảnh',
        }),
      );
      expect(storage.remove).not.toHaveBeenCalled();
    },
  );

  it('removes the output if MySQL rejects completion and confirms failure', async () => {
    const { worker, repository, storage } = setup();
    repository.update
      .mockResolvedValueOnce({ affected: 1 })
      .mockRejectedValueOnce(new Error());
    await worker.processNext();
    expect(storage.remove).toHaveBeenCalledWith('/out.jpg');
  });
});
