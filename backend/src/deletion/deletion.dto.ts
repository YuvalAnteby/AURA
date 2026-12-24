import { ApiProperty } from '@nestjs/swagger';
import { ErrorResponse } from '../http/error-response.js';

/** What a deletion removes or changes, a deleted device or button itself included. */
export class DeletionCounts {
  @ApiProperty({ type: 'integer', example: 2 })
  devices!: number;

  @ApiProperty({ type: 'integer', example: 7 })
  buttons!: number;

  @ApiProperty({ type: 'integer', example: 3, description: 'Buttons with a stored signal' })
  learnedSignals!: number;

  @ApiProperty({ type: 'integer', example: 1 })
  nodesToUnassign!: number;
}

/** The 409 of a deletion that would lose data and was not confirmed. */
export class ConfirmationRequiredResponse extends ErrorResponse {
  @ApiProperty({ type: DeletionCounts })
  counts!: DeletionCounts;
}
