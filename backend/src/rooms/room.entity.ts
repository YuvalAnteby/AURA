import { ApiProperty } from '@nestjs/swagger';
import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('rooms')
export class Room {
  @ApiProperty({ example: 1 })
  @PrimaryGeneratedColumn()
  id!: number;

  @ApiProperty({ example: 'Living room', maxLength: 50 })
  @Column({ unique: true })
  name!: string;

  /** Free text shown in the UI and given to the LLM, e.g. "TV, soundbar and AC". */
  @ApiProperty({ type: String, nullable: true, maxLength: 500, example: 'TV, soundbar and AC' })
  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @ApiProperty()
  @CreateDateColumn()
  createdAt!: Date;

  @ApiProperty()
  @UpdateDateColumn()
  updatedAt!: Date;
}
