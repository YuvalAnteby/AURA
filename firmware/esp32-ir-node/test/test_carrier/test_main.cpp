/**
 * Host tests for ir::carrierFromPeriods, which turns IRremoteESP8266's carrier timing
 * into the hardware PWM setting (#56). Run with `pio test -e native`.
 */

#include <unity.h>

#include "ir/Carrier.h"

using ir::carrierFromPeriods;

namespace {

/**
 * What IRsend::enableIROut() stores, with the period offset at 0 as HwCarrierSend sets it.
 *
 * @param hz          the requested carrier frequency.
 * @param dutyPercent the requested duty cycle.
 * @param onUs        receives the LED-on microseconds per period.
 * @param offUs       receives the LED-off microseconds per period.
 */
void enableIROut(uint32_t hz, uint8_t dutyPercent, uint16_t& onUs, uint16_t& offUs) {
    uint32_t period = (1000000u + hz / 2) / hz;
    onUs = period * dutyPercent / 100;
    offUs = period - onUs;
}

}  // namespace

/** Unity hooks; the tests share no state. */
void setUp() {}
void tearDown() {}

/** NEC and most remotes: 38 kHz at the library's default 50% duty. */
void test_38khz_default_duty() {
    uint16_t on, off;
    enableIROut(38000, 50, on, off);
    ir::Carrier c = carrierFromPeriods(on, off);
    TEST_ASSERT_EQUAL_UINT32(38462, c.hz);  // the library's own 26 us period
    TEST_ASSERT_EQUAL_UINT8(50, c.dutyPercent);
}

/** Protocols on other carriers keep their own frequency (RC5 36 kHz, Sony 40 kHz). */
void test_other_frequencies() {
    uint16_t on, off;
    enableIROut(36000, 50, on, off);
    TEST_ASSERT_EQUAL_UINT32(35714, carrierFromPeriods(on, off).hz);
    enableIROut(40000, 33, on, off);
    TEST_ASSERT_EQUAL_UINT32(40000, carrierFromPeriods(on, off).hz);
    enableIROut(57600, 50, on, off);
    TEST_ASSERT_EQUAL_UINT32(58824, carrierFromPeriods(on, off).hz);
}

/** A protocol's lower duty cycle carries through, rounded to whole microseconds. */
void test_lower_duty_cycle() {
    uint16_t on, off;
    enableIROut(38000, 33, on, off);
    ir::Carrier c = carrierFromPeriods(on, off);
    TEST_ASSERT_EQUAL_UINT32(38462, c.hz);
    TEST_ASSERT_EQUAL_UINT8(31, c.dutyPercent);  // 8 of 26 us
}

/** Unmodulated output (duty 100) stays on for the whole mark. */
void test_unmodulated() {
    TEST_ASSERT_EQUAL_UINT8(100, carrierFromPeriods(26, 0).dutyPercent);
}

/** Before any enableIROut() both times are 0: no carrier at all, never a division by 0. */
void test_no_carrier_set_yet() {
    ir::Carrier c = carrierFromPeriods(0, 0);
    TEST_ASSERT_EQUAL_UINT32(0, c.hz);
    TEST_ASSERT_EQUAL_UINT8(0, c.dutyPercent);
}

/** Runs every test case; Unity reports the results. */
int main() {
    UNITY_BEGIN();
    RUN_TEST(test_38khz_default_duty);
    RUN_TEST(test_other_frequencies);
    RUN_TEST(test_lower_duty_cycle);
    RUN_TEST(test_unmodulated);
    RUN_TEST(test_no_carrier_set_yet);
    return UNITY_END();
}
