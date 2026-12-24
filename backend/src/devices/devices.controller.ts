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
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { ApiDeletion } from '../deletion/api-deletion.js';
import { DeletionService } from '../deletion/deletion.service.js';
import { ErrorResponse } from '../http/error-response.js';
import { CreateButtonDto } from './buttons.dto.js';
import { ButtonsService } from './buttons.service.js';
import { Device } from './device.entity.js';
import { ButtonResponse, CreateDeviceDto, DeviceDetails, UpdateDeviceDto } from './devices.dto.js';
import { DevicesService } from './devices.service.js';

const INVALID_BODY = { type: ErrorResponse, description: 'Invalid body or non-numeric id' };
const INVALID_ROUTE = {
  type: ErrorResponse,
  description: 'Invalid body or non-numeric id, or the node is not in the room (NODE_NOT_IN_ROOM)',
};
const NOT_FOUND = { type: ErrorResponse, description: 'Unknown device, room or node' };
const NAME_TAKEN = { type: ErrorResponse, description: 'Name already taken' };

/** Manages the appliances, and the list of buttons of each. */
@ApiTags('devices')
@Controller('devices')
export class DevicesController {
  /**
   * Takes the services.
   *
   * @param devices Manages the devices.
   * @param buttons Manages their buttons.
   * @param deletion Deletes devices.
   */
  constructor(
    private readonly devices: DevicesService,
    private readonly buttons: ButtonsService,
    private readonly deletion: DeletionService,
  ) {}

  /**
   * Lists the devices.
   *
   * @param roomId Only those of this room, if given.
   * @returns The devices, without their buttons.
   * @throws 404 `ROOM_NOT_FOUND` for an unknown room.
   */
  @Get()
  @ApiQuery({ name: 'roomId', type: 'integer', required: false })
  @ApiOkResponse({ type: Device, isArray: true, description: 'Sorted by name, then id' })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'Non-numeric roomId' })
  @ApiNotFoundResponse({ type: ErrorResponse, description: 'Unknown room' })
  list(@Query('roomId', new ParseIntPipe({ optional: true })) roomId?: number) {
    return this.devices.list(roomId);
  }

  /**
   * Adds a device.
   *
   * @param dto The body.
   * @returns The device with its buttons.
   * @throws 400, 404 or 409, as {@link DevicesService.create}.
   */
  @Post()
  @ApiCreatedResponse({ type: DeviceDetails })
  @ApiBadRequestResponse(INVALID_ROUTE)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse(NAME_TAKEN)
  create(@Body() dto: CreateDeviceDto) {
    return this.devices.create(dto);
  }

  /**
   * Looks a device up.
   *
   * @param id Device ID.
   * @returns The device with its buttons.
   * @throws 404 `DEVICE_NOT_FOUND` for an unknown ID.
   */
  @Get(':id')
  @ApiOkResponse({ type: DeviceDetails })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'Non-numeric id' })
  @ApiNotFoundResponse(NOT_FOUND)
  get(@Param('id', ParseIntPipe) id: number) {
    return this.devices.get(id);
  }

  /**
   * Changes a device.
   *
   * @param id Device ID.
   * @param dto The body.
   * @returns The device with its buttons.
   * @throws 400, 404 or 409, as {@link DevicesService.update}.
   */
  @Patch(':id')
  @ApiOkResponse({ type: DeviceDetails })
  @ApiBadRequestResponse(INVALID_ROUTE)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse(NAME_TAKEN)
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateDeviceDto) {
    return this.devices.update(id, dto);
  }

  /**
   * Deletes a device.
   *
   * @param id Device ID.
   * @param confirm `true` to delete its buttons too.
   * @returns Resolves once deleted.
   * @throws 404 or 409, as {@link DeletionService.remove}.
   */
  @Delete(':id')
  @HttpCode(204)
  @ApiDeletion('Deleted with its buttons')
  remove(@Param('id', ParseIntPipe) id: number, @Query('confirm') confirm?: string) {
    return this.deletion.remove('devices', id, confirm === 'true');
  }

  /**
   * Lists the buttons of a device.
   *
   * @param id Device ID.
   * @returns Its buttons.
   * @throws 404 `DEVICE_NOT_FOUND` for an unknown ID.
   */
  @Get(':id/buttons')
  @ApiOkResponse({ type: ButtonResponse, isArray: true, description: 'In the order added' })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'Non-numeric id' })
  @ApiNotFoundResponse(NOT_FOUND)
  listButtons(@Param('id', ParseIntPipe) id: number) {
    return this.buttons.list(id);
  }

  /**
   * Adds an unlearned button to a device.
   *
   * @param id Device ID.
   * @param dto The body.
   * @returns The stored button.
   * @throws 404 or 409, as {@link ButtonsService.create}.
   */
  @Post(':id/buttons')
  @ApiCreatedResponse({ type: ButtonResponse })
  @ApiBadRequestResponse(INVALID_BODY)
  @ApiNotFoundResponse(NOT_FOUND)
  @ApiConflictResponse(NAME_TAKEN)
  createButton(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateButtonDto) {
    return this.buttons.create(id, dto);
  }
}
