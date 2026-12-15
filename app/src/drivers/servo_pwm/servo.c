#include "servo.h"
#if defined(ZC_PLATFORM_HAL)
void servo_init(void)
{
    HAL_TIM_PWM_Start(SERVO_TIM, SERVO_CHANNEL);
    servo_set_angle(90);
}

void servo_set_pulse_us(zc_u16 us)
{
    if (us < SERVO_MIN_US) { us = SERVO_MIN_US; }
    if (us > SERVO_MAX_US) { us = SERVO_MAX_US; }
    __HAL_TIM_SET_COMPARE(SERVO_TIM, SERVO_CHANNEL, us);   /* 计数单位为 1 us */
}

void servo_set_angle(zc_u8 angle)
{
    if (angle > 180) { angle = 180; }
    servo_set_pulse_us((zc_u16)(SERVO_MIN_US + (zc_u32)(SERVO_MAX_US - SERVO_MIN_US) * angle / 180));
}
#endif
