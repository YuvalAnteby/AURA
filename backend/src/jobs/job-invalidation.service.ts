import { Injectable } from '@nestjs/common';

/**
 * Names a button among the resources of a job.
 *
 * @param id Button ID.
 * @returns Such as `button:12`.
 */
export function buttonKey(id: number): string {
  return `button:${id}`;
}

/**
 * Names a device among the resources of a job.
 *
 * @param id Device ID.
 * @returns Such as `device:3`.
 */
export function deviceKey(id: number): string {
  return `device:${id}`;
}

/**
 * Lets whatever changes rooms, devices or buttons end what was built from them, without depending
 * on the job queue.
 *
 * Each such change calls {@link JobInvalidation.invalidate} once, after its commit, whether or not
 * anything is waiting. "The keys of a device" are its own and those of each of its buttons.
 *
 * | Change | Keys |
 * | --- | --- |
 * | Button deleted | the button's |
 * | Device deleted, or its node changed | those of the device |
 * | Room deleted | those of every device in the room |
 * | Node moved to another room or unassigned | those of every device it served |
 */
@Injectable()
export class JobInvalidation {
  private readonly handlers: ((keys: readonly string[]) => number)[] = [];

  /**
   * Adds someone to tell about changes; the job service is one.
   *
   * @param handler Synchronously ends whatever uses any of the keys and returns how many things it
   *   ended.
   */
  register(handler: (keys: readonly string[]) => number): void {
    this.handlers.push(handler);
  }

  /**
   * Tells every handler that the resources changed.
   *
   * @param keys Resource keys, such as `button:12` or `device:3`.
   * @returns How many things the handlers ended together.
   * @throws If a handler throws; those registered after it are then not called.
   */
  invalidate(keys: readonly string[]): number {
    return this.handlers.reduce((ended, handler) => ended + handler(keys), 0);
  }
}
