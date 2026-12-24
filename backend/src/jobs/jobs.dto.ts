import { ApiProperty, OmitType } from '@nestjs/swagger';
import {
  GROUP_STATUSES,
  JOB_STATUSES,
  JOB_TYPES,
  type GroupStatus,
  type JobStatus,
  type JobType,
} from './job.js';

/** A job as REST and SSE show it. The command and any learned signal are not part of it. */
export class Job {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'esp-a1b2c3' })
  nodeId!: string;

  @ApiProperty({ enum: JOB_TYPES })
  type!: JobType;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'The sequence this job belongs to',
  })
  parentId!: string | null;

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

/** The buttons of a sequence that are sent to one node as one job. */
export class SequenceGroup {
  @ApiProperty({ type: 'integer' })
  index!: number;

  @ApiProperty({ example: 'esp-a1b2c3' })
  nodeId!: string;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Null until the group is submitted',
  })
  jobId!: string | null;

  @ApiProperty({ enum: GROUP_STATUSES, description: '`skipped`: nothing of it was sent' })
  status!: GroupStatus;

  @ApiProperty({ type: String, nullable: true, example: 'NODE_OFFLINE' })
  errorCode!: string | null;

  @ApiProperty({ type: 'integer', description: 'Position in the request of its first button' })
  firstStep!: number;

  @ApiProperty({ type: 'integer', description: 'Position in the request of its last button' })
  lastStep!: number;
}

/** A sequence as REST and SSE show it: the fields of a job, and its groups. */
export class SequenceJob extends OmitType(Job, ['nodeId', 'type', 'parentId'] as const) {
  @ApiProperty({ type: String, nullable: true, description: 'Always null; see the groups' })
  nodeId!: null;

  @ApiProperty({ enum: ['sequence'] })
  type!: 'sequence';

  @ApiProperty({ type: String, nullable: true, description: 'Always null' })
  parentId!: null;

  @ApiProperty({ type: () => [SequenceGroup] })
  groups!: SequenceGroup[];
}

/** The 202 of a request that starts a job or a sequence. */
export class JobAccepted {
  @ApiProperty({ format: 'uuid' })
  jobId!: string;
}
