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
import { Device } from './device.entity.js';

/** One remote action with the original firmware JSON kept verbatim. */
@Entity('buttons')
@Index('buttons_device_name', { synchronize: false })
@Check('button_name', "trim(name, char(9,10,11,12,13,32,160)) <> ''")
@Check('button_signal', "signal IS NULL OR (json_valid(signal) AND json_type(signal) = 'object')")
@Check('button_learned', '(signal IS NULL) = (learnedAt IS NULL)')
export class Button {
  @PrimaryGeneratedColumn() id!: number;
  @Column() deviceId!: number;
  @ManyToOne(() => Device, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'deviceId' })
  device?: Device;
  @Column() name!: string;
  @Column({ type: 'text', nullable: true }) description!: string | null;
  @Column({ type: 'text', nullable: true }) signal!: string | null;
  @Column({ type: 'datetime', nullable: true }) learnedAt!: Date | null;
  @CreateDateColumn() createdAt!: Date;
  @UpdateDateColumn() updatedAt!: Date;

  /** @returns {boolean} Whether this action has a stored signal. */
  get isLearned(): boolean {
    return this.signal != null;
  }
}
