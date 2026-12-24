import { Controller, Delete, Get, HttpCode, Param } from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiExtraModels,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { ErrorResponse } from '../http/error-response.js';
import { Job, SequenceJob } from './jobs.dto.js';
import { JobsService } from './jobs.service.js';
import { SequencesService } from './sequences.service.js';

const ID_PARAM = { name: 'id', example: '3f0e1c2a-9b7d-4e55-8a11-0c6f2d9e4b10' };
const NOT_FOUND = {
  type: ErrorResponse,
  description: 'Unknown, evicted after retention, or from before a restart',
};

/**
 * Reads and cancels jobs and sequences, which share one ID space. The endpoints that send and learn
 * create them.
 */
@ApiTags('jobs')
@Controller('jobs')
@ApiExtraModels(Job, SequenceJob)
export class JobsController {
  /**
   * Takes the services.
   *
   * @param jobs Looks jobs up and cancels them.
   * @param sequences The same for sequences.
   */
  constructor(
    private readonly jobs: JobsService,
    private readonly sequences: SequencesService,
  ) {}

  /**
   * Looks a job or sequence up.
   *
   * @param id Job or sequence ID.
   * @returns The job or sequence.
   * @throws {NotFoundException} For an unknown ID, or a job past its retention.
   */
  @Get(':id')
  @ApiParam(ID_PARAM)
  @ApiOkResponse({
    description: 'A SequenceJob if its `type` is `sequence`, otherwise a Job',
    schema: { oneOf: [{ $ref: getSchemaPath(Job) }, { $ref: getSchemaPath(SequenceJob) }] },
  })
  @ApiNotFoundResponse(NOT_FOUND)
  get(@Param('id') id: string): Job | SequenceJob {
    return this.sequences.find(id) ?? this.jobs.get(id);
  }

  /**
   * Cancels a job that is still waiting for its node, or a sequence none of which has been sent.
   *
   * @param id Job or sequence ID.
   * @throws {NotFoundException} For an unknown ID, or a job past its retention.
   * @throws 409 `JOB_NOT_CANCELLABLE` if it is running or finished, or a job of a sequence.
   */
  @Delete(':id')
  @HttpCode(204)
  @ApiParam(ID_PARAM)
  @ApiNoContentResponse({ description: 'Cancelled; it will not be sent' })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse({
    type: ErrorResponse,
    description: 'Running, finished or part of a sequence (code JOB_NOT_CANCELLABLE)',
  })
  cancel(@Param('id') id: string): void {
    if (!this.sequences.cancel(id)) this.jobs.cancel(id);
  }
}
