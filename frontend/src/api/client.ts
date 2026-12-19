import createClient from 'openapi-fetch';
import type { components, paths } from './schema';

/** A persisted room, including its optional description. */
export type Room = components['schemas']['Room'];
/** An automatically discovered IR node, not an appliance. */
export type HubNode = components['schemas']['Node'];
/** HTTP failure whose status can be mapped to a localized user message. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

const client = createClient<paths>({
  baseUrl: `${window.location.origin}/api`,
  async fetch(request) {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
    const response = await fetch(request, { signal });
    if (!response.ok) throw new HttpError(response.status);
    return response;
  },
});

/**
 * Extract a required JSON body, rejecting an unexpected empty success.
 * @param result Typed OpenAPI result.
 * @returns The response data.
 */
function body<T>({ data }: { data?: T }): T {
  if (data === undefined) throw new Error('Missing API response body');
  return data;
}

export const api = {
  health: async () => body(await client.GET('/health')),
  rooms: async () => body(await client.GET('/rooms')),
  nodes: async () => body(await client.GET('/nodes')),
  createRoom: async (room: components['schemas']['CreateRoomDto']) =>
    body(await client.POST('/rooms', { body: room })),
  updateRoom: async (id: number, room: components['schemas']['UpdateRoomDto']) =>
    body(await client.PATCH('/rooms/{id}', { params: { path: { id } }, body: room })),
  deleteRoom: async (id: number) => {
    await client.DELETE('/rooms/{id}', { params: { path: { id } } });
  },
  assignRoom: async (id: string, roomId: number | null) =>
    body(await client.PATCH('/nodes/{id}', { params: { path: { id } }, body: { roomId } })),
};
