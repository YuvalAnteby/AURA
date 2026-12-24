# AURA backend

NestJS on Node 26, TypeScript 7. Architecture and the ESP contract: issue #3. REST API: [API wiki](https://github.com/YuvalAnteby/AURA/wiki/API).

There is no Nest CLI: TypeScript 7.0 has no compiler API, which `nest build` needs. Plain `tsc` does the job.

```bash
cp .env.example .env
npm ci
npm run dev        # tsc --watch + node --watch
```

| Script                                           | What it does                                                  |
| ------------------------------------------------ | ------------------------------------------------------------- |
| `build` / `start`                                | compile to `dist/`, run it                                    |
| `lint`                                           | oxlint with type-aware rules (warnings fail)                  |
| `format` / `format:check`                        | oxfmt                                                         |
| `typecheck`                                      | `tsc` over `src` and `test`                                   |
| `test`                                           | Vitest (SWC transform, so decorator metadata is emitted)      |
| `migration:generate -- src/db/migrations/<Name>` | diff the entities against `DB_PATH` and write a migration     |
| `migration:check`                                | fail if the entities and the migrations disagree (runs in CI) |

## Versions and releases

`version` in `package.json` is managed by release-please: don't edit it by hand. It's bumped from conventional commit messages (`fix:` patch, `feat:` minor) when the release PR is merged, and shown by `/health` and Swagger. Details: [deploy/README.md](../deploy/README.md#releases-release-please).

## Database

SQLite through TypeORM and `better-sqlite3`, in WAL mode. `synchronize` is off: schema changes go through migrations, which run at startup.

To change the schema: edit the entity, run `npm run dev` once so your local DB is up to date, then `npm run migration:generate -- src/db/migrations/<Name>`, and add the new class to `src/db/migrations/index.ts`.

All queries share one connection, so whatever another request writes while a TypeORM transaction is open is rolled back with it. Don't use `dataSource.transaction()`, and pass `{ transaction: false }` to `save()`. When a write depends on a check, or takes several statements, run them without an `await` in between on the connection from `sqliteConnection()` (`src/db/sqlite.ts`), inside its `transaction()` if there is more than one write.

### Rebuilding tables

TypeORM changes most SQLite tables by copying them to a new one. It does not understand the triggers and expression indexes from the `Remotes` migration, so a generated migration that rebuilds `nodes`, `devices` or `buttons` fails until you edit it. In both `up` and `down`:

1. Before the generated statements, drop the triggers `devices_route_insert`, `devices_route_update` and `nodes_detach_devices`.
2. Replace any generated `devices_room_name` or `buttons_device_name` index on a `"null"` column with the original expression index.
3. After the generated statements, recreate all three triggers.

Copy the SQL from `src/db/migrations/1797672320689-Remotes.ts`. `migration:check` compares entities only, so it does not notice a missing trigger or expression index. The database tests do.

For a simple new column, replace the generated rebuild with `ALTER TABLE ... ADD COLUMN`, which leaves the triggers and indexes in place.

## API docs (Swagger)

`npm run dev`, then open `http://localhost:3000/docs` (Swagger UI) or `/docs/openapi.json` (OpenAPI, for client codegen). The contract summary for the frontend is [API wiki](https://github.com/YuvalAnteby/AURA/wiki/API). Swagger is off when `NODE_ENV=production`, which the Docker image sets.

Every schema needs explicit `@ApiProperty` / `@Api*Response` decorators: the Nest CLI plugin that would infer them uses the TypeScript compiler API, which TS 7 lacks. `test/openapi.e2e.test.ts` fails when a route, a status code or an entity field is missing from the document.

`package.json` overrides `@nestjs/swagger`'s optional `typescript` peer (it only wants TS ≤ 6 for that unused plugin).

Keep injected classes as value imports (`import { Foo }`, never `import type { Foo }`): Nest reads constructor types at runtime.
