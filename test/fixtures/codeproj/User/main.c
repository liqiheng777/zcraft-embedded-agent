/* HAL 写法 */
#define KEY_Pin GPIO_PIN_0
#define KEY_GPIO_Port GPIOA
static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  GPIO_InitStruct.Pin = KEY_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_INPUT;
  HAL_GPIO_Init(KEY_GPIO_Port, &GPIO_InitStruct);
}
