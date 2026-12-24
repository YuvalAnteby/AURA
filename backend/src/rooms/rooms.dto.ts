import { PartialType } from '@nestjs/swagger';
import { NamedDto } from '../http/named.dto.js';

/** Body of `POST /rooms`. */
export class CreateRoomDto extends NamedDto('among rooms', {
  name: 'Living room',
  description: 'TV, soundbar and AC',
}) {}

/** Body of `PATCH /rooms/:id`: omitted fields are kept, and only `description` may be null. */
export class UpdateRoomDto extends PartialType(CreateRoomDto, { skipNullProperties: false }) {}
