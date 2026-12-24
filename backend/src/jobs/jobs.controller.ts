import { Controller, Delete, Get, HttpCode, Param } from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { ErrorResponse } from '../http/error-response.js';
import { Job } from './jobs.dto.js';
import { JobsService } from './jobs.service.js';

const ID_PARAM = { name: 'id', example: '3f0e1c2a-9b7d-4e55-8a11-0c6f2d9e4b10' };
const NOT_FOUND = {
  type: ErrorResponse,
  description: 'Unknown, evicted after retention, or from before a restart',
};

/** Reads and cancels jobs. Jobs are created by the endpoints that send and learn. */
@ApiTags('jobs')
@Controller('jobs')
export class JobsController {
  /**
   * Takes the job service.
   *
   * @param jobs Looks jobs up and cancels them.
   */
  constructor(private readonly jobs: JobsService) {}

  /**
   * Looks a job up.
   *
   * @param id Job ID.
   * @returns The job.
   * @throws {NotFoundException} For an unknown ID, or a job past its retention.
   */
  @Get(':id')
  @ApiParam(ID_PARAM)
  @ApiOkResponse({ type: Job })
  @ApiNotFoundResponse(NOT_FOUND)
  get(@Param('id') id: string): Job {
    return this.jobs.get(id);
  }

  /**
   * Cancels a job that is still waiting for its node.
   *
   * @param id Job ID.
   * @throws {NotFoundException} For an unknown ID, or a job past its retention.
   * @throws 409 `JOB_NOT_CANCELLABLE` if it is running or finished.
   */
  @Delete(':id')
  @HttpCode(204)
  @ApiParam(ID_PARAM)
  @ApiNoContentResponse({ description: 'Cancelled; it will not be sent' })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse({
    type: ErrorResponse,
    description: 'Running or finished (code JOB_NOT_CANCELLABLE)',
  })
  cancel(@Param('id') id: string): void {
    this.jobs.cancel(id);
  }
}
