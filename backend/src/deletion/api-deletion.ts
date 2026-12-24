import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiQuery,
} from '@nestjs/swagger';
import { ErrorResponse } from '../http/error-response.js';
import { ConfirmationRequiredResponse } from './deletion.dto.js';

/**
 * Documents a `DELETE` route that asks for confirmation.
 *
 * @param deleted What a successful deletion does.
 * @returns The decorator.
 */
export function ApiDeletion(deleted: string): MethodDecorator {
  return applyDecorators(
    ApiQuery({
      name: 'confirm',
      type: 'boolean',
      required: false,
      description: 'Only `true` accepts losing data',
    }),
    ApiNoContentResponse({ description: deleted }),
    ApiBadRequestResponse({ type: ErrorResponse, description: 'Non-numeric id' }),
    ApiNotFoundResponse({ type: ErrorResponse }),
    ApiConflictResponse({
      type: ConfirmationRequiredResponse,
      description: 'Data would be lost and not confirmed (code CONFIRMATION_REQUIRED)',
    }),
  );
}
