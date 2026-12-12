import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { VERSION } from './version.js';

export const SWAGGER_UI_PATH = 'docs';
export const OPENAPI_JSON_PATH = 'docs/openapi.json';

/**
 * Swagger UI at /docs and the OpenAPI document at /docs/openapi.json (for client codegen).
 * Schemas come from explicit @Api* decorators: the Nest CLI plugin that infers them needs the
 * TypeScript compiler API, which TS 7 doesn't have.
 */
export function setupSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('AURA API')
    .setDescription(
      'Backend of the AURA IR hub. No auth: reachable only through Tailscale. ' +
        'Errors use the ErrorResponse shape. Architecture: GitHub issue #3.',
    )
    .setVersion(VERSION)
    .build();
  SwaggerModule.setup(SWAGGER_UI_PATH, app, SwaggerModule.createDocument(app, config), {
    jsonDocumentUrl: OPENAPI_JSON_PATH,
  });
}
