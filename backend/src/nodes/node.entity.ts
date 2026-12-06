import { ApiProperty } from '@nestjs/swagger';
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Room } from '../rooms/room.entity.js';

/** An ESP IR node, identified by its MAC-based node ID (issue #3). */
@Entity('nodes')
export class Node {
  /** e.g. "esp-a1b2c3", the <node> in aura/<node>/... */
  @ApiProperty({ example: 'esp-a1b2c3', pattern: '^esp-[0-9a-f]{6}$' })
  @PrimaryColumn()
  id!: string;

  @ApiProperty({ type: 'integer', nullable: true, example: 1 })
  @Column({ type: 'integer', nullable: true })
  roomId!: number | null;

  @ApiProperty({
    type: () => Room,
    nullable: true,
    description: 'Always included in API responses',
  })
  @ManyToOne(() => Room, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'roomId' })
  room?: Room | null;

  @ApiProperty({ description: "From the node's MQTT status (Last Will when it drops off)" })
  @Column({ default: false })
  online!: boolean;

  @ApiProperty({ type: Date, nullable: true, description: 'Time of the last status change' })
  @Column({ type: 'datetime', nullable: true })
  lastSeenAt!: Date | null;

  @ApiProperty()
  @CreateDateColumn()
  createdAt!: Date;

  @ApiProperty()
  @UpdateDateColumn()
  updatedAt!: Date;
}
