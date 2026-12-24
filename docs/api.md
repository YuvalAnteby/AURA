# Backend REST API

**Approved by the frontend (2026-12-06).** New endpoints may be added later; changes to these need the frontend's OK.

**Interactive docs:** run the backend locally (`npm run dev` in `backend/`) and open [localhost:3000/docs](http://localhost:3000/docs) for Swagger UI, or [localhost:3000/docs/openapi.json](http://localhost:3000/docs/openapi.json) for the OpenAPI document (e.g. to generate a typed client). Both are generated from the code, so they're always current; they're off in production (`NODE_ENV=production`, as in the Docker image).

JSON in and out, camelCase fields, dates as ISO 8601 strings. No auth in the app: the Pi is only reachable through Tailscale (issue #3).

Errors use Nest's shape: `{ "statusCode": 404, "message": "Room 7 not found", "error": "Not Found" }`. For a 400 from an invalid request body, `message` is a list of the failed validations; otherwise it is one string. Some errors also carry a machine-readable `code`, listed with the requests that return them: `{ "statusCode": 409, "message": "Node esp-a1b2c3 is offline", "error": "Conflict", "code": "NODE_OFFLINE" }`.

A `404` for an unknown room, node, device or button carries `ROOM_NOT_FOUND`, `NODE_NOT_FOUND`, `DEVICE_NOT_FOUND` or `BUTTON_NOT_FOUND`. A non-numeric room, device or button id is a `400`.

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
| `DELETE /rooms/:id` | | `204`; its devices and buttons are deleted and its nodes become unassigned | `404`, `409` `CONFIRMATION_REQUIRED` if it has devices ([confirming](#confirming-deletions)) |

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

Moving a node to another room, or unassigning it, leaves the devices it served without a node (`nodeId: null`) and ends their waiting jobs as `INVALIDATED`. Naming the room it is already in changes nothing.

`online` and `lastSeenAt` come from the node's MQTT status; `lastSeenAt` is the time of its last status change.

When the backend loses the broker, every node turns `online: false` at once, with `lastSeenAt` unchanged. The live ones come back on reconnect. A backend that starts while the broker is unreachable shows the last stored values until it first connects.

## Devices

A device is an appliance in a room. Its `nodeId` is the node that sends its IR signals, or `null`.

```json
{
  "id": 1,
  "roomId": 1,
  "nodeId": "esp-a1b2c3",
  "name": "TV",
  "description": null,
  "type": "TV",
  "createdAt": "2026-12-24T10:00:00.000Z",
  "updatedAt": "2026-12-24T10:00:00.000Z",
  "buttons": [
    {
      "id": 1,
      "deviceId": 1,
      "name": "Power",
      "description": "Turns the TV on or off",
      "isLearned": false,
      "learnedAt": null,
      "createdAt": "2026-12-24T10:00:00.000Z",
      "updatedAt": "2026-12-24T10:00:00.000Z"
    }
  ]
}
```

| Request | Body | Success | Errors |
|---|---|---|---|
| `GET /devices?roomId=` | | `200` devices without `buttons`, sorted by name, then id; `roomId` is optional: omit it for all rooms; an empty value is a `404` | `400` non-numeric `roomId`, `404` unknown room |
| `POST /devices` | `{ "roomId", "name", "type", "nodeId"?, "description"?, "useTemplate"? }` | `201` the device with `buttons` | `400`, `404`, `409` name taken |
| `GET /devices/:id` | | `200` the device with `buttons` in the order they were added | `404` |
| `PATCH /devices/:id` | `{ "roomId"?, "name"?, "type"?, "nodeId"?, "description"? }` | `200` the device with `buttons` | `400`, `404`, `409` name taken |
| `DELETE /devices/:id` | | `204`; its buttons are deleted | `404`, `409` `CONFIRMATION_REQUIRED` if it has buttons ([confirming](#confirming-deletions)) |

- `name`: required on create, trimmed, 1–50 characters, unique within its room ignoring case. Only ASCII letters are matched that way: `TV` and `tv` clash, `Été` and `été` don't.
- `type`: required on create; `TV`, `AC`, `SPEAKER`, `FAN` or `OTHER`.
- `description`: optional, trimmed, up to 500 characters, `null` clears it.
- `nodeId`: a node assigned to the device's room, online or not; `null` for none. A `PATCH` that changes `roomId` without naming a `nodeId` sets it to `null`.
- `useTemplate`: optional boolean, only on create. `true` adds the type's buttons below, unlearned. They are ordinary buttons afterwards.
- `buttons` can't be set here; unknown fields are rejected with `400`.
- A `404` can be for the device, or for the `roomId` or `nodeId` in the body; the `code` says which. A node that exists but isn't in the room is a `400` `NODE_NOT_IN_ROOM`.
- A change of `nodeId` ends the device's waiting jobs as `INVALIDATED`.

| `type` | Template buttons, in order |
|---|---|
| `SPEAKER` | Power, Volume up, Volume down, Mute |
| `TV` | Power, Volume up, Volume down, Mute, Channel up, Channel down, Input |
| `FAN` | Power, Speed, Oscillation |
| `AC`, `OTHER` | none |

Each comes with a short `description`, such as "Turns the TV on or off".

## Buttons

A button is one action of a device's remote, shaped as in the example above. It is created unlearned; learning (not available yet) will store its IR signal and set `isLearned` and `learnedAt`. The signal itself is never returned.

| Request | Body | Success | Errors |
|---|---|---|---|
| `GET /devices/:id/buttons` | | `200` buttons in the order they were added | `404` unknown device |
| `POST /devices/:id/buttons` | `{ "name", "description"? }` | `201` the button | `400`, `404` unknown device, `409` name taken |
| `GET /buttons/:id` | | `200` the button | `404` |
| `PATCH /buttons/:id` | `{ "name"?, "description"? }` | `200` the button; a learned signal is kept | `400`, `404`, `409` name taken |
| `DELETE /buttons/:id` | | `204` | `404`, `409` `CONFIRMATION_REQUIRED` if it is learned ([confirming](#confirming-deletions)) |

- `name` and `description`: as for devices; the name is unique within its device.
- Unknown fields, including `signal`, `learnedAt`, `isLearned` and `deviceId`, are rejected with `400`.

## Confirming deletions

A deletion that would lose more than the thing itself, or a learned signal, is first refused:

| `DELETE` of | Needs confirmation if |
|---|---|
| a room | it has devices |
| a device | it has buttons |
| a button | it is learned |

```json
{
  "statusCode": 409,
  "message": "Deleting room \"Den\" will permanently delete 2 devices and 7 buttons, including 3 learned signals. 1 node will be unassigned.",
  "error": "Conflict",
  "code": "CONFIRMATION_REQUIRED",
  "counts": { "devices": 2, "buttons": 7, "learnedSignals": 3, "nodesToUnassign": 1 }
}
```

Nothing has changed at this point. Show `message` as the warning and, if the user agrees, repeat the request with `?confirm=true` (no other value counts). `counts` include the device or button being deleted; a room itself is not counted. `nodesToUnassign` is `0` except for rooms.

Deletions can't be undone. Each one, confirmed or not needing it, ends the waiting jobs that use what was deleted as `INVALIDATED`; a job that is already running finishes.

## Jobs

A job is one command for one node: `send` IR, or `learn` a signal. Each node runs one job at a time and the others wait in order; different nodes work in parallel. Jobs are kept in memory only. There is no endpoint to create one yet: the send and learn requests will.

```json
{
  "id": "3f0e1c2a-9b7d-4e55-8a11-0c6f2d9e4b10",
  "nodeId": "esp-a1b2c3",
  "type": "send",
  "status": "failed",
  "errorCode": "EXPIRED",
  "reason": null,
  "outcomeUnknown": false,
  "createdAt": "2026-12-24T10:00:00.000Z",
  "startedAt": null,
  "finishedAt": "2026-12-24T10:00:30.000Z"
}
```

| Request | Success | Errors |
|---|---|---|
| `GET /jobs/:id` | `200` the job | `404` unknown job |
| `DELETE /jobs/:id` | `204`; the job turns `cancelled` and is never sent | `404`, `409` `JOB_NOT_CANCELLABLE` (running or finished) |

- `id`: a UUID v4, never reused.
- `status`: `queued` → `running` → `completed`, `failed` or `timed_out`. A `queued` job can also become `cancelled` or `failed`.
- `completed` means the node emitted the IR (or captured a signal), not that the appliance reacted.
- `outcomeUnknown: true` means the node may have run the command all the same. Don't repeat such a command automatically: many IR codes toggle.
- Don't repeat a `COMMAND_FAILED` command automatically either: earlier steps of a sequence may have been emitted.
- `reason`: the node's explanation for `COMMAND_FAILED` and `COMMAND_INVALID`, otherwise `null`.
- `startedAt` is when the command was sent (`null` if it never was), `finishedAt` when the job ended.
- A finished job stays readable for `JOB_RETENTION_MS` (10 minutes), then it is a `404`. So is every job from before a backend restart.

`errorCode` is `null` for `queued`, `running` and `completed` jobs:

| `errorCode` | `status` | Meaning | `outcomeUnknown` |
|---|---|---|---|
| `EXPIRED` | `failed` | Waited longer than `JOB_MAX_WAIT_MS` (30 s) | `false` |
| `NODE_OFFLINE` | `failed` | The node went offline before the job was sent | `false` |
| `MQTT_DISCONNECTED` | `failed` | The broker was lost before the job was sent | `false` |
| `CONNECTION_LOST` | `failed` | The node or the broker was lost while it ran | `true` |
| `PUBLISH_FAILED` | `failed` | Sending the command failed | `true` |
| `NODE_BUSY` | `failed` | The node was busy with something else and did nothing | `false` |
| `COMMAND_FAILED` | `failed` | The node started but could not finish; earlier steps may have been emitted | `false` |
| `COMMAND_INVALID` | `failed` | The node rejected the command | `false` |
| `LEARN_TIMEOUT` | `failed` | No signal was captured in time | `false` |
| `DISPATCH_CHECK_FAILED` | `failed` | The final check before sending could not run | `false` |
| `SHUTDOWN` | `failed` | The backend shut down | `true` if it was running |
| `NO_REPLY` | `timed_out` | The node did not answer in time | `true` |
| `CANCELLED` | `cancelled` | `DELETE /jobs/:id` | `false` |
| `INVALIDATED` | `cancelled` | Before it was sent, what it was built from was deleted or its device changed node | `false` |

Requests that create a job can be refused, and then no job exists. These errors become reachable with the send and learn requests:

| Status | `code` | When |
|---|---|---|
| `400` | `INVALID_COMMAND` | Outside the node's limits (1–32 steps, delays up to 10 s, learning up to 30 s, 8160 bytes) |
| `409` | `MQTT_DISCONNECTED` | The broker is unreachable |
| `409` | `NODE_OFFLINE` | The node is offline or unknown |
| `429` | `QUEUE_FULL` | `JOB_QUEUE_CAPACITY` (20) jobs are already waiting for the node |

## Events (SSE)

`GET /events` is a [server-sent event](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events) stream of what happens from the moment it opens:

```
event: job
id: 1
data: {"id":"3f0e1c2a-…","nodeId":"esp-a1b2c3","type":"send","status":"queued",…}

event: node
id: 2
data: {"id":"esp-a1b2c3","online":false,"lastSeenAt":"2026-12-24T09:58:00.000Z"}

: keep-alive
```

- `job`: sent on every status change, with the same body as `GET /jobs/:id`.
- `node`: sent when a node goes online or offline.
- A `: keep-alive` comment arrives every 25 s. `EventSource` ignores it.
- Nothing is replayed, and `id` only counts the events of one connection. After reconnecting, read the current state again (`GET /nodes`, `GET /jobs/:id`).

## When dispatch resumes

A node gets its next job only when the previous command can no longer be running, or the node itself will refuse to overlap it:

- **After a reply** (`done`, a learned signal, or a failure): at once.
- **After no reply:** at the deadline, which is longer than the command can run (its delays, plus 1 s per code and 2 s per AC state signal or a raw signal's own length, or the learn timeout; plus 5 s). If the node is still busy after all, it answers `busy` and emits nothing. The same applies after `PUBLISH_FAILED`, where the next job is sent at once.
- **After a lost connection:** not before the old deadline, because the node keeps running its command while offline. A late reply to the lost job ends the wait early; the job stays failed.
- **After `busy`:** after a 2 s pause.

None of these can emit a command twice. The backend publishes each job at most once (MQTT QoS 0, never queued while offline, never retried), a restart begins with no jobs, and replies only end jobs or waits. IR is repeated only when a client submits it again.
