import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import Joi from 'joi';
import {
  Detection,
  DetectionStatus,
  MediaType,
} from './entities/detection.entity.js';
import { FileStorageService } from './file-storage.service.js';

const score = Joi.number().min(0).max(1).required();
const resultStats = Joi.object({
  model: Joi.string().max(255).required(),
  count: Joi.number().integer().min(0).required(),
  confidence: score.allow(null),
  validation: Joi.object({
    precision: score,
    recall: score,
    mAP50: score,
    'mAP50-95': score,
  }),
});

@Injectable()
export class DetectionsWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(DetectionsWorker.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;

  constructor(
    @InjectRepository(Detection)
    private readonly repository: Repository<Detection>,
    private readonly storage: FileStorageService,
    private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap() {
    // Chỉ chạy một instance backend. Khi khởi động lại, nhận lại tác vụ bị bỏ dở.
    await this.repository.update(
      { status: DetectionStatus.PROCESSING },
      { status: DetectionStatus.PENDING },
    );
    this.running = this.poll();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  private async poll() {
    let delay = 2000;
    try {
      if (await this.processNext()) delay = 0;
    } catch (error) {
      this.logger.error('Không thể cập nhật hàng đợi', error);
    }
    // Chỉ hẹn lượt tiếp theo sau khi lượt hiện tại đã kết thúc.
    if (!this.stopped) {
      this.timer = setTimeout(() => {
        this.running = this.poll();
      }, delay);
    }
  }

  async processNext() {
    const pending = {
      status: DetectionStatus.PENDING,
    };
    const job = await this.repository.findOne({
      select: { id: true, inputKey: true, mediaType: true },
      where: pending,
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    if (!job) return false;

    // Chỉ gửi file nếu chính worker này chuyển được PENDING sang PROCESSING.
    const processing = { id: job.id, status: DetectionStatus.PROCESSING };
    const claim = await this.repository.update(
      { id: job.id, ...pending },
      { status: DetectionStatus.PROCESSING },
    );
    if (!claim.affected) return false;

    const video = job.mediaType === MediaType.VIDEO;
    const label = video ? 'video' : 'ảnh';
    const start = Date.now();
    // Dừng trước giới hạn chờ HTTP headers 5 phút của fetch.
    const signal = AbortSignal.timeout(video ? 290_000 : 60_000);
    let output: { outputKey: string; path: string } | undefined;
    try {
      const form = new FormData();
      form.append(
        'file',
        await this.storage.openInput(job.inputKey),
        job.inputKey,
      );
      const url = new URL(
        video ? '/predict/video' : '/predict/image',
        this.config.getOrThrow<string>('AI_SERVICE_URL'),
      );
      const response = await fetch(url, {
        method: 'POST',
        body: form,
        signal,
        redirect: 'error',
      });
      if (
        response.status !== 200 ||
        !response.body ||
        response.headers.get('content-type') !==
          (video ? 'video/mp4' : 'image/jpeg')
      ) {
        await response.body?.cancel();
        if (response.status === 504)
          throw new DOMException('AI timeout', 'TimeoutError');
        throw new Error(
          `FastAPI không trả kết quả hợp lệ (HTTP ${response.status})`,
        );
      }

      const metrics = video
        ? {
            totalFrames: Number(response.headers.get('x-total-frames')),
            processingFps: Number(response.headers.get('x-processing-fps')),
            inferenceTimeMs: Number(
              response.headers.get('x-inference-time-ms') ?? NaN,
            ),
          }
        : null;
      if (
        metrics &&
        (!Number.isSafeInteger(metrics.totalFrames) ||
          metrics.totalFrames < 1 ||
          !Number.isFinite(metrics.processingFps) ||
          metrics.processingFps <= 0 ||
          !Number.isSafeInteger(metrics.inferenceTimeMs) ||
          metrics.inferenceTimeMs < 0)
      ) {
        await response.body.cancel();
        throw new Error('Invalid video metrics');
      }
      output = await this.storage.saveResult(job.inputKey, response.body);
      const header = response.headers.get('x-result-stats');
      const stats = header ? Joi.attempt(JSON.parse(header), resultStats) : null;
      const saved = await this.repository.update(processing, {
        status: DetectionStatus.COMPLETED,
        ...(stats && { modelVersion: stats.model, configuration: { stats } }),
        ...metrics,
        outputKey: output.outputKey,
        processingTimeMs: Date.now() - start,
        completedAt: new Date(),
        errorMessage: null,
      });
      if (!saved.affected) await this.storage.remove(output.path);
    } catch (error) {
      this.logger.error(`Xử lý ${label} #${job.id} thất bại`, error);
      const failed = await this.repository.update(processing, {
        status: DetectionStatus.FAILED,
        errorMessage:
          signal.aborted ||
          (error instanceof Error && error.name === 'TimeoutError')
            ? `AI xử lý ${label} quá thời gian cho phép`
            : `Không thể xử lý ${label}`,
        processingTimeMs: Date.now() - start,
        completedAt: new Date(),
      });
      // Chỉ dọn file khi chắc chắn MySQL chưa ghi nhận COMPLETED.
      if (output && failed.affected) await this.storage.remove(output.path);
    }
    return true;
  }
}
