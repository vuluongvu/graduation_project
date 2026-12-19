import {
  BadRequestException,
  Injectable,
  Logger,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { open, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { MediaType } from './entities/detection.entity.js';

const run = promisify(execFile);

// Ảnh cũ chỉ có UUID, ảnh mới có thêm tiền tố input_.
function imageId(inputKey: string) {
  const match =
    /^(?:input_)?([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.(?:jpe?g|png)$/.exec(
      inputKey,
    );
  if (!match) throw new Error('Invalid image key');
  return match[1];
}

export interface DiskUpload {
  originalname: string;
  path: string;
  size: number;
  mimetype: string;
}

export function uploadLimits(config: ConfigService) {
  return {
    image: config.getOrThrow<number>('IMAGE_MAX_MB') * 1024 ** 2,
    video: config.getOrThrow<number>('VIDEO_MAX_MB') * 1024 ** 2,
  };
}

@Injectable()
export class FileStorageService {
  private readonly logger = new Logger(FileStorageService.name);

  constructor(private readonly config: ConfigService) {}

  openImage(inputKey: string) {
    imageId(inputKey);
    const path = join(this.config.getOrThrow<string>('STORAGE_ROOT'), inputKey);
    return openAsBlob(path, {
      type: inputKey.endsWith('.png') ? 'image/png' : 'image/jpeg',
    });
  }

  async saveResult(inputKey: string, jpeg: Buffer) {
    const outputKey = `output_${imageId(inputKey)}.jpg`;
    const path = join(
      this.config.getOrThrow<string>('STORAGE_ROOT'),
      outputKey,
    );
    // Khi xử lý lại, chỉ thay kết quả của cùng UUID sau khi kiểm tra ảnh mới.
    const tempPath = path + '.tmp';
    try {
      await writeFile(tempPath, jpeg);
      // Dùng lại FFmpeg để phát hiện phản hồi JPEG bị hỏng.
      const input = this.ffmpegInput('.jpg', 'image/jpeg', jpeg);
      await this.decodeFirstFrame(tempPath, input);
      await rename(tempPath, path);
      return { outputKey, path };
    } catch (error) {
      await this.remove(tempPath);
      throw error;
    }
  }

  async validateAndStore(file: DiskUpload) {
    const ext = extname(file.originalname).toLowerCase();
    if (
      !file.size ||
      file.originalname.length > 255 ||
      !['.jpg', '.jpeg', '.png', '.mp4'].includes(ext)
    ) {
      throw new BadRequestException(
        'Expected a non-empty JPG, PNG or MP4 file',
      );
    }
    const video = ext === '.mp4';
    const limits = uploadLimits(this.config);
    if (file.size > (video ? limits.video : limits.image)) {
      throw new PayloadTooLargeException();
    }

    // File hỏng vẫn có thể có chữ ký hợp lệ, nên cần giải mã thử khung hình đầu tiên.
    const header = await this.readHeader(file.path);
    const input = this.ffmpegInput(ext, file.mimetype, header);
    await this.decodeFirstFrame(file.path, input);

    const inputKey = `input_${randomUUID()}${ext}`;
    const path = join(dirname(file.path), inputKey);
    await rename(file.path, path);
    return {
      inputKey,
      path,
      mediaType: video ? MediaType.VIDEO : MediaType.IMAGE,
    };
  }

  private async readHeader(path: string) {
    const handle = await open(path, 'r');
    // 12 byte đủ để kiểm tra chữ ký ảnh hoặc đọc ftyp và major brand của MP4.
    const header = Buffer.alloc(12);
    try {
      await handle.read(header);
      return header;
    } finally {
      await handle.close();
    }
  }

  private ffmpegInput(ext: string, mime: string, header: Buffer) {
    if (
      (ext === '.jpg' || ext === '.jpeg') &&
      mime === 'image/jpeg' &&
      header.toString('hex', 0, 3) === 'ffd8ff'
    ) {
      return ['-f', 'image2pipe', '-c:v', 'mjpeg'];
    }
    if (
      ext === '.png' &&
      mime === 'image/png' &&
      header.toString('hex', 0, 8) === '89504e470d0a1a0a'
    ) {
      return ['-f', 'image2pipe', '-c:v', 'png'];
    }
    if (
      ext === '.mp4' &&
      mime === 'video/mp4' &&
      header.toString('latin1', 4, 8) === 'ftyp' &&
      /^(isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash)$/.test(
        header.toString('latin1', 8, 12),
      )
    ) {
      // Không cho phép video tham chiếu đến dữ liệu ở file bên ngoài.
      return ['-f', 'mov', '-enable_drefs', '0'];
    }
    throw new BadRequestException('File type mismatch');
  }

  private async decodeFirstFrame(path: string, input: string[]) {
    try {
      await run(
        'ffmpeg',
        [
          '-nostdin',
          '-loglevel',
          'error',
          '-xerror',
          '-abort_on',
          'empty_output',
          '-protocol_whitelist',
          'file',
          '-threads',
          '1',
          ...input,
          '-i',
          path,
          '-map',
          '0:V:0',
          '-frames:v',
          '1',
          '-f',
          'null',
          '-',
        ],
        { timeout: 15000, windowsHide: true, maxBuffer: 65536 },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new ServiceUnavailableException('FFmpeg unavailable');
      }
      throw new BadRequestException('Cannot decode media');
    }
  }

  async remove(path: string) {
    try {
      await unlink(path);
    } catch (error) {
      this.logger.error('Failed to clean up upload', error);
    }
  }
}
