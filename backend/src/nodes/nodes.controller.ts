import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { AssignRoomDto } from './nodes.dto.js';
import { NodesService } from './nodes.service.js';

@Controller('nodes')
export class NodesController {
  constructor(private readonly nodes: NodesService) {}

  @Get()
  list() {
    return this.nodes.list();
  }

  @Patch(':id')
  assignRoom(@Param('id') id: string, @Body() dto: AssignRoomDto) {
    return this.nodes.assignRoom(id, dto.roomId);
  }
}
