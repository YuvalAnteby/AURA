import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ApiDeletion } from '../deletion/api-deletion.js';
import { DeletionService } from '../deletion/deletion.service.js';
import { ErrorResponse } from '../http/error-response.js';
import { Room } from './room.entity.js';
import { CreateRoomDto, UpdateRoomDto } from './rooms.dto.js';
import { RoomsService } from './rooms.service.js';

/** Manages the rooms. */
@ApiTags('rooms')
@Controller('rooms')
export class RoomsController {
  /**
   * Takes the services.
   *
   * @param rooms Manages the rooms.
   * @param deletion Deletes them.
   */
  constructor(
    private readonly rooms: RoomsService,
    private readonly deletion: DeletionService,
  ) {}

  @Get()
  @ApiOkResponse({ type: Room, isArray: true, description: 'Sorted by name' })
  list() {
    return this.rooms.list();
  }

  @Post()
  @ApiCreatedResponse({ type: Room })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'Invalid body' })
  @ApiConflictResponse({ type: ErrorResponse, description: 'Name already taken' })
  create(@Body() dto: CreateRoomDto) {
    return this.rooms.create(dto);
  }

  @Patch(':id')
  @ApiOkResponse({ type: Room })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'Invalid body or non-numeric id' })
  @ApiNotFoundResponse({ type: ErrorResponse })
  @ApiConflictResponse({ type: ErrorResponse, description: 'Name already taken' })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateRoomDto) {
    return this.rooms.update(id, dto);
  }

  /**
   * Deletes a room.
   *
   * @param id Room ID.
   * @param confirm `true` to delete its devices and buttons too.
   * @returns Resolves once deleted.
   * @throws 404 or 409, as {@link DeletionService.remove}.
   */
  @Delete(':id')
  @HttpCode(204)
  @ApiDeletion('Deleted with its devices and buttons; its nodes become unassigned')
  remove(@Param('id', ParseIntPipe) id: number, @Query('confirm') confirm?: string) {
    return this.deletion.remove('rooms', id, confirm === 'true');
  }
}
