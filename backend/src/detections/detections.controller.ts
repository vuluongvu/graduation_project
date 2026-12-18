import {
  Controller,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Auth } from '../auth/decorators/auth.decorator.js';
import { DetectionsService } from './detections.service.js';
import type { DiskUpload } from './file-storage.service.js';

@Controller('detections')
export class DetectionsController {
  constructor(private readonly detections: DetectionsService) {}

  @Post()
  @Auth()
  @UseInterceptors(FileInterceptor('file'))
  create(
    @CurrentUser('userId') userId: number,
    @UploadedFile() file?: DiskUpload,
  ) {
    return this.detections.create(userId, file);
  }
}
