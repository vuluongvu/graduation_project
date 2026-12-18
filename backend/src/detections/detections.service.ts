import {
  BadRequestException,
  Injectable,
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

  async create(
    userId: number,
    file?: DiskUpload,
  ): Promise<DetectionResponseDto> {
    if (!file) throw new BadRequestException('A file is required');
    // MySQL không thể hoàn tác thao tác đổi tên file. Luôn giữ đường dẫn hiện tại để dọn khi lỗi.
    let cleanupPath = file.path;
    try {
      if (!Number.isSafeInteger(userId) || userId < 1) {
        throw new UnauthorizedException();
      }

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
