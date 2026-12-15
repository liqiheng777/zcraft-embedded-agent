#include "tb6612.h"
#if defined(ZC_PLATFORM_HAL)
void motor_init(void)
{
    HAL_TIM_PWM_Start(MOTOR_TIM, MOTOR_A_CH);
    HAL_TIM_PWM_Start(MOTOR_TIM, MOTOR_B_CH);
    HAL_GPIO_WritePin(STBY_PORT, STBY_PIN, GPIO_PIN_SET);
    motor_set(0, 0);
    motor_set(1, 0);
}

void motor_set(zc_u8 motor, zc_s16 speed)
{
    GPIO_TypeDef *p1 = motor ? BIN1_PORT : AIN1_PORT;
    GPIO_TypeDef *p2 = motor ? BIN2_PORT : AIN2_PORT;
    uint16_t n1 = motor ? BIN1_PIN : AIN1_PIN;
    uint16_t n2 = motor ? BIN2_PIN : AIN2_PIN;
    uint32_t ch = motor ? MOTOR_B_CH : MOTOR_A_CH;
    uint32_t duty;

    if (speed > 1000) { speed = 1000; }
    if (speed < -1000) { speed = -1000; }
    if (speed > 0) {
        HAL_GPIO_WritePin(p1, n1, GPIO_PIN_SET);
        HAL_GPIO_WritePin(p2, n2, GPIO_PIN_RESET);
    } else if (speed < 0) {
        HAL_GPIO_WritePin(p1, n1, GPIO_PIN_RESET);
        HAL_GPIO_WritePin(p2, n2, GPIO_PIN_SET);
        speed = (zc_s16)-speed;
    } else {
        HAL_GPIO_WritePin(p1, n1, GPIO_PIN_RESET);
        HAL_GPIO_WritePin(p2, n2, GPIO_PIN_RESET);
    }
    duty = (uint32_t)speed * MOTOR_PWM_MAX / 1000;
    __HAL_TIM_SET_COMPARE(MOTOR_TIM, ch, duty);
}

void motor_brake(zc_u8 motor)
{
    HAL_GPIO_WritePin(motor ? BIN1_PORT : AIN1_PORT, motor ? BIN1_PIN : AIN1_PIN, GPIO_PIN_SET);
    HAL_GPIO_WritePin(motor ? BIN2_PORT : AIN2_PORT, motor ? BIN2_PIN : AIN2_PIN, GPIO_PIN_SET);
    __HAL_TIM_SET_COMPARE(MOTOR_TIM, motor ? MOTOR_B_CH : MOTOR_A_CH, MOTOR_PWM_MAX);
}
#endif
