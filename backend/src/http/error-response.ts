import { STATUS_CODES } from 'node:http';
import { HttpException, type HttpStatus } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** Nest's default error body, documented once for every error response. */
export class ErrorResponse {
  @ApiProperty({ example: 404 })
  statusCode!: number;

  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
    example: 'Room 7 not found',
    description: 'A list of the failed validations for an invalid body, otherwise one message',
  })
  message!: string | string[];

  @ApiProperty({ example: 'Not Found' })
  error!: string;

  @ApiPropertyOptional({
    example: 'QUEUE_FULL',
    description: 'Machine-readable cause, only on errors a client may handle by kind',
  })
  code?: string;
}

/**
 * Builds an HTTP error whose body also carries a machine-readable `code`.
 *
 * @param status HTTP status.
 * @param code Cause, such as `NODE_OFFLINE`.
 * @param message Explanation for a person.
 * @returns The exception to throw.
 */
export function codedError(status: HttpStatus, code: string, message: string): HttpException {
  const error = STATUS_CODES[status] ?? 'Error';
  return new HttpException({ statusCode: status, message, error, code }, status);
}
