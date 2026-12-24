import { STATUS_CODES } from 'node:http';
import { HttpException, HttpStatus } from '@nestjs/common';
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
 * @param details Further fields of the body.
 * @returns The exception to throw.
 */
export function codedError(
  status: HttpStatus,
  code: string,
  message: string,
  details: Record<string, unknown> = {},
): HttpException {
  const error = STATUS_CODES[status] ?? 'Error';
  return new HttpException({ statusCode: status, message, error, code, ...details }, status);
}

/**
 * Builds the 404 for a resource that does not exist, with a `code` such as `ROOM_NOT_FOUND`.
 *
 * @param kind What was looked up.
 * @param id Its ID.
 * @param details Further fields of the body.
 * @returns The exception to throw.
 */
export function notFound(
  kind: 'Room' | 'Node' | 'Device' | 'Button',
  id: number | string,
  details?: Record<string, unknown>,
): HttpException {
  const code = `${kind.toUpperCase()}_NOT_FOUND`;
  return codedError(HttpStatus.NOT_FOUND, code, `${kind} ${id} not found`, details);
}
