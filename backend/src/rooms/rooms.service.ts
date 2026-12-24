import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { notFound } from '../http/error-response.js';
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
    if (!room) throw notFound('Room', id);
    return this.save(this.rooms.merge(room, dto));
  }

  /**
   * Delete only rooms without devices until #25 adds confirmed deletion.
   * @param {number} id Room whose nodes will be unassigned.
   * @returns {Promise<void>} Resolves after deletion.
   * @throws {ConflictException} For populated rooms.
   * @throws {NotFoundException} For unknown rooms.
   */
  async remove(id: number): Promise<void> {
    // Keep the guard in the DELETE so a concurrent insert cannot slip through.
    const { affected } = await this.rooms
      .createQueryBuilder()
      .delete()
      .where('id = :id', { id })
      .andWhere('NOT EXISTS (SELECT 1 FROM devices WHERE roomId = :id)')
      .execute();
    if (!affected && (await this.rooms.existsBy({ id }))) {
      throw new ConflictException('Cannot delete a room containing devices');
    }
    if (!affected) throw notFound('Room', id);
  }

  /**
   * Inserts or updates a room.
   *
   * @param room The room to store.
   * @returns The stored room.
   * @throws {ConflictException} If the name is taken.
   */
  private async save(room: Room): Promise<Room> {
    try {
      // Every query shares one connection: a transaction held across `save`'s awaits would roll
      // back other requests' writes along with a failed one.
      return await this.rooms.save(room, { transaction: false });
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
