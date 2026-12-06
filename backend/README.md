# AURA backend

NestJS on Node 26, TypeScript 7. Architecture and the ESP contract: issue #3.

There is no Nest CLI: TypeScript 7.0 has no compiler API, which `nest build` needs. Plain `tsc` does the job.

```bash
cp .env.example .env
npm ci
npm run dev        # tsc --watch + node --watch
```

| Script                    | What it does                                             |
| ------------------------- | -------------------------------------------------------- |
| `build` / `start`         | compile to `dist/`, run it                               |
| `lint`                    | oxlint with type-aware rules (warnings fail)             |
| `format` / `format:check` | oxfmt                                                    |
| `typecheck`               | `tsc` over `src` and `test`                              |
| `test`                    | Vitest (SWC transform, so decorator metadata is emitted) |

Keep injected classes as value imports (`import { Foo }`, never `import type { Foo }`): Nest reads constructor types at runtime.
