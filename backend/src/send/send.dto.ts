import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray } from 'class-validator';
import { ErrorResponse } from '../http/error-response.js';
import { MAX_DELAY_MS, MAX_STEPS } from '../jobs/job.js';

/** Body of `POST /sequences/run`. The entries themselves are checked by `parseSteps`. */
export class RunSequenceDto {
  @ApiProperty({
    type: 'array',
    minItems: 1,
    maxItems: MAX_STEPS,
    items: {
      oneOf: [
        {
          type: 'object',
          required: ['buttonId'],
          additionalProperties: false,
          properties: { buttonId: { type: 'integer', minimum: 1 } },
        },
        {
          type: 'object',
          required: ['delayMs'],
          additionalProperties: false,
          properties: { delayMs: { type: 'integer', minimum: 0, maximum: MAX_DELAY_MS } },
        },
      ],
    },
    example: [{ buttonId: 12 }, { delayMs: 3000 }, { buttonId: 17 }],
    description: 'Buttons and the pauses between them, with at least one button',
  })
  @IsArray()
  steps!: unknown[];
}

/** The error body of a refused sequence. */
export class StepErrorResponse extends ErrorResponse {
  @ApiPropertyOptional({
    type: 'integer',
    example: 2,
    description: 'Position of the first step that cannot be run, if one is to blame',
  })
  stepIndex?: number;
}
