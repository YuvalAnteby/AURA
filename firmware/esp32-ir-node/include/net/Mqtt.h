#pragma once

/**
 * Wi-Fi and MQTT for this node: presence on `aura/<node>/status`, commands from
 * `aura/<node>/cmd` and results on `aura/<node>/evt`.
 *
 * The connection runs in its own task. Commands are validated there, answered with
 * `invalid` or `busy` at once, and otherwise handed to the IR loop through takeJob().
 * Only one job is reserved at a time, across every source of commands.
 */

#include <string>

#include "proto/Messages.h"

namespace net {

/**
 * Derives the node ID from the factory MAC, prints it, and starts the network task.
 * Side effects: starts Wi-Fi and the connection task. Logs and returns without
 * starting anything if the MAC cannot be read or the task cannot be created.
 */
void start();

/**
 * Validates a command and reserves the job slot for it: the one accept path shared by
 * MQTT and the serial console. Side effect: on success the slot stays reserved until
 * finishJob().
 *
 * @param json   the payload; it does not need to be NUL-terminated.
 * @param length payload size in bytes.
 * @param out    the parsed command, when accepted.
 * @param reply  when rejected, the `invalid` (with reason) or `busy` reply to send back.
 * @return true if accepted, false if rejected.
 */
bool acceptCommand(const char* json, size_t length, proto::Command& out, std::string& reply);

/**
 * Takes the command accepted from MQTT, if any. Called from the IR loop.
 *
 * @param out the command; untouched when there is none.
 * @return whether a command was waiting. Its job stays reserved until finishJob().
 */
bool takeJob(proto::Command& out);

/**
 * Reserves the single job slot; acceptCommand() calls it for every command. While it
 * is held, other commands are answered with `busy`.
 *
 * @return false if a job is already running or waiting.
 */
bool reserveJob();

/**
 * Releases the job slot. Side effect: queues `reply` for `aura/<node>/evt`. It is
 * published only if the MQTT session that is live now is still live when the network
 * task gets to it; otherwise it is dropped, never sent late on a new session, because
 * the backend has already given up on the command (no reply = failed).
 *
 * @param reply the result reply; "" publishes nothing.
 */
void finishJob(const std::string& reply);

}  // namespace net
