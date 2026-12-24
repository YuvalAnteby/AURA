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

/**
 * Builds the base class for the name and description that rooms, devices and buttons share.
 *
 * @param unique Where the name must be unique, such as `among rooms`, for the API docs.
 * @param examples Example values for the API docs, if any.
 * @param examples.name A name.
 * @param examples.description A description.
 * @returns A new class to extend.
 */
export function NamedDto(unique: string, examples: { name?: string; description?: string } = {}) {
  /** The name and description of a request body. */
  class Named {
    @ApiProperty({
      minLength: 1,
      maxLength: 50,
      example: examples.name,
      description: `Trimmed. Unique ${unique}.`,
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
      example: examples.description,
      description: 'Trimmed. null clears it.',
    })
    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(500)
    description?: string | null;
  }
  return Named;
}
