#pragma once

/**
 * Splits a byte stream (USB serial) into newline-terminated command lines with bounded
 * memory. No Arduino dependency, so it runs in `pio test -e native`.
 */

#include <cstddef>
#include <string>

#include "proto/Messages.h"

namespace proto {

/** Collects one line at a time, at most MAX_MESSAGE_BYTES long. */
class LineReader {
public:
    /** What a byte completed. */
    enum class Event {
        None,     // the line is not complete yet, or it was blank
        Line,     // a complete line is ready in line()
        TooLong,  // a line longer than MAX_MESSAGE_BYTES ended; it was discarded
    };

    /**
     * Adds one byte. A line ends at '\n'; a '\r' right before it is dropped, so both LF
     * and CRLF work. Bytes of a line past MAX_MESSAGE_BYTES are dropped without being
     * stored, and reading recovers at the next '\n'.
     *
     * @param c the byte.
     * @return Event::Line when `c` completed a non-blank line (read it with line()
     *         before the next feed), Event::TooLong once when an overlong line ended,
     *         otherwise Event::None.
     */
    Event feed(char c);

    /** @return the line completed by the last feed() that returned Event::Line. */
    const std::string& line() const { return line_; }

private:
    std::string buffer_;      // the line being collected, at most MAX_MESSAGE_BYTES
    std::string line_;        // the last complete line
    bool overflowed_ = false; // the current line went past the limit
};

}  // namespace proto
