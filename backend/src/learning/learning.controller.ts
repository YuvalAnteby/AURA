import { Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { ButtonResponse } from '../devices/devices.dto.js';
import { ErrorResponse } from '../http/error-response.js';
import { JobAccepted } from '../jobs/jobs.dto.js';
import { LearnAccepted, LearningSession } from './learning.dto.js';
import { LearningService } from './learning.service.js';

const ID_PARAM = { name: 'id', example: '0b6c1f0e-9b7d-4e55-8a11-0c6f2d9e4b10' };
const NOT_FOUND = {
  type: ErrorResponse,
  description: 'Unknown, evicted after retention, or from before a restart',
};
const QUEUE_FULL = { type: ErrorResponse, description: 'The node has too many jobs waiting' };

/** Learns the signal of a button from a real remote. */
@ApiTags('learning')
@Controller()
export class LearningController {
  /**
   * Takes the learning service.
   *
   * @param learning Runs the sessions.
   */
  constructor(private readonly learning: LearningService) {}

  /**
   * Starts learning a button, superseding any open session of it.
   *
   * @param id Button ID.
   * @returns The new session and its capture job.
   * @throws 404, 409 or 429, as {@link LearningService.learn}.
   */
  @Post('buttons/:id/learn')
  @HttpCode(202)
  @ApiAcceptedResponse({ type: LearnAccepted })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'Non-numeric id' })
  @ApiNotFoundResponse({ type: ErrorResponse, description: 'Unknown button' })
  @ApiConflictResponse({
    type: ErrorResponse,
    description: 'NODE_UNASSIGNED, NODE_OFFLINE or MQTT_DISCONNECTED',
  })
  @ApiTooManyRequestsResponse(QUEUE_FULL)
  learn(@Param('id', ParseIntPipe) id: number) {
    return this.learning.learn(id);
  }

  /**
   * Looks a session up.
   *
   * @param id Session ID.
   * @returns The session.
   * @throws 404 `LEARNING_SESSION_NOT_FOUND`.
   */
  @Get('learning-sessions/:id')
  @ApiParam(ID_PARAM)
  @ApiOkResponse({ type: LearningSession })
  @ApiNotFoundResponse(NOT_FOUND)
  get(@Param('id') id: string): LearningSession {
    return this.learning.get(id);
  }

  /**
   * Sends the captured signal once, without storing it.
   *
   * @param id Session ID.
   * @returns The send job.
   * @throws 404, 409 or 429, as {@link LearningService.test}.
   */
  @Post('learning-sessions/:id/test')
  @HttpCode(202)
  @ApiParam(ID_PARAM)
  @ApiAcceptedResponse({ type: JobAccepted })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse({
    type: ErrorResponse,
    description: 'SESSION_NOT_READY, TEST_IN_PROGRESS, NODE_OFFLINE or MQTT_DISCONNECTED',
  })
  @ApiTooManyRequestsResponse(QUEUE_FULL)
  test(@Param('id') id: string): JobAccepted {
    return this.learning.test(id);
  }

  /**
   * Stores the captured signal on the button.
   *
   * @param id Session ID.
   * @returns The button as stored.
   * @throws 404 or 409, as {@link LearningService.confirm}.
   */
  @Post('learning-sessions/:id/confirm')
  @HttpCode(200)
  @ApiParam(ID_PARAM)
  @ApiOkResponse({ type: ButtonResponse })
  @ApiNotFoundResponse({ type: ErrorResponse, description: 'Unknown session or button' })
  @ApiConflictResponse({
    type: ErrorResponse,
    description: 'SESSION_NOT_READY, TEST_IN_PROGRESS or ROUTE_CHANGED',
  })
  confirm(@Param('id') id: string): Promise<ButtonResponse> {
    return this.learning.confirm(id);
  }

  /**
   * Drops a session and its captured signal.
   *
   * @param id Session ID.
   * @throws 404 or 409, as {@link LearningService.discard}.
   */
  @Delete('learning-sessions/:id')
  @HttpCode(204)
  @ApiParam(ID_PARAM)
  @ApiNoContentResponse({ description: 'Discarded' })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse({ type: ErrorResponse, description: 'Already final (SESSION_FINISHED)' })
  discard(@Param('id') id: string): void {
    this.learning.discard(id);
  }
}
