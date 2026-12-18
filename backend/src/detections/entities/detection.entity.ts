import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity.js';

export enum MediaType {
  IMAGE = 'IMAGE',
  VIDEO = 'VIDEO',
}

export enum DetectionStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}

@Entity('detections')
@Index('idx_detection_owner', ['userId', 'createdAt', 'id'])
@Index('idx_detection_status', ['status', 'createdAt', 'id'])
export class Detection {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  userId: number;

  @ManyToOne(() => User, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column()
  originalName: string;

  @Column({ type: 'enum', enum: MediaType })
  mediaType: MediaType;

  @Column({ unique: true })
  inputKey: string;

  @Column({ type: 'varchar', nullable: true })
  outputKey: string | null;

  @Column({ type: 'int', unsigned: true })
  fileSize: number;

  @Column({
    type: 'enum',
    enum: DetectionStatus,
    default: DetectionStatus.PENDING,
  })
  status: DetectionStatus;

  @Column({ type: 'varchar', nullable: true })
  modelVersion: string | null;

  @Column({ type: 'json', nullable: true })
  configuration: Record<string, unknown> | null;

  @Column({ type: 'int', unsigned: true, nullable: true })
  inferenceTimeMs: number | null;

  @Column({ type: 'int', unsigned: true, nullable: true })
  processingTimeMs: number | null;

  @Column({ type: 'double', nullable: true })
  processingFps: number | null;

  @Column({ type: 'int', unsigned: true, nullable: true })
  totalFrames: number | null;

  @Column({ type: 'text', nullable: true })
  errorMessage: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @Column({ type: 'datetime', precision: 6, nullable: true })
  completedAt: Date | null;
}
