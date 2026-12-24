import { ApiProperty } from '@nestjs/swagger';
import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Node } from '../nodes/node.entity.js';
import { Room } from '../rooms/room.entity.js';

/** The kinds of appliance. */
export const DEVICE_TYPES = ['TV', 'AC', 'SPEAKER', 'FAN', 'OTHER'] as const;

/** One of {@link DEVICE_TYPES}. */
export type DeviceType = (typeof DEVICE_TYPES)[number];

/** Appliance owned by a room, optionally routed through a local node. */
@Entity('devices')
@Index('devices_room_name', { synchronize: false })
@Index(['nodeId'])
@Check('device_type', "type IN ('TV','AC','SPEAKER','FAN','OTHER')")
@Check('device_name', "trim(name, char(9,10,11,12,13,32,160)) <> ''")
export class Device {
  @ApiProperty({ example: 1 })
  @PrimaryGeneratedColumn()
  id!: number;

  @ApiProperty({ example: 1 })
  @Column()
  roomId!: number;
  @ManyToOne(() => Room, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'roomId' })
  room?: Room;

  @ApiProperty({ type: String, nullable: true, example: 'esp-a1b2c3' })
  @Column({ type: 'varchar', nullable: true })
  nodeId!: string | null;
  @ManyToOne(() => Node, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'nodeId' })
  node?: Node | null;

  @ApiProperty({ example: 'TV', maxLength: 50 })
  @Column()
  name!: string;

  @ApiProperty({ type: String, nullable: true, maxLength: 500 })
  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @ApiProperty({ enum: DEVICE_TYPES })
  @Column({ type: 'varchar' })
  type!: DeviceType;

  @ApiProperty()
  @CreateDateColumn()
  createdAt!: Date;

  @ApiProperty()
  @UpdateDateColumn()
  updatedAt!: Date;
}
