import { Controller, HttpCode, Param, ParseIntPipe, Post } from '@nestjs/common';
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
import { SendService } from './send.service.js';

/** Sends learned buttons to their nodes. */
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
  @ApiTooManyRequestsResponse({
    type: ErrorResponse,
    description: 'The node has too many jobs waiting',
  })
  send(@Param('id', ParseIntPipe) id: number): Promise<JobAccepted> {
    return this.sends.sendButton(id);
  }
}
