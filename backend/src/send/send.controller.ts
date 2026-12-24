import { Body, Controller, HttpCode, Param, ParseIntPipe, Post } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { ErrorResponse } from '../http/error-response.js';
import { JobAccepted } from '../jobs/jobs.dto.js';
import { RunSequenceDto, StepErrorResponse } from './send.dto.js';
import { SendService } from './send.service.js';

const QUEUE_FULL = { type: ErrorResponse, description: 'The node has too many jobs waiting' };

/** Sends learned buttons to their nodes, one at a time or as a sequence. */
@ApiTags('send')
@Controller()
export class SendController {
  /**
   * Takes the send service.
   *
   * @param sends Resolves and queues what is sent.
   */
  constructor(private readonly sends: SendService) {}

  /**
   * Sends the saved signal of a button once.
   *
   * @param id Button ID.
   * @returns The send job.
   * @throws 404, 409 or 429, as {@link SendService.sendButton}.
   */
  @Post('buttons/:id/send')
  @HttpCode(202)
  @ApiAcceptedResponse({ type: JobAccepted })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'Non-numeric id' })
  @ApiNotFoundResponse({ type: ErrorResponse, description: 'Unknown button' })
  @ApiConflictResponse({
    type: ErrorResponse,
    description: 'NODE_UNASSIGNED, BUTTON_NOT_LEARNED, NODE_OFFLINE or MQTT_DISCONNECTED',
  })
  @ApiTooManyRequestsResponse(QUEUE_FULL)
  send(@Param('id', ParseIntPipe) id: number): Promise<JobAccepted> {
    return this.sends.sendButton(id);
  }

  /**
   * Runs a sequence of buttons and delays.
   *
   * @param body The steps.
   * @returns The sequence, as the job ID to follow.
   * @throws 400, 404, 409 or 429, as {@link SendService.runSequence}.
   */
  @Post('sequences/run')
  @HttpCode(202)
  @ApiAcceptedResponse({ type: JobAccepted })
  @ApiBadRequestResponse({
    type: StepErrorResponse,
    description: 'Invalid body, INVALID_SEQUENCE or INVALID_COMMAND',
  })
  @ApiNotFoundResponse({ type: StepErrorResponse, description: 'BUTTON_NOT_FOUND' })
  @ApiConflictResponse({
    type: StepErrorResponse,
    description: 'NODE_UNASSIGNED, BUTTON_NOT_LEARNED, NODE_OFFLINE or MQTT_DISCONNECTED',
  })
  @ApiTooManyRequestsResponse(QUEUE_FULL)
  run(@Body() body: RunSequenceDto): Promise<JobAccepted> {
    return this.sends.runSequence(body.steps);
  }
}
