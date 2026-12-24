const NODE_ID = 'esp-[0-9a-f]{6}';
const STATUS_TOPIC = new RegExp(`^aura/(${NODE_ID})/status$`);
const REPLY_TOPIC = new RegExp(`^aura/(${NODE_ID})/evt$`);
const MAX_ID_LENGTH = 64;

/** The `result` values a node can answer a command with. */
export const REPLY_RESULTS = ['done', 'learned', 'timeout', 'busy', 'invalid', 'failed'] as const;

/** One of {@link REPLY_RESULTS}. */
export type ReplyResult = (typeof REPLY_RESULTS)[number];

/** A node's answer to a command, from `aura/<node>/evt`. */
export interface NodeReply {
  /** The node that answered, taken from the topic. */
  nodeId: string;
  /** ID of the command it answers. */
  id: string;
  result: ReplyResult;
  /** The firmware's explanation, if it sent one. */
  reason: string | null;
  /** The captured signal; always set for `learned`. */
  signal: Record<string, unknown> | null;
}

/**
 * Builds the topic a node takes its commands from.
 *
 * @param nodeId Node ID.
 * @returns `aura/<node>/cmd`.
 */
export function commandTopic(nodeId: string): string {
  return `aura/${nodeId}/cmd`;
}

/** Parses aura/<node>/status (issue #3). Returns null for anything that isn't a valid status. */
export function parseStatus(
  topic: string,
  payload: string,
): { nodeId: string; online: boolean } | null {
  const nodeId = STATUS_TOPIC.exec(topic)?.[1];
  if (!nodeId || (payload !== 'online' && payload !== 'offline')) return null;
  return { nodeId, online: payload === 'online' };
}

/**
 * Parses a reply on `aura/<node>/evt`.
 *
 * @param topic Topic the message arrived on.
 * @param payload Message body.
 * @returns The reply, or null for another topic or a malformed body.
 */
export function parseReply(topic: string, payload: string): NodeReply | null {
  const nodeId = REPLY_TOPIC.exec(topic)?.[1];
  if (!nodeId) return null;
  let body: unknown;
  try {
    body = JSON.parse(payload);
  } catch {
    return null; // not JSON, so not a reply
  }
  if (!isObject(body)) return null;
  const { id } = body;
  const result = REPLY_RESULTS.find((known) => known === body.result);
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LENGTH || !result)
    return null;
  const reason = typeof body.reason === 'string' ? body.reason : null;
  const signal = isObject(body.signal) ? body.signal : null;
  if (result === 'learned' && !signal) return null;
  return { nodeId, id, result, reason, signal };
}

/**
 * Tells a JSON object apart from the other JSON values.
 *
 * @param value A parsed JSON value.
 * @returns True for an object that is neither null nor an array.
 */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
