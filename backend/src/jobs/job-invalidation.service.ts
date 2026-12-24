import { Injectable } from '@nestjs/common';

/**
 * Lets whatever changes rooms, devices or buttons cancel the jobs that were built from them,
 * without depending on the job queue.
 */
@Injectable()
export class JobInvalidation {
  private handler?: (keys: readonly string[]) => number;

  /**
   * Sets who cancels the jobs; the job service does so once.
   *
   * @param handler Cancels the waiting jobs using any of the keys and returns how many.
   */
  register(handler: (keys: readonly string[]) => number): void {
    this.handler = handler;
  }

  /**
   * Cancels the waiting jobs that use any of the resources. Call it after the database commit.
   *
   * @param keys Resource keys, such as `button:12` or `device:3`.
   * @returns How many jobs were cancelled; 0 if nothing is registered.
   */
  invalidate(keys: readonly string[]): number {
    return this.handler?.(keys) ?? 0;
  }
}
