const STATUS_TOPIC = /^aura\/(esp-[0-9a-f]{6})\/status$/;

/** Parses aura/<node>/status (issue #3). Returns null for anything that isn't a valid status. */
export function parseStatus(
  topic: string,
  payload: string,
): { nodeId: string; online: boolean } | null {
  const nodeId = STATUS_TOPIC.exec(topic)?.[1];
  if (!nodeId || (payload !== 'online' && payload !== 'offline')) return null;
  return { nodeId, online: payload === 'online' };
}
