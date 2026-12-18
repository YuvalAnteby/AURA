/**
 * Host tests for proto::LineReader, which frames serial JSON commands (#20).
 * Run with `pio test -e native`.
 */

#include <unity.h>

#include <string>
#include <vector>

#include "proto/LineReader.h"

using proto::LineReader;
using proto::MAX_MESSAGE_BYTES;

namespace {

/** What one chunk of input produced, in order. */
struct Output {
    std::vector<std::string> lines;
    int tooLong = 0;
};

/**
 * Feeds a chunk byte by byte.
 *
 * @param reader the reader, which keeps its state between chunks.
 * @param chunk  the bytes.
 * @return the lines and overlong-line reports the chunk completed.
 */
Output feed(LineReader& reader, const std::string& chunk) {
    Output out;
    for (char c : chunk) {
        switch (reader.feed(c)) {
            case LineReader::Event::Line: out.lines.push_back(reader.line()); break;
            case LineReader::Event::TooLong: ++out.tooLong; break;
            case LineReader::Event::None: break;
        }
    }
    return out;
}

}  // namespace

/** Unity hooks; each test makes its own reader. */
void setUp() {}
void tearDown() {}

/** LF and CRLF both end a line, and the '\r' is not part of it. */
void test_lf_and_crlf() {
    LineReader reader;
    Output out = feed(reader, "{\"a\":1}\n{\"b\":2}\r\n");
    TEST_ASSERT_EQUAL(2, out.lines.size());
    TEST_ASSERT_EQUAL_STRING("{\"a\":1}", out.lines[0].c_str());
    TEST_ASSERT_EQUAL_STRING("{\"b\":2}", out.lines[1].c_str());
}

/** A line split across reads is reassembled. */
void test_fragmented_input() {
    LineReader reader;
    TEST_ASSERT_EQUAL(0, feed(reader, "{\"id\":").lines.size());
    TEST_ASSERT_EQUAL(0, feed(reader, "\"a1\"}\r").lines.size());
    Output out = feed(reader, "\n");
    TEST_ASSERT_EQUAL(1, out.lines.size());
    TEST_ASSERT_EQUAL_STRING("{\"id\":\"a1\"}", out.lines[0].c_str());
}

/** Blank lines, LF or CRLF, are ignored rather than treated as commands. */
void test_blank_lines_ignored() {
    LineReader reader;
    Output out = feed(reader, "\n\r\n\n");
    TEST_ASSERT_EQUAL(0, out.lines.size());
    TEST_ASSERT_EQUAL(0, out.tooLong);
}

/** A line of exactly MAX_MESSAGE_BYTES is accepted, also with CRLF. */
void test_line_at_the_limit() {
    LineReader reader;
    std::string max(MAX_MESSAGE_BYTES, 'x');
    TEST_ASSERT_EQUAL(1, feed(reader, max + "\n").lines.size());
    Output out = feed(reader, max + "\r\n");
    TEST_ASSERT_EQUAL(1, out.lines.size());
    TEST_ASSERT_EQUAL(MAX_MESSAGE_BYTES, out.lines[0].size());
}

/** One byte past the limit is reported once, never returned as a line. */
void test_line_one_past_the_limit() {
    LineReader reader;
    Output out = feed(reader, std::string(MAX_MESSAGE_BYTES + 1, 'x') + "\r\n");
    TEST_ASSERT_EQUAL(0, out.lines.size());
    TEST_ASSERT_EQUAL(1, out.tooLong);
}

/** After a very long line the reader recovers at the next newline. */
void test_recovers_after_an_overlong_line() {
    LineReader reader;
    Output out = feed(reader, std::string(3 * MAX_MESSAGE_BYTES, 'x') + "\n{\"ok\":1}\n");
    TEST_ASSERT_EQUAL(1, out.tooLong);
    TEST_ASSERT_EQUAL(1, out.lines.size());
    TEST_ASSERT_EQUAL_STRING("{\"ok\":1}", out.lines[0].c_str());
}

/** Several commands in one read come out one by one, in order. */
void test_several_lines_in_one_chunk() {
    LineReader reader;
    Output out = feed(reader, "one\ntwo\r\nthree\n");
    TEST_ASSERT_EQUAL(3, out.lines.size());
    TEST_ASSERT_EQUAL_STRING("three", out.lines[2].c_str());
}

/** Runs every test case; Unity reports the results. */
int main() {
    UNITY_BEGIN();
    RUN_TEST(test_lf_and_crlf);
    RUN_TEST(test_fragmented_input);
    RUN_TEST(test_blank_lines_ignored);
    RUN_TEST(test_line_at_the_limit);
    RUN_TEST(test_line_one_past_the_limit);
    RUN_TEST(test_recovers_after_an_overlong_line);
    RUN_TEST(test_several_lines_in_one_chunk);
    return UNITY_END();
}
