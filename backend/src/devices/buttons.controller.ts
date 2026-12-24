import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ApiDeletion } from '../deletion/api-deletion.js';
import { DeletionService } from '../deletion/deletion.service.js';
import { ErrorResponse } from '../http/error-response.js';
import { UpdateButtonDto } from './buttons.dto.js';
import { ButtonsService } from './buttons.service.js';
import { ButtonResponse } from './devices.dto.js';

const NOT_FOUND = { type: ErrorResponse, description: 'Unknown button' };

/** Reads, renames and deletes single buttons. They are added through their device. */
@ApiTags('buttons')
@Controller('buttons')
export class ButtonsController {
  /**
   * Takes the services.
   *
   * @param buttons Manages the buttons.
   * @param deletion Deletes them.
   */
  constructor(
    private readonly buttons: ButtonsService,
    private readonly deletion: DeletionService,
  ) {}

  /**
   * Looks a button up.
   *
   * @param id Button ID.
   * @returns The button.
   * @throws 404 `BUTTON_NOT_FOUND` for an unknown ID.
   */
  @Get(':id')
  @ApiOkResponse({ type: ButtonResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'Non-numeric id' })
  @ApiNotFoundResponse(NOT_FOUND)
  get(@Param('id', ParseIntPipe) id: number) {
    return this.buttons.get(id);
  }

  /**
   * Renames or describes a button.
   *
   * @param id Button ID.
   * @param dto The body.
   * @returns The button as stored.
   * @throws 404 or 409, as {@link ButtonsService.update}.
   */
  @Patch(':id')
  @ApiOkResponse({ type: ButtonResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'Invalid body or non-numeric id' })
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse({ type: ErrorResponse, description: 'Name already taken' })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateButtonDto) {
    return this.buttons.update(id, dto);
  }

  /**
   * Deletes a button.
   *
   * @param id Button ID.
   * @param confirm `true` to delete a learned button.
   * @returns Resolves once deleted.
   * @throws 404 or 409, as {@link DeletionService.remove}.
   */
  @Delete(':id')
  @HttpCode(204)
  @ApiDeletion('Deleted')
  remove(@Param('id', ParseIntPipe) id: number, @Query('confirm') confirm?: string) {
    return this.deletion.remove('buttons', id, confirm === 'true');
  }
}
