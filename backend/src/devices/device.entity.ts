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

/** Appliance owned by a room, optionally routed through a local node. */
@Entity('devices')
@Index('devices_room_name', { synchronize: false })
@Index(['nodeId'])
@Check('device_type', "type IN ('TV','AC','SPEAKER','FAN','OTHER')")
@Check('device_name', "trim(name, char(9,10,11,12,13,32,160)) <> ''")
export class Device {
  @PrimaryGeneratedColumn() id!: number;
  @Column() roomId!: number;
  @ManyToOne(() => Room, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'roomId' })
  room?: Room;
  @Column({ type: 'varchar', nullable: true }) nodeId!: string | null;
  @ManyToOne(() => Node, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'nodeId' })
  node?: Node | null;
  @Column() name!: string;
  @Column({ type: 'text', nullable: true }) description!: string | null;
  @Column({ type: 'varchar' }) type!: 'TV' | 'AC' | 'SPEAKER' | 'FAN' | 'OTHER';
  @CreateDateColumn() createdAt!: Date;
  @UpdateDateColumn() updatedAt!: Date;
}
