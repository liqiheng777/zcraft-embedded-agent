#include "uart.h"
#include "sensor.h"

static void delay(volatile uint32_t n) { while (n--) { } }

int main(void)
{
    uart_init();
    uart_puts("BOOT temp-reporter v1\r\n");
    for (;;) {
        uart_put_temp(sensor_raw_to_temp_x10(sensor_read_raw()));
        delay(120000000);
    }
}
