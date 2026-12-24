import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Trims a submitted string and leaves anything else for the validators to reject.
 *
 * @param params The transformation parameters.
 * @param params.value The submitted value.
 * @returns The trimmed string, or the value itself.
 */
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** The name and description that rooms, devices and buttons share. */
export class NamedDto {
  @ApiProperty({ minLength: 1, maxLength: 50, description: 'Trimmed. Unique.' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  description?: string | null;
}
