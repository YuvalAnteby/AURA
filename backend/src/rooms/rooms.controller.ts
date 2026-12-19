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
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ErrorResponse } from '../http/error-response.js';
import { Room } from './room.entity.js';
import { CreateRoomDto, UpdateRoomDto } from './rooms.dto.js';
import { RoomsService } from './rooms.service.js';

@ApiTags('rooms')
@Controller('rooms')
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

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

  @Delete(':id')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Deleted; its nodes become unassigned' })
  @ApiConflictResponse({ type: ErrorResponse, description: 'Room contains devices' })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'Non-numeric id' })
  @ApiNotFoundResponse({ type: ErrorResponse })
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.rooms.remove(id);
  }
}
