import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Node } from '../src/nodes/node.entity.js';
import {
  apiRequest,
  learnButton,
  listNodes,
  startApp,
  startBroker,
  startConnectedApp,
  startEsp,
  startRemote,
  testConfig,
  type SimulatedEsp,
} from './helpers.js';

interface Schema {
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
}
/** One documented method of a path. */
interface Operation {
  responses: Record<string, { content?: object }>;
  parameters?: { name: string; in: string; required?: boolean }[];
}
interface OpenApi {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

let app: INestApplication;
let spec: OpenApi;
let url: string;

beforeAll(async () => {
  app = await startApp();
  url = await app.getUrl();
  spec = JSON.parse(await (await fetch(`${url}/docs/openapi.json`)).text());
});
afterAll(() => app.close());

const schema = (name: string) => spec.components.schemas[name];
const keys = (o: object) => Object.keys(o).toSorted();
const json = async (res: Response): Promise<object> => JSON.parse(await res.text());

it('serves Swagger UI at /docs', async () => {
  const res = await fetch(`${url}/docs`);
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('swagger-ui');
});

it('documents every route with its status codes', () => {
  const documented = Object.fromEntries(
    Object.entries(spec.paths).map(([path, ops]) => [
      path,
      Object.fromEntries(Object.entries(ops).map(([method, op]) => [method, keys(op.responses)])),
    ]),
  );
  expect(documented).toEqual({
    '/health': { get: ['200'] },
    '/rooms': { get: ['200'], post: ['201', '400', '409'] },
    '/rooms/{id}': { patch: ['200', '400', '404', '409'], delete: ['204', '400', '404', '409'] },
    '/nodes': { get: ['200'] },
    '/nodes/{id}': { patch: ['200', '400', '404'] },
    '/events': { get: ['200'] },
    '/jobs/{id}': { get: ['200', '404'], delete: ['204', '404', '409'] },
    '/devices': { get: ['200', '400', '404'], post: ['201', '400', '404', '409'] },
    '/devices/{id}': {
      get: ['200', '400', '404'],
      patch: ['200', '400', '404', '409'],
      delete: ['204', '400', '404', '409'],
    },
    '/devices/{id}/buttons': { get: ['200', '400', '404'], post: ['201', '400', '404', '409'] },
    '/buttons/{id}': {
      get: ['200', '400', '404'],
      patch: ['200', '400', '404', '409'],
      delete: ['204', '400', '404', '409'],
    },
    '/buttons/{id}/learn': { post: ['202', '400', '404', '409', '429'] },
    '/learning-sessions/{id}': { get: ['200', '404'], delete: ['204', '404', '409'] },
    '/learning-sessions/{id}/test': { post: ['202', '404', '409', '429'] },
    '/learning-sessions/{id}/confirm': { post: ['200', '404', '409'] },
    '/buttons/{id}/send': { post: ['202', '400', '404', '409', '429'] },
    '/sequences/run': { post: ['202', '400', '404', '409', '429'] },
  });
});

it.each([
  ['/devices', 'get', 'roomId'],
  ['/rooms/{id}', 'delete', 'confirm'],
  ['/devices/{id}', 'delete', 'confirm'],
  ['/buttons/{id}', 'delete', 'confirm'],
])('documents on %s %s the optional query parameter %s', (path, method, name) => {
  expect(spec.paths[path]?.[method]?.parameters ?? []).toContainEqual(
    expect.objectContaining({ name, in: 'query', required: false }),
  );
});

it('has no schema with a signal property', () => {
  expect(schema('ButtonResponse')).toBeDefined();
  const leaking = Object.entries(spec.components.schemas)
    .filter(([, { properties }]) => properties && 'signal' in properties)
    .map(([name]) => name);
  expect(leaking).toEqual([]);
});

it('documents /events as a server-sent event stream', () => {
  const content = spec.paths['/events']?.get?.responses['200']?.content;
  expect(keys(content ?? {})).toContain('text/event-stream');
});

/**
 * Reads the schemas an event or response body may have.
 *
 * @param path Documented path.
 * @param type Content type of its 200 response.
 * @returns The `$ref`s of its `oneOf`, sorted.
 */
function alternatives(path: string, type: string): string[] {
  const content = Object(spec.paths[path]?.get?.responses['200']?.content);
  const oneOf: { $ref: string }[] = content[type]?.schema?.oneOf ?? [];
  return oneOf.map(({ $ref }) => $ref).toSorted();
}

it('documents GET /jobs/{id} as either a Job or a SequenceJob', () => {
  expect(alternatives('/jobs/{id}', 'application/json')).toEqual([
    '#/components/schemas/Job',
    '#/components/schemas/SequenceJob',
  ]);
});

it('documents a SequenceJob among the events', () => {
  expect(alternatives('/events', 'text/event-stream')).toContain(
    '#/components/schemas/SequenceJob',
  );
});

it.each(['400', '404', '409'])(
  'documents the %s of POST /sequences/run with the body that carries stepIndex',
  (status) => {
    const content = Object(spec.paths['/sequences/run']?.post?.responses[status]?.content);
    expect(content['application/json']?.schema).toEqual({
      $ref: '#/components/schemas/StepErrorResponse',
    });
  },
);

describe('request schemas', () => {
  it('RunSequenceDto requires 1-32 steps of two shapes', () => {
    expect(schema('RunSequenceDto')?.required).toEqual(['steps']);
    const steps = schema('RunSequenceDto')?.properties.steps;
    expect(steps).toMatchObject({ type: 'array', minItems: 1, maxItems: 32 });
    expect(Object(steps?.items).oneOf).toHaveLength(2);
  });

  it('CreateRoomDto requires a name', () => {
    expect(schema('CreateRoomDto')?.required).toEqual(['name']);
    expect(schema('CreateRoomDto')?.properties.description).toMatchObject({
      nullable: true,
      maxLength: 500,
    });
  });

  it('UpdateRoomDto requires nothing', () => {
    expect(schema('UpdateRoomDto')?.required ?? []).toEqual([]);
    expect(keys(schema('UpdateRoomDto')?.properties ?? {})).toEqual(['description', 'name']);
  });

  it('AssignRoomDto requires roomId, which may be null', () => {
    expect(schema('AssignRoomDto')?.required).toEqual(['roomId']);
    expect(schema('AssignRoomDto')?.properties.roomId).toMatchObject({
      type: 'integer',
      nullable: true,
    });
  });
});

/**
 * Sends one request to the shared app and checks its status.
 *
 * @param method HTTP method.
 * @param path Path, starting with a slash.
 * @param status Expected status.
 * @param body JSON body, if any.
 * @returns The parsed response body.
 * @throws If the status differs.
 */
async function call(method: string, path: string, status: number, body?: unknown) {
  const res = await apiRequest(app, method, path, body);
  expect(res.status, `${method} ${path}`).toBe(status);
  return Object(res.body);
}

describe('response schemas match what the API returns', () => {
  it('Room', async () => {
    const res = await fetch(`${url}/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Living room' }),
    });
    const room = await json(res);
    expect(keys(room)).toEqual(keys(schema('Room')?.properties ?? {}));
    expect(keys(room)).toEqual((schema('Room')?.required ?? []).toSorted());
  });

  it('Node', async () => {
    await app.get(DataSource).getRepository(Node).insert({ id: 'esp-a1b2c3' });
    const nodes: object[] = JSON.parse(await (await fetch(`${url}/nodes`)).text());
    expect(keys(nodes[0] ?? {})).toEqual(keys(schema('Node')?.properties ?? {}));
    expect(schema('Node')?.properties.room).toMatchObject({ nullable: true });
  });

  it('Job', async () => {
    expect(schema('Job')).toBeDefined();
    // Imported here so that the rest of this file does not depend on the jobs module.
    const { JobsService } = await import('../src/jobs/jobs.service.js');
    const broker = await startBroker();
    let live: INestApplication | undefined;
    let esp: SimulatedEsp | undefined;
    try {
      const connected = await startConnectedApp(broker.url);
      live = connected;
      esp = await startEsp(broker.url);
      await vi.waitFor(
        async () => expect(await listNodes(connected)).toMatchObject([{ online: true }]),
        { timeout: 5000 },
      );
      const { job } = connected.get(JobsService).submit({
        nodeId: 'esp-a1b2c3',
        command: { type: 'learn', timeout_ms: 1000 },
      });

      const res = await fetch(`${await connected.getUrl()}/jobs/${job.id}`);

      expect(res.status).toBe(200);
      const body = await json(res);
      expect(keys(body)).toEqual(keys(schema('Job')?.properties ?? {}));
      expect(keys(body)).toEqual((schema('Job')?.required ?? []).toSorted());
    } finally {
      await esp?.end();
      await live?.close();
      await broker.close();
    }
  });

  it('Device, DeviceDetails, ButtonResponse and ConfirmationRequiredResponse', async () => {
    const documented = (name: string) => keys(schema(name)?.properties ?? {});

    const room = await call('POST', '/rooms', 201, { name: 'Remotes' });
    const details = await call('POST', '/devices', 201, {
      roomId: room.id,
      name: 'TV',
      type: 'TV',
      useTemplate: true,
    });
    const [listed] = await call('GET', `/devices?roomId=${room.id}`, 200);
    const button = await call('GET', `/buttons/${details.buttons[0].id}`, 200);
    const refusal = await call('DELETE', `/devices/${details.id}`, 409);

    expect(keys(listed)).toEqual(documented('Device'));
    expect(keys(details)).toEqual(documented('DeviceDetails'));
    expect(keys(button)).toEqual(documented('ButtonResponse'));
    expect(keys(details.buttons[0])).toEqual(documented('ButtonResponse'));
    expect(keys(refusal)).toEqual(documented('ConfirmationRequiredResponse'));
  });

  it('ConfirmationRequiredResponse has four required integer counts', () => {
    // Inline, or a reference to a named schema, possibly wrapped in allOf.
    const counts = Object(schema('ConfirmationRequiredResponse')?.properties.counts);
    const ref: string | undefined = counts.$ref ?? counts.allOf?.[0]?.$ref;
    const resolved: Schema | undefined = ref ? schema(ref.split('/').at(-1) ?? '') : counts;
    const names = ['buttons', 'devices', 'learnedSignals', 'nodesToUnassign'];

    expect(keys(resolved?.properties ?? {})).toEqual(names);
    expect((resolved?.required ?? []).toSorted()).toEqual(names);
    for (const name of names) expect(resolved?.properties[name]).toMatchObject({ type: 'integer' });
  });

  it('LearningSession has exactly the keys of a real response, all required', async () => {
    expect(schema('LearningSession')).toBeDefined();
    const cleanups: (() => unknown)[] = [];
    try {
      const remote = await startRemote(cleanups);
      const accepted = await apiRequest(remote.app, 'POST', '/buttons/1/learn');
      expect(accepted.status).toBe(202);
      const { sessionId } = Object(accepted.body);

      const res = await apiRequest(remote.app, 'GET', `/learning-sessions/${sessionId}`);

      expect(res.status).toBe(200);
      const body = Object(res.body);
      expect(keys(body)).toEqual(keys(schema('LearningSession')?.properties ?? {}));
      expect(keys(body)).toEqual((schema('LearningSession')?.required ?? []).toSorted());
    } finally {
      for (const cleanup of cleanups.toReversed()) await cleanup();
    }
  });

  it('SequenceJob and the Job of a group have exactly the keys of real responses, all required', async () => {
    expect(schema('SequenceJob')).toBeDefined();
    const cleanups: (() => unknown)[] = [];
    try {
      const remote = await startRemote(cleanups);
      await learnButton(remote.app, 1);
      const accepted = await apiRequest(remote.app, 'POST', '/sequences/run', {
        steps: [{ buttonId: 1 }],
      });
      expect(accepted.status).toBe(202);
      const { jobId } = Object(accepted.body);

      const sequence = Object((await apiRequest(remote.app, 'GET', `/jobs/${jobId}`)).body);
      const [group] = sequence.groups;
      const child = Object((await apiRequest(remote.app, 'GET', `/jobs/${group.jobId}`)).body);

      const item = Object(schema('SequenceJob')?.properties.groups).items;
      const groupSchema = schema(String(item?.$ref).split('/').at(-1) ?? '');
      for (const [body, documented] of [
        [sequence, schema('SequenceJob')],
        [group, groupSchema],
        [child, schema('Job')],
      ] as const) {
        expect(keys(body)).toEqual(keys(documented?.properties ?? {}));
        expect(keys(body)).toEqual((documented?.required ?? []).toSorted());
      }
      expect(keys(child)).toContain('parentId');
    } finally {
      for (const cleanup of cleanups.toReversed()) await cleanup();
    }
  });

  it('NodeStatus', () => {
    expect(keys(schema('NodeStatus')?.properties ?? {})).toEqual(['id', 'lastSeenAt', 'online']);
  });
});

it('serves no docs in production', async () => {
  const prod = await startApp(testConfig({ swagger: false }));
  const prodUrl = await prod.getUrl();
  expect((await fetch(`${prodUrl}/docs`)).status).toBe(404);
  expect((await fetch(`${prodUrl}/docs/openapi.json`)).status).toBe(404);
  await prod.close();
});
