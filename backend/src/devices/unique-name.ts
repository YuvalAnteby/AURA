import { ConflictException } from '@nestjs/common';

/**
 * Runs a write and reports a name that is already in use as a conflict.
 *
 * @typeParam T What the write returns.
 * @param index The unique index that guards the name.
 * @param message Explanation for a person.
 * @param write The write.
 * @returns What the write returns.
 * @throws {ConflictException} If the write breaks the index; other errors pass through.
 */
export function uniqueName<T>(
  index: 'devices_room_name' | 'buttons_device_name',
  message: string,
  write: () => T,
): T {
  try {
    return write();
  } catch (e) {
    if (e instanceof Error && e.message.includes(`UNIQUE constraint failed: index '${index}'`)) {
      throw new ConflictException(message);
    }
    throw e;
  }
}
