import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { ErrorResponse } from '../http/error-response.js';
import { Node } from './node.entity.js';
import { AssignRoomDto } from './nodes.dto.js';
import { NodesService } from './nodes.service.js';

@ApiTags('nodes')
@Controller('nodes')
export class NodesController {
  constructor(private readonly nodes: NodesService) {}

  @Get()
  @ApiOkResponse({
    type: Node,
    isArray: true,
    description: 'Sorted by id. Nodes register themselves over MQTT; the API cannot create them.',
  })
  list() {
    return this.nodes.list();
  }

  @Patch(':id')
  @ApiParam({ name: 'id', example: 'esp-a1b2c3' })
  @ApiOkResponse({ type: Node })
  @ApiBadRequestResponse({
    type: ErrorResponse,
    description: 'Unknown room, or missing/invalid roomId',
  })
  @ApiNotFoundResponse({ type: ErrorResponse, description: 'Unknown node' })
  assignRoom(@Param('id') id: string, @Body() dto: AssignRoomDto) {
    return this.nodes.assignRoom(id, dto.roomId);
  }
}
