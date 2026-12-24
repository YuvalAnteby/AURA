import { Controller, Sse, type MessageEvent } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiOkResponse,
  ApiProduces,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Observable } from 'rxjs';
import { Job, SequenceJob } from '../jobs/jobs.dto.js';
import { LearningSession } from '../learning/learning.dto.js';
import { NodeStatus } from '../nodes/nodes.dto.js';
import { EventsService } from './events.service.js';

/** The server-sent event stream. */
@ApiTags('events')
@Controller('events')
@ApiExtraModels(Job, SequenceJob, NodeStatus, LearningSession)
export class EventsController {
  /**
   * Takes the event source.
   *
   * @param events Builds the stream.
   */
  constructor(private readonly events: EventsService) {}

  /**
   * Opens an event stream for one client.
   *
   * @returns The events from now on.
   */
  @Sse()
  @ApiProduces('text/event-stream')
  @ApiOkResponse({
    description:
      '`job` events carry a Job or a SequenceJob, `node` events a NodeStatus, `learning-session` ' +
      'events a LearningSession. An idle stream gets a `: keep-alive` comment. Nothing is replayed.',
    schema: {
      oneOf: [
        { $ref: getSchemaPath(Job) },
        { $ref: getSchemaPath(SequenceJob) },
        { $ref: getSchemaPath(NodeStatus) },
        { $ref: getSchemaPath(LearningSession) },
      ],
    },
  })
  stream(): Observable<MessageEvent> {
    return this.events.stream();
  }
}
