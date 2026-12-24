import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  ValidateIf,
} from 'class-validator';
import { NamedDto } from '../http/named.dto.js';
import type { Button } from './button.entity.js';
import { Device, DEVICE_TYPES, type DeviceType } from './device.entity.js';

/** Body of `POST /devices`. */
export class CreateDeviceDto extends NamedDto('within its room') {
  @ApiProperty({ type: 'integer', minimum: 1, example: 1 })
  @IsInt()
  @IsPositive()
  roomId!: number;

  @ApiProperty({ enum: DEVICE_TYPES })
  @IsIn(DEVICE_TYPES)
  type!: DeviceType;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'esp-a1b2c3',
    description: "A node of the device's room, or null for none",
  })
  @IsOptional()
  @IsString()
  nodeId?: string | null;

  // Not @IsOptional(): it also skips null, which is not a boolean.
  @ApiPropertyOptional({ description: "Add the type's usual buttons, unlearned" })
  @ValidateIf((_dto: CreateDeviceDto, value: unknown) => value !== undefined)
  @IsBoolean()
  useTemplate?: boolean;
}

/** Body of `PATCH /devices/:id`: omitted fields are kept. */
export class UpdateDeviceDto extends PartialType(OmitType(CreateDeviceDto, ['useTemplate']), {
  skipNullProperties: false,
}) {}

/** A button as the API shows it. The stored signal is not part of it. */
export class ButtonResponse {
  @ApiProperty({ example: 1 })
  id!: number;

  @ApiProperty({ example: 1 })
  deviceId!: number;

  @ApiProperty({ example: 'Power', maxLength: 50 })
  name!: string;

  @ApiProperty({ type: String, nullable: true, maxLength: 500 })
  description!: string | null;

  @ApiProperty({ description: 'Whether a signal is stored' })
  isLearned!: boolean;

  @ApiProperty({ type: Date, nullable: true })
  learnedAt!: Date | null;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  updatedAt!: Date;
}

/** A device with its buttons. */
export class DeviceDetails extends Device {
  @ApiProperty({ type: [ButtonResponse], description: 'In the order they were added' })
  buttons!: ButtonResponse[];
}

/**
 * Copies what the API may show of a button.
 *
 * @param button The stored button.
 * @returns The button without its signal.
 */
export function toButtonResponse(button: Button): ButtonResponse {
  const { id, deviceId, name, description, isLearned, learnedAt, createdAt, updatedAt } = button;
  return { id, deviceId, name, description, isLearned, learnedAt, createdAt, updatedAt };
}
