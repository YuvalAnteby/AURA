import { PartialType } from '@nestjs/swagger';
import { NamedDto } from '../http/named.dto.js';

/** Body of `POST /devices/:id/buttons`. */
export class CreateButtonDto extends NamedDto('on its device') {}

/** Body of `PATCH /buttons/:id`: omitted fields are kept, and only `description` may be null. */
export class UpdateButtonDto extends PartialType(CreateButtonDto, { skipNullProperties: false }) {}
