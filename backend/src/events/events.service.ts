import { Inject, Injectable, type MessageEvent, type OnModuleDestroy } from '@nestjs/common';
import { interval, map, merge, ReplaySubject, takeUntil, type Observable } from 'rxjs';
import { JobsService } from '../jobs/jobs.service.js';
import { SequencesService } from '../jobs/sequences.service.js';
import { LearningService } from '../learning/learning.service.js';
import { NodesService } from '../nodes/nodes.service.js';

/** How often an idle stream gets a comment, so that proxies and clients keep it open. */
const KEEP_ALIVE_MS = 25_000;

/** Puts everything the frontend follows live into one event stream. */
@Injectable()
export class EventsService implements OnModuleDestroy {
  /** Replayed, so that a stream opened during shutdown ends at once too. */
  private readonly closed = new ReplaySubject<void>(1);

  /**
   * Takes the sources of the events.
   *
   * @param jobs Announces job changes.
   * @param nodes Announces nodes going online and offline.
   * @param learning Announces learning session changes.
   * @param sequences Announces sequence changes.
   */
  constructor(
    @Inject(JobsService) private readonly jobs: Pick<JobsService, 'changes$'>,
    @Inject(NodesService) private readonly nodes: Pick<NodesService, 'status$'>,
    @Inject(LearningService) private readonly learning: Pick<LearningService, 'changes$'>,
    @Inject(SequencesService) private readonly sequences: Pick<SequencesService, 'changes$'>,
  ) {}

  /**
   * Streams what happens from now on; nothing earlier is replayed.
   *
   * @returns `job`, `node` and `learning-session` events and keep-alive comments, until the app
   *   shuts down.
   */
  stream(): Observable<MessageEvent> {
    return merge(
      merge(this.jobs.changes$, this.sequences.changes$).pipe(
        map((data): MessageEvent => ({ type: 'job', data })),
      ),
      this.nodes.status$.pipe(map((data): MessageEvent => ({ type: 'node', data }))),
      this.learning.changes$.pipe(
        map((data): MessageEvent => ({ type: 'learning-session', data })),
      ),
      interval(KEEP_ALIVE_MS).pipe(map((): MessageEvent => ({ comment: 'keep-alive' }))),
    ).pipe(takeUntil(this.closed));
  }

  /** Ends every open stream, which would otherwise keep the server from closing. */
  onModuleDestroy(): void {
    this.closed.next();
    this.closed.complete();
  }
}
