import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Detection, DetectionStatus } from './entities/detection.entity.js';
import { FileStorageService, type DiskUpload } from './file-storage.service.js';
import type { DetectionResponseDto } from './dto/detection-response.dto.js';

@Injectable()
export class DetectionsService {
  constructor(
    @InjectRepository(Detection)
    private readonly repository: Repository<Detection>,
    private readonly storage: FileStorageService,
  ) {}

  private checkUser(userId: number) {
    if (!Number.isSafeInteger(userId) || userId < 1)
      throw new UnauthorizedException();
  }

  async history(userId: number, page: number, limit: number) {
    this.checkUser(userId);
    const skip = (page - 1) * limit;
    if (page < 1 || limit < 1 || limit > 50 || !Number.isSafeInteger(skip))
      throw new BadRequestException('Invalid pagination');
    const [items, total] = await this.repository.findAndCount({
      where: { userId },
      select: { id: true, originalName: true, fileSize: true, mediaType: true, status: true, createdAt: true },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip,
      take: limit,
    });
    return { items, total };
  }

  async detail(userId: number, id: number) {
    this.checkUser(userId);
    const row = await this.repository.findOne({
      where: { userId, id },
      select: {
        id: true,
        originalName: true,
        fileSize: true,
        mediaType: true,
        status: true,
        createdAt: true,
        completedAt: true,
        errorMessage: true,
        totalFrames: true,
        processingFps: true,
        inferenceTimeMs: true,
        processingTimeMs: true,
        configuration: true,
      },
    });
    if (!row) throw new NotFoundException();
    const { configuration, ...detail } = row;
    return { ...detail, stats: configuration?.stats ?? null };
  }

  async download(userId: number, id: number, original = false) {
    this.checkUser(userId);
    const row = await this.repository.findOne({
      where: { userId, id },
      select: { inputKey: true, outputKey: true, status: true },
    });
    if (!row) throw new NotFoundException();
    if (original) return this.storage.openMedia(row.inputKey);
    if (row.status !== DetectionStatus.COMPLETED || !row.outputKey)
      throw new ConflictException('Result not available');
    return this.storage.openMedia(row.inputKey, row.outputKey);
  }

  async remove(userId: number, id: number) {
    this.checkUser(userId);
    await this.repository.manager.transaction(async (manager) => {
      const row = await manager.findOne(Detection, {
        where: { userId, id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) throw new NotFoundException();
      if (row.status !== DetectionStatus.COMPLETED && row.status !== DetectionStatus.FAILED)
        throw new ConflictException('Detection is still active');
      await this.storage.removeDetection(row.inputKey, row.outputKey);
      await manager.delete(Detection, { userId, id });
    });
  }

  async create(
    userId: number,
    file?: DiskUpload,
  ): Promise<DetectionResponseDto> {
    if (!file) throw new BadRequestException('A file is required');
    // MySQL không thể hoàn tác thao tác đổi tên file. Luôn giữ đường dẫn hiện tại để dọn khi lỗi.
    let cleanupPath = file.path;
    try {
      this.checkUser(userId);

      const stored = await this.storage.validateAndStore(file);
      cleanupPath = stored.path;
      const { id, originalName, fileSize, mediaType, status } =
        await this.repository.save({
          userId,
          originalName: file.originalname,
          fileSize: file.size,
          inputKey: stored.inputKey,
          mediaType: stored.mediaType,
          status: DetectionStatus.PENDING,
        });
      // Chỉ trả các trường công khai để tránh lộ khóa lưu trữ và thông tin nội bộ.
      return { id, originalName, fileSize, mediaType, status };
    } catch (error) {
      await this.storage.remove(cleanupPath);
      throw error;
    }
  }
}
