import { ApiProperty } from '@nestjs/swagger';
import { JOB_STATUSES, JOB_TYPES, type JobStatus, type JobType } from './job.js';

/** A job as REST and SSE show it. The command and any learned signal are not part of it. */
export class Job {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'esp-a1b2c3' })
  nodeId!: string;

  @ApiProperty({ enum: JOB_TYPES })
  type!: JobType;

  @ApiProperty({ enum: JOB_STATUSES })
  status!: JobStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'NODE_OFFLINE',
    description: 'Null exactly while queued or running, and once completed',
  })
  errorCode!: string | null;

  @ApiProperty({ type: String, nullable: true, description: "The node's explanation, if any" })
  reason!: string | null;

  @ApiProperty({ description: 'True when the node may have run the command all the same' })
  outcomeUnknown!: boolean;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty({ type: Date, nullable: true, description: 'When it was sent to the node' })
  startedAt!: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  finishedAt!: Date | null;
}

/** The 202 of a request that starts one job. */
export class JobAccepted {
  @ApiProperty({ format: 'uuid' })
  jobId!: string;
}
