import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { sqliteConnection } from '../db/sqlite.js';
import { notFound } from '../http/error-response.js';
import { Button } from './button.entity.js';
import type { CreateButtonDto, UpdateButtonDto } from './buttons.dto.js';
import { Device } from './device.entity.js';
import { toButtonResponse, type ButtonResponse } from './devices.dto.js';
import { uniqueName } from './unique-name.js';

/**
 * The message for a button name already used on its device.
 *
 * @param name The name.
 * @returns The message.
 */
const taken = (name: string) => `A button named "${name}" already exists on this device`;

/** Stores the buttons of the devices. */
@Injectable()
export class ButtonsService {
  /**
   * Takes the repositories.
   *
   * @param buttons The buttons.
   * @param devices The devices they belong to.
   */
  constructor(
    @InjectRepository(Button) private readonly buttons: Repository<Button>,
    @InjectRepository(Device) private readonly devices: Repository<Device>,
  ) {}

  /**
   * Lists the buttons of a device.
   *
   * @param deviceId The device.
   * @returns Its buttons, in the order they were added.
   * @throws 404 `DEVICE_NOT_FOUND` for an unknown device.
   */
  async list(deviceId: number): Promise<ButtonResponse[]> {
    if (!(await this.devices.existsBy({ id: deviceId }))) throw notFound('Device', deviceId);
    const buttons = await this.buttons.find({ where: { deviceId }, order: { id: 'ASC' } });
    return buttons.map(toButtonResponse);
  }

  /**
   * Looks a button up.
   *
   * @param id Button ID.
   * @returns The button.
   * @throws 404 `BUTTON_NOT_FOUND` for an unknown ID.
   */
  async get(id: number): Promise<ButtonResponse> {
    const button = await this.buttons.findOneBy({ id });
    if (!button) throw notFound('Button', id);
    return toButtonResponse(button);
  }

  /**
   * Stores a new, unlearned button.
   *
   * @param deviceId The device to add it to.
   * @param dto The validated body.
   * @returns The stored button.
   * @throws 404 `DEVICE_NOT_FOUND` for an unknown device.
   * @throws {ConflictException} If the device already has a button of that name.
   */
  async create(deviceId: number, dto: CreateButtonDto): Promise<ButtonResponse> {
    const db = await sqliteConnection(this.buttons.manager.dataSource);
    if (!db.prepare('SELECT 1 FROM devices WHERE id = ?').get(deviceId)) {
      throw notFound('Device', deviceId);
    }
    const insert = db.prepare('INSERT INTO buttons(deviceId, name, description) VALUES (?, ?, ?)');
    const { lastInsertRowid } = uniqueName('buttons_device_name', taken(dto.name), () =>
      insert.run(deviceId, dto.name, dto.description ?? null),
    );
    return this.get(lastInsertRowid);
  }

  /**
   * Renames or describes a button. Its signal is never written. A body that changes nothing writes
   * nothing, so `updatedAt` stays.
   *
   * @param id Button ID.
   * @param dto The validated body.
   * @returns The button as stored.
   * @throws 404 `BUTTON_NOT_FOUND` for an unknown ID.
   * @throws {ConflictException} If its device already has a button of that name.
   */
  async update(id: number, dto: UpdateButtonDto): Promise<ButtonResponse> {
    const db = await sqliteConnection(this.buttons.manager.dataSource);
    // No await between the read and the write, so no other change is overwritten.
    const current = db
      .prepare<Pick<Button, 'name' | 'description'>>(
        'SELECT name, description FROM buttons WHERE id = ?',
      )
      .get(id);
    if (!current) throw notFound('Button', id);
    const name = dto.name ?? current.name;
    const description = dto.description === undefined ? current.description : dto.description;
    const values = [name, description];
    const update = db.prepare(
      `UPDATE buttons SET name = ?, description = ?, updatedAt = datetime('now')
       WHERE id = ? AND (name, description) IS NOT (?, ?)`,
    );
    uniqueName('buttons_device_name', taken(name), () => update.run(...values, id, ...values));
    return this.get(id);
  }
}
