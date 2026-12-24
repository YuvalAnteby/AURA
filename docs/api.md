# Backend REST API

**Approved by the frontend (2026-12-06).** New endpoints may be added later; changes to these need the frontend's OK.

**Interactive docs:** run the backend locally (`npm run dev` in `backend/`) and open [localhost:3000/docs](http://localhost:3000/docs) for Swagger UI, or [localhost:3000/docs/openapi.json](http://localhost:3000/docs/openapi.json) for the OpenAPI document (e.g. to generate a typed client). Both are generated from the code, so they're always current; they're off in production (`NODE_ENV=production`, as in the Docker image).

JSON in and out, camelCase fields, dates as ISO 8601 strings. No auth in the app: the Pi is only reachable through Tailscale (issue #3).

Errors use Nest's shape: `{ "statusCode": 404, "message": "Room 7 not found", "error": "Not Found" }`. For a 400 without a `code` from an invalid request body, `message` is a list of the failed validations; in every other error it is one string. Some errors also carry a machine-readable `code`, listed with the requests that return them: `{ "statusCode": 409, "message": "Node esp-a1b2c3 is offline", "error": "Conflict", "code": "NODE_OFFLINE" }`.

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

Moving a node to another room, or unassigning it, leaves the devices it served without a node (`nodeId: null`), ends their waiting jobs as `INVALIDATED` and ends the open [learning sessions](#learning-a-button) of their buttons as `invalidated`. Naming the room it is already in changes nothing.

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
- A change of `nodeId` ends the device's waiting jobs as `INVALIDATED` and the open learning sessions of its buttons as `invalidated`.

| `type` | Template buttons, in order |
|---|---|
| `SPEAKER` | Power, Volume up, Volume down, Mute |
| `TV` | Power, Volume up, Volume down, Mute, Channel up, Channel down, Input |
| `FAN` | Power, Speed, Oscillation |
| `AC`, `OTHER` | none |

Each comes with a short `description`, such as "Turns the TV on or off".

## Buttons

A button is one action of a device's remote, shaped as in the example above. It is created unlearned; [learning](#learning-a-button) stores its IR signal and sets `isLearned` and `learnedAt`. A learned button can be [sent](#sending). The signal itself is never returned.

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

Deletions can't be undone. Each one, confirmed or not needing it, ends the waiting jobs that use what was deleted as `INVALIDATED` and the open learning sessions of deleted buttons as `invalidated`; a job that is already running finishes.

## Learning a button

Learning captures a signal from the appliance's physical remote. The node listens, the backend holds what it captured in memory, the user can test it on the appliance, and only a confirmation stores it on the button. The signal itself is never returned, over REST or SSE.

| Request | Body | Success | Errors |
|---|---|---|---|
| `POST /buttons/:id/learn` | | `202` `{ "sessionId", "jobId" }` | `400`, `404`, `409`, `429` |
| `GET /learning-sessions/:id` | | `200` the session | `404` |
| `POST /learning-sessions/:id/test` | | `202` `{ "jobId" }`; the node sends the captured signal once | `404`, `409`, `429` |
| `POST /learning-sessions/:id/confirm` | | `200` the button, now learned | `404`, `409` |
| `DELETE /learning-sessions/:id` | | `204`; the session is `discarded` | `404`, `409` |

```json
{
  "id": "0b6c1f0e-9b7d-4e55-8a11-0c6f2d9e4b10",
  "buttonId": 12,
  "nodeId": "esp-a1b2c3",
  "status": "ready",
  "errorCode": null,
  "jobId": "3f0e1c2a-9b7d-4e55-8a11-0c6f2d9e4b10",
  "dispatchedAt": "2026-12-24T10:00:00.100Z",
  "expiresAt": "2026-12-24T10:05:04.000Z",
  "lastTest": null,
  "createdAt": "2026-12-24T10:00:00.000Z",
  "finishedAt": null
}
```

- `jobId`: the session's newest [job](#jobs), first the capture, then each test.
- `dispatchedAt`: when the learn command was sent. It means "press the button now"; the node does not acknowledge that it is listening. It listens for 15 s.
- `expiresAt`: set only while `ready`.
- `lastTest`: the job of the last finished test, or `null`.
- `errorCode`: set only when `failed`. `finishedAt`: set in every final state.

### States

`queued`, `dispatched`, `ready` and `testing` are open. The others are final: the captured signal is dropped, and the session stays readable for `JOB_RETENTION_MS` (10 minutes), then it is a `404`.

| From | To | When | `errorCode` |
|---|---|---|---|
| | `queued` | A learn was accepted while the node is busy | |
| | `dispatched` | A learn was accepted while the node is free | |
| `queued` | `dispatched` | The learn command is sent | |
| `queued` | `failed` | The capture job ended without being sent | `EXPIRED`, `NODE_OFFLINE`, `MQTT_DISCONNECTED`, or `CANCELLED` by `DELETE /jobs/:id` |
| `dispatched` | `ready` | The node captured a signal | |
| `dispatched` | `failed` | The node captured something that is no valid signal, or one too large to send back | `INVALID_SIGNAL` |
| `dispatched` | `failed` | The capture job failed | that of the [job](#jobs), such as `LEARN_TIMEOUT` or `NODE_BUSY` |
| `ready` | `testing` | A test was accepted | |
| `testing` | `ready` | The test job ended, in any way; `lastTest` tells how | |
| `ready` | `confirmed` | The signal was stored | |
| `ready` | `expired` | Not confirmed in time | |
| any open | `discarded` | `DELETE /learning-sessions/:id` | |
| any open | `superseded` | A newer learn of the same button was accepted | |
| any open | `invalidated` | The button was deleted, or its device's node changed | |
| `ready` | `invalidated` | A confirmation found the button gone or rerouted | |

- **Expiry:** a `ready` session expires after `LEARNING_EXPIRY_MS` (5 minutes). A test suspends this, and the full time starts again when it ends. Reading the session does not extend it.
- **One per button:** a button has at most one open session. A refused learn changes nothing.
- **Waiting for the node:** a capture that was discarded or superseded after it was sent cannot be aborted. The node keeps listening, gets no other job until it answers (at most 20 s), and what it captures is dropped. A new session stays `queued` meanwhile, so ask the user to press the button only once it is `dispatched`. With more jobs ahead of it, it can fail as `EXPIRED`.
- A `ready` session does not occupy its node: other jobs run.
- Sessions are lost when the backend restarts. Stored signals are kept.

### Testing and confirming

The backend checks only the form of a captured signal and that it fits in a command (8160 bytes); otherwise the session fails as `INVALID_SIGNAL`. The node may still reject its protocol (`lastTest.errorCode` is `COMMAND_INVALID`), and a `completed` test means that the node sent the signal, not that the appliance reacted. Test before confirming, and ask the user what happened.

Confirming replaces the button's earlier signal for good. It works while the node is offline. If storing fails (`500`), the session stays `ready` and can be confirmed again.

### Errors

| Status | `code` | When | Request |
|---|---|---|---|
| `400` | | Non-numeric button id | learn |
| `404` | `BUTTON_NOT_FOUND` | Unknown button | learn, confirm |
| `404` | `LEARNING_SESSION_NOT_FOUND` | Unknown session, past its retention, or from before a restart | session requests |
| `409` | `NODE_UNASSIGNED` | The button's device has no node | learn |
| `409` | `MQTT_DISCONNECTED`, `NODE_OFFLINE` | As for [jobs](#jobs) | learn, test |
| `429` | `QUEUE_FULL` | As for jobs. The button's own waiting capture counts too: discard that session first | learn, test |
| `409` | `TEST_IN_PROGRESS` | The session is being tested | test, confirm |
| `409` | `SESSION_NOT_READY` | The session has no signal to use: it is `queued`, `dispatched` or final | test, confirm |
| `409` | `SESSION_FINISHED` | The session is already final | discard |
| `409` | `ROUTE_CHANGED` | The button no longer uses the node that captured: learn it again | confirm |

### Walk-through

```
POST /buttons/12/learn                      202 {"sessionId":"0b6c1f0e-…","jobId":"3f0e1c2a-…"}
GET  /learning-sessions/0b6c1f0e-…          "dispatched": ask the user to press the button now
GET  /learning-sessions/0b6c1f0e-…          "ready": the node has captured it
POST /learning-sessions/0b6c1f0e-…/test     202 {"jobId":"7a1d5b90-…"}
GET  /learning-sessions/0b6c1f0e-…          "ready" again, with lastTest: ask whether it worked
POST /learning-sessions/0b6c1f0e-…/confirm  200 the button, with "isLearned": true
```

Instead of polling, follow the `learning-session` [events](#events-sse).

## Sending

Sends what buttons have [learned](#learning-a-button): one button, or a sequence of buttons and pauses across any nodes.

| Request | Body | Success | Errors |
|---|---|---|---|
| `POST /buttons/:id/send` | none | `202` `{ "jobId" }`: a `send` [job](#jobs) | `400`, `404`, `409`, `429` |
| `POST /sequences/run` | `{ "steps": [...] }` | `202` `{ "jobId" }`: a [sequence](#sequences) | `400`, `404`, `409`, `429` |

```json
{ "steps": [ { "buttonId": 12 }, { "delayMs": 3000 }, { "buttonId": 13 }, { "buttonId": 17 }, { "buttonId": 12 } ] }
```

A `202` means accepted, not sent: follow the `jobId` with `GET /jobs/:id` or the [events](#events-sse).

- A `completed` send means that the node emitted the IR, not that the appliance reacted.
- **Never repeat a send automatically.** A lost reply does not mean a lost command, and many IR codes toggle: a second "power" undoes the first. The backend never retries, and two identical requests send twice.
- The stored signal is sent. An open learning session does not change it until it is confirmed.

### Sequences

A step is exactly `{ "buttonId": <positive integer> }` or `{ "delayMs": <integer 0-10000> }`, and at least one step is a button. A sequence may start or end with delays: "in 10 seconds, mute" is one delay and one button. To wait longer, use several delays.

Consecutive buttons of one node, also of different devices, make one **group**, which is sent as one job. The groups run one after another, each once the one before it `completed`, and the first that does not ends the sequence. In the request above, with buttons 12 and 13 on node a and button 17 on node b, the groups are steps 0-2 (a), 3 (b) and 4 (a).

| Delay | Who waits | Counted from |
|---|---|---|
| Between two buttons of one group | The node | The end of the previous IR |
| Before the first button | The backend; the sequence is still `queued` | The request |
| Between two groups | The backend | The previous group's success reaching the backend, so the gap is a little longer than asked |
| After the last button | The backend; the node is already free | The last group's success. It only delays `completed` |

A node is busy for as long as its group takes, delays included, so jobs waiting behind a long one can end as `EXPIRED`. While the backend waits, the node takes other jobs, and a job already waiting for it goes before the next group.

| Limit | Value |
|---|---|
| Steps per request, delays included | 1-32 |
| One `delayMs` | 0-10000 |
| One group's command | 8160 bytes. A larger one refuses the whole request; it is never split |

A sequence is read with `GET /jobs/:id`, like a job:

```json
{
  "id": "7c1d2e3f-9b7d-4e55-8a11-0c6f2d9e4b10",
  "nodeId": null,
  "type": "sequence",
  "parentId": null,
  "status": "failed",
  "errorCode": "NODE_OFFLINE",
  "reason": null,
  "outcomeUnknown": false,
  "createdAt": "2026-12-24T10:00:00.000Z",
  "startedAt": "2026-12-24T10:00:00.010Z",
  "finishedAt": "2026-12-24T10:00:04.200Z",
  "groups": [
    { "index": 0, "nodeId": "esp-a1b2c3", "jobId": "3f0e1c2a-9b7d-4e55-8a11-0c6f2d9e4b10", "status": "completed", "errorCode": null, "firstStep": 0, "lastStep": 2 },
    { "index": 1, "nodeId": "esp-000001", "jobId": null, "status": "failed", "errorCode": "NODE_OFFLINE", "firstStep": 3, "lastStep": 3 },
    { "index": 2, "nodeId": "esp-a1b2c3", "jobId": null, "status": "skipped", "errorCode": null, "firstStep": 4, "lastStep": 4 }
  ]
}
```

This is the request above, when node b went offline after it was accepted: node a emitted steps 0-2, the group for node b failed when it was due, and the last group was never sent. Nothing resumes when node b returns.

- `nodeId` and `parentId` are always `null`. The other fields mean what they do on a [job](#jobs).
- `startedAt`: when the first group was sent.
- `groups[].jobId`: the group's job, `null` until it is submitted. The job's `parentId` is the sequence.
- `groups[].status`: `pending` (not submitted yet), then a job status, or `skipped` (nothing of it was sent).
- `firstStep`, `lastStep`: positions in the request. The delays outside every range are the backend's.
- A finished sequence stays readable for `JOB_RETENTION_MS`, as do its jobs, each from its own end. So a job can be a `404` while its sequence still lists its outcome.
- Sequences are kept in memory only: a restart forgets them, and nothing more of them is sent.

| Sequence | When | Groups |
|---|---|---|
| `queued` | Until the first group is sent | `pending`, or `queued` while the first waits for its node |
| `running` | From then on, delays included | `completed` when done, the current one `queued` or `running`, later ones `pending` |
| `completed` | The last group completed and any delay after it is over | all `completed` |
| `failed`, `timed_out`, `cancelled` | A group's job ended that way; `errorCode`, `reason` and `outcomeUnknown` are that job's | that one the same, the later ones `skipped` |
| `failed` | A group was refused when it was due (`NODE_OFFLINE`, `MQTT_DISCONNECTED`, `QUEUE_FULL`) | that one `failed` with no job, the later ones `skipped` |
| `cancelled` (`CANCELLED`) | `DELETE /jobs/:id` while `queued` | all `skipped` |

- **A failed sequence has partly run.** Its `completed` groups were emitted and are not undone, and a `COMMAND_FAILED` group may have emitted its first steps. `outcomeUnknown` speaks about the group that ended the sequence only.
- **Changes while it runs:** signals are read when the request is accepted, so a button learned again is still sent with its earlier one. A button that is deleted, or whose device's node changes, stops the sequence before its group: a waiting job turns `INVALIDATED`, and a group not yet submitted fails as `BUTTON_NOT_FOUND` or `ROUTE_CHANGED`. Groups before it still run.

### Cancelling

`DELETE /jobs/:id` of a sequence works only while it is `queued`: during its leading delay, or while its first group waits for the node. After that the sequence can't be stopped. A job of a sequence can't be cancelled on its own.

```
POST   /sequences/run {"steps":[{"delayMs":10000},{"buttonId":12}]}   202 {"jobId":"7c1d2e3f-…"}
DELETE /jobs/7c1d2e3f-…                                               204
GET    /jobs/7c1d2e3f-…                                               "cancelled", its group "skipped"
```

### Errors

Nothing is queued when a request is refused. The checks run in this order: the shape of all steps, then each button in turn (it exists, its device has a node, it is learned), then the size of every group, then whether every group's node is available, and last, without a leading delay, whether the first group's node has room in its queue. A sequence's errors name in `stepIndex` the first step that cannot be run, where one step is to blame; for size and node errors that is the group's first button.

```json
{ "statusCode": 409, "message": "Button 12 has no learned signal", "error": "Conflict", "code": "BUTTON_NOT_LEARNED", "stepIndex": 2 }
```

| Status | `code` | When | `stepIndex` |
|---|---|---|---|
| `400` | | Non-numeric button id, or an invalid body (`steps` missing or not a list, unknown fields) | no |
| `400` | `INVALID_SEQUENCE` | Not 1-32 steps, or no button | no |
| `400` | `INVALID_SEQUENCE` | A step of neither shape | yes |
| `400` | `INVALID_COMMAND` | A group's command is over 8160 bytes | yes |
| `404` | `BUTTON_NOT_FOUND` | Unknown button | yes |
| `409` | `NODE_UNASSIGNED` | The button's device has no node | yes |
| `409` | `BUTTON_NOT_LEARNED` | The button has no learned signal | yes |
| `409` | `MQTT_DISCONNECTED`, `NODE_OFFLINE` | As for [jobs](#jobs) | yes |
| `429` | `QUEUE_FULL` | As for jobs. For a sequence: only the first group's node, and only without a leading delay | no |

A single send returns the same codes, without `stepIndex`. A queue that is full only when a later or delayed group is due fails the sequence instead.

## Jobs

A job is one command for one node: `send` IR, or `learn` a signal. Each node runs one job at a time and the others wait in order; different nodes work in parallel. Jobs are kept in memory only. [Learning](#learning-a-button) creates them (`learn` for a capture, `send` for a test), and so does [sending](#sending). A [sequence](#sequences) shares their IDs and requests, with `type: "sequence"`.

```json
{
  "id": "3f0e1c2a-9b7d-4e55-8a11-0c6f2d9e4b10",
  "nodeId": "esp-a1b2c3",
  "type": "send",
  "parentId": null,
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
| `GET /jobs/:id` | `200` the job or sequence | `404` unknown job |
| `DELETE /jobs/:id` | `204`; the job or sequence turns `cancelled` and is never sent | `404`, `409` `JOB_NOT_CANCELLABLE` (running, finished, or a job of a sequence) |

- `id`: a UUID v4, never reused.
- `parentId`: the [sequence](#sequences) the job belongs to, otherwise `null`.
- `status`: `queued` → `running` → `completed`, `failed` or `timed_out`. A `queued` job can also become `cancelled` or `failed`.
- `completed` means the node emitted the IR (or captured a signal), not that the appliance reacted.
- `outcomeUnknown: true` means the node may have run the command all the same. Don't repeat such a command automatically: many IR codes toggle.
- Don't repeat a `COMMAND_FAILED` command automatically either: earlier steps of the command may have been emitted.
- `reason`: the node's explanation for `COMMAND_FAILED` and `COMMAND_INVALID`, otherwise `null`.
- `startedAt` is when the command was sent (`null` if it never was), `finishedAt` when the job ended.
- A finished job stays readable for `JOB_RETENTION_MS` (10 minutes), then it is a `404`. So is every job from before a backend restart. The same retention applies to finished learning sessions.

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
| `CANCELLED` | `cancelled` | `DELETE /jobs/:id`, of the job or of its sequence | `false` |
| `INVALIDATED` | `cancelled` | Before it was sent, what it was built from was deleted or its device changed node, or its learning session was discarded or superseded | `false` |
| `BUTTON_NOT_FOUND` | `failed` | Its button was gone when it was about to be sent | `false` |
| `ROUTE_CHANGED` | `failed` | Its button's device no longer used that node when it was about to be sent | `false` |
| `QUEUE_FULL` | `failed` | Sequences only: the node's queue was full when a group was due | `false` |

Requests that create a job can be refused, and then no job exists:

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

event: job
id: 2
data: {"id":"7c1d2e3f-…","nodeId":null,"type":"sequence","parentId":null,"status":"running",…,"groups":[{"index":0,"nodeId":"esp-a1b2c3","jobId":"3f0e1c2a-…","status":"running","errorCode":null,"firstStep":0,"lastStep":0}]}

event: node
id: 3
data: {"id":"esp-a1b2c3","online":false,"lastSeenAt":"2026-12-24T09:58:00.000Z"}

event: learning-session
id: 4
data: {"id":"0b6c1f0e-…","buttonId":12,"nodeId":"esp-a1b2c3","status":"ready","errorCode":null,"jobId":"3f0e1c2a-…","dispatchedAt":"2026-12-24T10:00:00.100Z","expiresAt":"2026-12-24T10:05:04.000Z","lastTest":null,"createdAt":"2026-12-24T10:00:00.000Z","finishedAt":null}

: keep-alive
```

- `job`: sent on every status change of a job, with the same body as `GET /jobs/:id`. A [sequence](#sequences) is also sent on every change of its groups, as a whole; `type` tells the two apart. It is first announced in the state it has already reached, often `running`, and events of its first job can precede that.
- `node`: sent when a node goes online or offline.
- `learning-session`: sent once per transition of a [learning session](#states), with the same body as `GET /learning-sessions/:id`.
- A `: keep-alive` comment arrives every 25 s. `EventSource` ignores it.
- Nothing is replayed, and `id` only counts the events of one connection. After reconnecting, read the current state again (`GET /nodes`, `GET /jobs/:id`, `GET /learning-sessions/:id`).

## When dispatch resumes

A node gets its next job only when the previous command can no longer be running, or the node itself will refuse to overlap it:

- **After a reply** (`done`, a learned signal, or a failure): at once.
- **After no reply:** at the deadline, which is longer than the command can run (its delays, plus 1 s per code and 2 s per AC state signal or a raw signal's own length, or the learn timeout; plus 5 s). If the node is still busy after all, it answers `busy` and emits nothing. The same applies after `PUBLISH_FAILED`, where the next job is sent at once.
- **After a lost connection:** not before the old deadline, because the node keeps running its command while offline. A late reply to the lost job ends the wait early; the job stays failed.
- **After `busy`:** after a 2 s pause.

None of these can emit a command twice. The backend publishes each job at most once (MQTT QoS 0, never queued while offline, never retried), a restart begins with no jobs, and replies only end jobs or waits. IR is repeated only when a client submits it again.
