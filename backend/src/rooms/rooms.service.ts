import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { Room } from './room.entity.js';
import { CreateRoomDto, UpdateRoomDto } from './rooms.dto.js';

@Injectable()
export class RoomsService {
  constructor(@InjectRepository(Room) private readonly rooms: Repository<Room>) {}

  list(): Promise<Room[]> {
    return this.rooms.find({ order: { name: 'ASC' } });
  }

  create(dto: CreateRoomDto): Promise<Room> {
    return this.save(this.rooms.create(dto));
  }

  async update(id: number, dto: UpdateRoomDto): Promise<Room> {
    const room = await this.rooms.findOneBy({ id });
    if (!room) throw new NotFoundException(`Room ${id} not found`);
    return this.save(this.rooms.merge(room, dto));
  }

  /** Its nodes become unassigned (ON DELETE SET NULL). */
  async remove(id: number): Promise<void> {
    const { affected } = await this.rooms.delete(id);
    if (!affected) throw new NotFoundException(`Room ${id} not found`);
  }

  private async save(room: Room): Promise<Room> {
    try {
      return await this.rooms.save(room);
    } catch (e) {
      if (
        e instanceof QueryFailedError &&
        e.message.includes('UNIQUE constraint failed: rooms.name')
      ) {
        throw new ConflictException(`A room named "${room.name}" already exists`);
      }
      throw e;
    }
  }
}
