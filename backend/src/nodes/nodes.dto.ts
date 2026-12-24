import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsPositive, ValidateIf } from 'class-validator';

export class AssignRoomDto {
  /** null unassigns the node. Required: leaving it out is a 400, not a silent no-op. */
  @ApiProperty({
    type: 'integer',
    nullable: true,
    minimum: 1,
    example: 1,
    description: 'null unassigns the node',
  })
  @ValidateIf((dto: AssignRoomDto) => dto.roomId !== null)
  @IsInt()
  @IsPositive()
  roomId!: number | null;
}

/** A node's presence, as announced when it goes online or offline. */
export class NodeStatus {
  @ApiProperty({ example: 'esp-a1b2c3' })
  id!: string;

  @ApiProperty()
  online!: boolean;

  @ApiProperty({ description: 'Time of its last status change' })
  lastSeenAt!: Date;
}
