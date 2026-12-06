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
  @PrimaryColumn()
  id!: string;

  @Column({ type: 'integer', nullable: true })
  roomId!: number | null;

  @ManyToOne(() => Room, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'roomId' })
  room?: Room | null;

  @Column({ default: false })
  online!: boolean;

  @Column({ type: 'datetime', nullable: true })
  lastSeenAt!: Date | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
