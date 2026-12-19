import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, HttpError, type HubNode, type Room } from './client';

/** Room and node snapshots. Presence is reliable only while the broker is connected. */
export interface Inventory {
  rooms: Room[];
  nodes: HubNode[];
  live: boolean;
}

/** Poll only visible tabs. @returns Hub queries and their combined connection state. */
export function useHub() {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 10000 });
  const rooms = useQuery({
    queryKey: ['inventory', 'rooms'],
    queryFn: api.rooms,
    refetchInterval: (query) => (query.state.status === 'error' ? 10000 : false),
  });
  const nodes = useQuery({
    queryKey: ['inventory', 'nodes'],
    queryFn: api.nodes,
    refetchInterval: 5000,
  });
  const status = health.isError
    ? 'unreachable'
    : !health.data
      ? 'checking'
      : health.data.mqtt === 'connected'
        ? 'healthy'
        : 'brokerDown';
  return { health, status, rooms, nodes };
}

/** Current hub snapshot, including partial loading and failure states. */
export type Hub = ReturnType<typeof useHub>;

/**
 * Update shared inventory once, refreshing embedded room data on both lists.
 * @param mutationFn Write operation. Never replay a failed mutation automatically.
 * @returns Mutation state including any server error for inline feedback.
 */
export function useInventoryMutation<T>(mutationFn: (value: T) => Promise<unknown>) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ['inventory'] });
  return useMutation({
    mutationFn,
    retry: false,
    onSuccess: refresh,
    onError: async (error) => {
      if (error instanceof HttpError && (error.status === 400 || error.status === 404)) {
        await refresh();
      }
    },
  });
}
