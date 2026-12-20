import {
  Controller,
  Query,
  DefaultValuePipe,
  Delete,
  HttpCode,
  Get,
  Param,
  ParseIntPipe,
  Header,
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

  @Get()
  @Auth()
  @Header('Cache-Control', 'private, no-store')
  history(
    @CurrentUser('userId') userId: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
  ) {
    return this.detections.history(userId, page, limit);
  }

  @Get(':id')
  @Auth()
  detail(
    @CurrentUser('userId') userId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.detections.detail(userId, id);
  }

  @Get(':id/original')
  @Auth()
  @Header('Cache-Control', 'private, no-store')
  original(@CurrentUser('userId') userId: number, @Param('id', ParseIntPipe) id: number) {
    return this.detections.download(userId, id, true);
  }

  @Get(':id/download')
  @Auth()
  @Header('Cache-Control', 'private, no-store')
  download(
    @CurrentUser('userId') userId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.detections.download(userId, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @Auth()
  remove(@CurrentUser('userId') userId: number, @Param('id', ParseIntPipe) id: number) {
    return this.detections.remove(userId, id);
  }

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
