import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  Detection,
  DetectionStatus,
  MediaType,
} from './entities/detection.entity.js';
import { FileStorageService } from './file-storage.service.js';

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
    // Chỉ chạy một instance backend. Khi khởi động lại, nhận lại ảnh bị bỏ dở.
    await this.repository.update(
      { mediaType: MediaType.IMAGE, status: DetectionStatus.PROCESSING },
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
      this.logger.error('Không thể cập nhật hàng đợi ảnh', error);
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
      mediaType: MediaType.IMAGE,
      status: DetectionStatus.PENDING,
    };
    const job = await this.repository.findOne({
      select: { id: true, inputKey: true },
      where: pending,
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    if (!job) return false;

    // Chỉ gửi ảnh nếu chính worker này chuyển được PENDING sang PROCESSING.
    const processing = { id: job.id, status: DetectionStatus.PROCESSING };
    const claim = await this.repository.update(
      { id: job.id, ...pending },
      { status: DetectionStatus.PROCESSING },
    );
    if (!claim.affected) return false;

    const start = Date.now();
    let output: { outputKey: string; path: string } | undefined;
    try {
      const form = new FormData();
      form.append(
        'file',
        await this.storage.openImage(job.inputKey),
        job.inputKey,
      );
      const url = new URL(
        '/predict/image',
        this.config.getOrThrow<string>('AI_SERVICE_URL'),
      );
      const response = await fetch(url, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(60_000),
        redirect: 'error',
      });
      if (
        !response.ok ||
        response.headers.get('content-type') !== 'image/jpeg'
      ) {
        await response.body?.cancel();
        throw new Error(`FastAPI không trả ảnh JPEG (HTTP ${response.status})`);
      }

      output = await this.storage.saveResult(
        job.inputKey,
        Buffer.from(await response.arrayBuffer()),
      );
      const saved = await this.repository.update(processing, {
        status: DetectionStatus.COMPLETED,
        outputKey: output.outputKey,
        processingTimeMs: Date.now() - start,
        completedAt: new Date(),
        errorMessage: null,
      });
      if (!saved.affected) await this.storage.remove(output.path);
    } catch (error) {
      this.logger.error(`Xử lý ảnh #${job.id} thất bại`, error);
      const failed = await this.repository.update(processing, {
        status: DetectionStatus.FAILED,
        errorMessage:
          error instanceof Error && error.name === 'TimeoutError'
            ? 'AI xử lý ảnh quá thời gian cho phép'
            : 'Không thể xử lý ảnh',
        processingTimeMs: Date.now() - start,
        completedAt: new Date(),
      });
      // Chỉ dọn file khi chắc chắn MySQL chưa ghi nhận COMPLETED.
      if (output && failed.affected) await this.storage.remove(output.path);
    }
    return true;
  }
}
