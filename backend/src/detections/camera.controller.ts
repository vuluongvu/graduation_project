import {
  BadGatewayException,
  BadRequestException,
  Controller,
  Header,
  HttpCode,
  Post,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileInterceptor } from '@nestjs/platform-express';
import { Auth } from '../auth/decorators/auth.decorator.js';

@Controller('camera')
export class CameraController {
  constructor(private readonly config: ConfigService) {}

  @Post('frame')
  @HttpCode(200)
  @Auth()
  @Header('Cache-Control', 'private, no-store')
  @UseInterceptors(FileInterceptor('file', {
    // Override the upload directory so camera frames stay in memory.
    dest: undefined,
    limits: { files: 1, fields: 0, fileSize: 2 * 1024 ** 2 },
  }))
  async frame(@UploadedFile() file?: { mimetype: string; buffer: Buffer }) {
    if (file?.mimetype !== 'image/jpeg' || file.buffer?.toString('hex', 0, 3) !== 'ffd8ff')
      throw new BadRequestException('Expected a JPEG frame');
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(file.buffer)], {type:'image/jpeg'}), 'frame.jpg');
    const url = new URL('/predict/image', this.config.getOrThrow<string>('AI_SERVICE_URL'));
    try {
      const result = await fetch(url, {
        method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(30000),
      });
      if (result.status !== 200 || result.headers.get('content-type') !== 'image/jpeg') {
        await result.body?.cancel();
        if ([400, 413, 415].includes(result.status)) throw new BadRequestException();
        throw new BadGatewayException();
      }
      return new StreamableFile(new Uint8Array(await result.arrayBuffer()), {type:'image/jpeg'});
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadGatewayException('Camera inference unavailable');
    }
  }
}
