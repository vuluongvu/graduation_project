import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MulterModule } from '@nestjs/platform-express';
import { TypeOrmModule } from '@nestjs/typeorm';
import { mkdir } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { DetectionsController } from './detections.controller.js';
import { CameraController } from './camera.controller.js';
import { DetectionsService } from './detections.service.js';
import { DetectionsWorker } from './detections.worker.js';
import { Detection } from './entities/detection.entity.js';
import { FileStorageService, uploadLimits } from './file-storage.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Detection]),
    MulterModule.registerAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        const dest = config.getOrThrow<string>('STORAGE_ROOT'); // lấy đưong dẫn lưu trữ từ biến môi trường STORAGE_ROOT
        if (!isAbsolute(dest)) throw new Error('STORAGE_ROOT must be absolute'); // kiểm tra đường dẫn lưu trữ phải là đường dẫn tuyệt đối
        await mkdir(dest, { recursive: true, mode: 0o700 }); // tạo thư mục lưu trữ nếu chưa tồn tại, với quyền truy cập 700
        const { image, video } = uploadLimits(config);// lấy giới hạn kích thước file từ biến môi trường IMAGE_MAX_MB và VIDEO_MAX_MB
        return {
          dest,
          defParamCharset: 'utf8',
          // Multer chặn file quá lớn khi đang nhận. Service kiểm tra tiếp giới hạn riêng cho ảnh và video.
          limits: { files: 1, fields: 0, fileSize: Math.max(image, video) },
        };
      },
    }),
  ],
  controllers: [DetectionsController, CameraController],
  providers: [DetectionsService, FileStorageService, DetectionsWorker],
})
export class DetectionsModule {}
