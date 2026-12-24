import { ApiProperty } from '@nestjs/swagger';
import { Job } from '../jobs/jobs.dto.js';

/** Where a learning session is in its life; the first four are open, the others final. */
export const LEARNING_STATUSES = [
  'queued',
  'dispatched',
  'ready',
  'testing',
  'confirmed',
  'failed',
  'expired',
  'discarded',
  'superseded',
  'invalidated',
] as const;

/** One of {@link LEARNING_STATUSES}. */
export type LearningStatus = (typeof LEARNING_STATUSES)[number];

/** A learning session as REST and SSE show it. The captured signal is not part of it. */
export class LearningSession {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ type: 'integer', example: 12 })
  buttonId!: number;

  @ApiProperty({ example: 'esp-a1b2c3' })
  nodeId!: string;

  @ApiProperty({ enum: LEARNING_STATUSES })
  status!: LearningStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'LEARN_TIMEOUT',
    description: 'Set exactly when failed',
  })
  errorCode!: string | null;

  @ApiProperty({ format: 'uuid', description: 'The newest job: the capture, then each test' })
  jobId!: string;

  @ApiProperty({
    type: Date,
    nullable: true,
    description: 'When the learn command was sent: press the button now',
  })
  dispatchedAt!: Date | null;

  @ApiProperty({ type: Date, nullable: true, description: 'Set only while ready' })
  expiresAt!: Date | null;

  @ApiProperty({ type: () => Job, nullable: true, description: 'The last finished test' })
  lastTest!: Job | null;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty({ type: Date, nullable: true, description: 'Set in every final state' })
  finishedAt!: Date | null;
}

/** The 202 of a learn. */
export class LearnAccepted {
  @ApiProperty({ format: 'uuid' })
  sessionId!: string;

  @ApiProperty({ format: 'uuid', description: 'The capture job' })
  jobId!: string;
}

/** The 202 of a test. */
export class TestAccepted {
  @ApiProperty({ format: 'uuid' })
  jobId!: string;
}
