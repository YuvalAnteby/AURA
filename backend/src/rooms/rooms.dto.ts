import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateRoomDto {
  @ApiProperty({
    minLength: 1,
    maxLength: 50,
    example: 'Living room',
    description: 'Trimmed. Unique.',
  })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  name!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 500,
    example: 'TV, soundbar and AC',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  description?: string | null;
}

export class UpdateRoomDto {
  // Not @IsOptional(): it also skips null, and a null name would hit the NOT NULL column as a 500.
  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 50,
    description: 'Trimmed. Unique. Omit to keep; null is rejected.',
  })
  @ValidateIf((_dto: UpdateRoomDto, value: unknown) => value !== undefined)
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  name?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 500,
    description: 'Omit to keep; null clears it.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  description?: string | null;
}
