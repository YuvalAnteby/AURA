import { ApiProperty } from '@nestjs/swagger';

/** Nest's default error body, documented once for every error response. */
export class ErrorResponse {
  @ApiProperty({ example: 404 })
  statusCode!: number;

  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
    example: 'Room 7 not found',
    description: 'A list of the failed validations for a 400, otherwise one message',
  })
  message!: string | string[];

  @ApiProperty({ example: 'Not Found' })
  error!: string;
}
