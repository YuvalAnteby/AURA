# Backend REST API

**Approved by the frontend (2026-12-06).** New endpoints may be added later; changes to these need the frontend's OK.

**Interactive docs:** run the backend locally (`npm run dev` in `backend/`) and open [localhost:3000/docs](http://localhost:3000/docs) for Swagger UI, or [localhost:3000/docs/openapi.json](http://localhost:3000/docs/openapi.json) for the OpenAPI document (e.g. to generate a typed client). Both are generated from the code, so they're always current; they're off in production (`NODE_ENV=production`, as in the Docker image).

JSON in and out, camelCase fields, dates as ISO 8601 strings. No auth in the app: the Pi is only reachable through Tailscale (issue #3).

Errors use Nest's shape: `{ "statusCode": 404, "message": "Room 7 not found", "error": "Not Found" }`. For a 400, `message` is a list of the failed validations.

## Health

`GET /health` → `200 { "status": "ok", "mqtt": "connected" | "disconnected" }`

## Rooms

A room is how people (and later the LLM) refer to a node: "the living room".

```json
{ "id": 1, "name": "Living room", "description": "TV, soundbar and AC", "createdAt": "…", "updatedAt": "…" }
```

| Request | Body | Success | Errors |
|---|---|---|---|
| `GET /rooms` | | `200` rooms, sorted by name | |
| `POST /rooms` | `{ "name", "description"? }` | `201` the room | `400` invalid, `409` name taken |
| `PATCH /rooms/:id` | `{ "name"?, "description"? }` | `200` the room | `400`, `404`, `409` |
| `DELETE /rooms/:id` | | `204`; its nodes become unassigned | `404`, `409` room contains devices |

- `name`: required on create, trimmed, 1–50 characters, unique.
- `description`: optional, trimmed, up to 500 characters, `null` clears it.
- Unknown fields are rejected with `400`.

## Nodes

Nodes are the ESP IR units. They are created automatically the first time they connect to the broker; the API can't create or delete them.

```json
{
  "id": "esp-a1b2c3",
  "roomId": 1,
  "room": { "id": 1, "name": "Living room", "description": "…", "createdAt": "…", "updatedAt": "…" },
  "online": true,
  "lastSeenAt": "2026-12-06T10:00:00.000Z",
  "createdAt": "…",
  "updatedAt": "…"
}
```

| Request | Body | Success | Errors |
|---|---|---|---|
| `GET /nodes` | | `200` nodes with their room (or `null`), sorted by id | |
| `PATCH /nodes/:id` | `{ "roomId": number \| null }` | `200` the node | `404` unknown node, `400` unknown room / missing or invalid `roomId` |

`online` and `lastSeenAt` come from the node's MQTT status; `lastSeenAt` is the time of its last status change.
