import { IsInt, IsPositive, ValidateIf } from 'class-validator';

export class AssignRoomDto {
  /** null unassigns the node. Required: leaving it out is a 400, not a silent no-op. */
  @ValidateIf((dto: AssignRoomDto) => dto.roomId !== null)
  @IsInt()
  @IsPositive()
  roomId!: number | null;
}
