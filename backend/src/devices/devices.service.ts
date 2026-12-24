import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { sqliteConnection, type SqliteConnection } from '../db/sqlite.js';
import { codedError, notFound } from '../http/error-response.js';
import { JobInvalidation } from '../jobs/job-invalidation.service.js';
import { Room } from '../rooms/room.entity.js';
import { BUTTON_TEMPLATES } from './button-templates.js';
import { ButtonsService } from './buttons.service.js';
import { deviceResources } from './device-resources.js';
import { Device } from './device.entity.js';
import type { CreateDeviceDto, DeviceDetails, UpdateDeviceDto } from './devices.dto.js';
import { uniqueName } from './unique-name.js';

/**
 * The message for a device name already used in its room.
 *
 * @param name The name.
 * @returns The message.
 */
const taken = (name: string) => `A device named "${name}" already exists in this room`;

/**
 * Checks that a device can be in a room and use a node. Run it in the same synchronous block as the
 * write, so that neither can change in between.
 *
 * @param db The shared connection.
 * @param roomId The device's room.
 * @param nodeId Its node, or null for none.
 * @throws 404 `ROOM_NOT_FOUND` or `NODE_NOT_FOUND` for an unknown ID.
 * @throws 400 `NODE_NOT_IN_ROOM` if the node is not in the room.
 */
function checkRoute(db: SqliteConnection, roomId: number, nodeId: string | null): void {
  if (!db.prepare('SELECT 1 FROM rooms WHERE id = ?').get(roomId)) throw notFound('Room', roomId);
  if (nodeId === null) return;
  const node = db
    .prepare<{ roomId: number | null }>('SELECT roomId FROM nodes WHERE id = ?')
    .get(nodeId);
  if (!node) throw notFound('Node', nodeId);
  if (node.roomId !== roomId) {
    const message = `Node ${nodeId} is not in room ${roomId}`;
    throw codedError(HttpStatus.BAD_REQUEST, 'NODE_NOT_IN_ROOM', message);
  }
}

/** Stores the appliances and which room and node each belongs to. */
@Injectable()
export class DevicesService {
  /**
   * Takes the repositories and the services.
   *
   * @param devices The devices.
   * @param rooms The rooms they are in.
   * @param buttons Lists the buttons of a device.
   * @param invalidation Told when a device changes its node.
   */
  constructor(
    @InjectRepository(Device) private readonly devices: Repository<Device>,
    @InjectRepository(Room) private readonly rooms: Repository<Room>,
    private readonly buttons: ButtonsService,
    private readonly invalidation: JobInvalidation,
  ) {}

  /**
   * Lists the devices, without their buttons.
   *
   * @param roomId Only those of this room, if given.
   * @returns The devices, sorted by name, then ID.
   * @throws 404 `ROOM_NOT_FOUND` for an unknown room.
   */
  async list(roomId?: number): Promise<Device[]> {
    if (roomId !== undefined && !(await this.rooms.existsBy({ id: roomId }))) {
      throw notFound('Room', roomId);
    }
    return this.devices.find({
      where: roomId === undefined ? {} : { roomId },
      order: { name: 'ASC', id: 'ASC' },
    });
  }

  /**
   * Looks a device up.
   *
   * @param id Device ID.
   * @returns The device with its buttons.
   * @throws 404 `DEVICE_NOT_FOUND` for an unknown ID.
   */
  async get(id: number): Promise<DeviceDetails> {
    const device = await this.devices.findOneBy({ id });
    if (!device) throw notFound('Device', id);
    return Object.assign(device, { buttons: await this.buttons.list(id) });
  }

  /**
   * Stores a new device and, with `useTemplate`, the buttons of its type, all or nothing.
   *
   * @param dto The validated body.
   * @returns The device with its buttons.
   * @throws 404 `ROOM_NOT_FOUND` or `NODE_NOT_FOUND` for an unknown ID.
   * @throws 400 `NODE_NOT_IN_ROOM` if the node is not in the room.
   * @throws {ConflictException} If the room already has a device of that name.
   */
  async create(dto: CreateDeviceDto): Promise<DeviceDetails> {
    const db = await sqliteConnection(this.devices.manager.dataSource);
    const { roomId, nodeId = null, name, description = null, type } = dto;
    // Synchronous: a TypeORM transaction would let other requests' writes into it.
    const id = db.transaction(() => {
      checkRoute(db, roomId, nodeId);
      const device = db.prepare(
        'INSERT INTO devices(roomId, nodeId, name, description, type) VALUES (?, ?, ?, ?, ?)',
      );
      const { lastInsertRowid } = uniqueName('devices_room_name', taken(name), () =>
        device.run(roomId, nodeId, name, description, type),
      );
      const button = db.prepare(
        'INSERT INTO buttons(deviceId, name, description) VALUES (?, ?, ?)',
      );
      for (const template of dto.useTemplate ? BUTTON_TEMPLATES[type] : []) {
        button.run(lastInsertRowid, template.name, template.description);
      }
      return lastInsertRowid;
    })();
    return this.get(id);
  }

  /**
   * Changes a device. Moving it to another room without naming a node leaves it without one. If its
   * node changes, jobs waiting to use it are cancelled. A body that changes nothing writes nothing,
   * so `updatedAt` stays.
   *
   * @param id Device ID.
   * @param dto The validated body.
   * @returns The device with its buttons.
   * @throws 404 `DEVICE_NOT_FOUND`, `ROOM_NOT_FOUND` or `NODE_NOT_FOUND` for an unknown ID.
   * @throws 400 `NODE_NOT_IN_ROOM` if the node is not in the room.
   * @throws {ConflictException} If the room already has a device of that name.
   */
  async update(id: number, dto: UpdateDeviceDto): Promise<DeviceDetails> {
    const db = await sqliteConnection(this.devices.manager.dataSource);
    // No await until the jobs are cancelled, so no other change is overwritten or missed.
    const current = db
      .prepare<Pick<Device, 'roomId' | 'nodeId' | 'name' | 'description' | 'type'>>(
        'SELECT roomId, nodeId, name, description, type FROM devices WHERE id = ?',
      )
      .get(id);
    if (!current) throw notFound('Device', id);
    const roomId = dto.roomId ?? current.roomId;
    const keptNodeId = roomId === current.roomId ? current.nodeId : null;
    const nodeId = dto.nodeId === undefined ? keptNodeId : dto.nodeId;
    const name = dto.name ?? current.name;
    const description = dto.description === undefined ? current.description : dto.description;
    checkRoute(db, roomId, nodeId);
    const values = [roomId, nodeId, name, description, dto.type ?? current.type];
    const update = db.prepare(
      `UPDATE devices SET roomId = ?, nodeId = ?, name = ?, description = ?, type = ?,
         updatedAt = datetime('now')
       WHERE id = ? AND (roomId, nodeId, name, description, type) IS NOT (?, ?, ?, ?, ?)`,
    );
    uniqueName('devices_room_name', taken(name), () => update.run(...values, id, ...values));
    if (nodeId !== current.nodeId) {
      this.invalidation.invalidate(deviceResources(db, 'id', id));
    }
    return this.get(id);
  }
}
