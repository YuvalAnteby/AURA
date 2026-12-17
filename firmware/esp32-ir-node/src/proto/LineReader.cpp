#include "proto/LineReader.h"

#include <utility>

namespace proto {

/** The buffer never grows past MAX_MESSAGE_BYTES (+1 for a trailing '\r'). */
LineReader::Event LineReader::feed(char c) {
    if (c != '\n') {
        if (overflowed_) return Event::None;
        // One extra byte so a full-length line can still end in "\r\n".
        if (buffer_.size() > MAX_MESSAGE_BYTES) {
            overflowed_ = true;
            buffer_.clear();
            buffer_.shrink_to_fit();
            return Event::None;
        }
        buffer_ += c;
        return Event::None;
    }

    if (!buffer_.empty() && buffer_.back() == '\r') buffer_.pop_back();
    if (overflowed_ || buffer_.size() > MAX_MESSAGE_BYTES) {
        overflowed_ = false;
        buffer_.clear();
        return Event::TooLong;
    }
    if (buffer_.empty()) return Event::None;
    line_ = std::move(buffer_);
    buffer_.clear();
    return Event::Line;
}

}  // namespace proto
