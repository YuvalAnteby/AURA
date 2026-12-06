import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Room } from '../rooms/room.entity.js';
import { Node } from './node.entity.js';

@Injectable()
export class NodesService {
  constructor(
    @InjectRepository(Node) private readonly nodes: Repository<Node>,
    @InjectRepository(Room) private readonly rooms: Repository<Room>,
  ) {}

  list(): Promise<Node[]> {
    return this.nodes.find({ relations: { room: true }, order: { id: 'ASC' } });
  }

  async assignRoom(id: string, roomId: number | null): Promise<Node> {
    if (!(await this.nodes.existsBy({ id }))) throw new NotFoundException(`Node ${id} not found`);
    if (roomId !== null && !(await this.rooms.existsBy({ id: roomId }))) {
      throw new BadRequestException(`Room ${roomId} does not exist`);
    }
    await this.nodes.update({ id }, { roomId });
    return this.nodes.findOneOrFail({ where: { id }, relations: { room: true } });
  }

  /** Creates the node on first sight, otherwise updates it. The room assignment is never touched. */
  async setStatus(id: string, online: boolean, at = new Date()): Promise<void> {
    await this.nodes.upsert({ id, online, lastSeenAt: at }, ['id']);
  }

  /** Called on every broker (re)connect, before the retained statuses arrive and re-mark the live nodes. */
  async markAllOffline(): Promise<void> {
    await this.nodes.update({ online: true }, { online: false });
  }
}
