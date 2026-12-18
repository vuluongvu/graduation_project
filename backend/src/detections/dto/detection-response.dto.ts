import { DetectionStatus, MediaType } from '../entities/detection.entity.js';

export class DetectionResponseDto {
  id: number;
  originalName: string;
  fileSize: number;
  mediaType: MediaType;
  status: DetectionStatus;
}
