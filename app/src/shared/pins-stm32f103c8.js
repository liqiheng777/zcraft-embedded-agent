/*
 * STM32F103C8T6（LQFP48）引脚复用数据
 * 来源：ST 数据手册 DS5319《STM32F103x8, STM32F103xB》表 5 "Medium-density STM32F103xx pin definitions"（LQFP48 列）。
 * 由 ZCraft 开发者转录，尚未经第二人逐项核对。默认功能 = 复位后的复用功能；remap = 需要 AFIO 重映射。
 * ft = 5V 容忍（FT）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZPinsF103C8 = factory();
}(this, function () {
  'use strict';
  var P = function (pin, lqfp, ft, af, remap, note) { return { pin: pin, lqfp48: lqfp, ft: !!ft, af: af, remap: remap || [], note: note || '' }; };
  var pins = [
    P('PA0', 10, 0, ['WKUP', 'USART2_CTS', 'ADC12_IN0', 'TIM2_CH1_ETR']),
    P('PA1', 11, 0, ['USART2_RTS', 'ADC12_IN1', 'TIM2_CH2']),
    P('PA2', 12, 0, ['USART2_TX', 'ADC12_IN2', 'TIM2_CH3']),
    P('PA3', 13, 0, ['USART2_RX', 'ADC12_IN3', 'TIM2_CH4']),
    P('PA4', 14, 0, ['SPI1_NSS', 'USART2_CK', 'ADC12_IN4']),
    P('PA5', 15, 0, ['SPI1_SCK', 'ADC12_IN5']),
    P('PA6', 16, 0, ['SPI1_MISO', 'ADC12_IN6', 'TIM3_CH1'], ['TIM1_BKIN']),
    P('PA7', 17, 0, ['SPI1_MOSI', 'ADC12_IN7', 'TIM3_CH2'], ['TIM1_CH1N']),
    P('PA8', 29, 1, ['USART1_CK', 'TIM1_CH1', 'MCO']),
    P('PA9', 30, 1, ['USART1_TX', 'TIM1_CH2']),
    P('PA10', 31, 1, ['USART1_RX', 'TIM1_CH3']),
    P('PA11', 32, 1, ['USART1_CTS', 'USBDM', 'CAN_RX', 'TIM1_CH4']),
    P('PA12', 33, 1, ['USART1_RTS', 'USBDP', 'CAN_TX', 'TIM1_ETR']),
    P('PA13', 34, 1, ['JTMS', 'SWDIO'], [], 'SWD 调试口，默认被占用'),
    P('PA14', 37, 1, ['JTCK', 'SWCLK'], [], 'SWD 调试口，默认被占用'),
    P('PA15', 38, 1, ['JTDI'], ['TIM2_CH1_ETR', 'SPI1_NSS'], '默认是 JTAG 引脚，当普通 IO 需关闭 JTAG（保留 SWD）'),
    P('PB0', 18, 0, ['ADC12_IN8', 'TIM3_CH3'], ['TIM1_CH2N']),
    P('PB1', 19, 0, ['ADC12_IN9', 'TIM3_CH4'], ['TIM1_CH3N']),
    P('PB2', 20, 1, ['BOOT1'], [], 'BOOT1 引脚，核心板上通常接了跳线 / 电阻'),
    P('PB3', 39, 1, ['JTDO'], ['TIM2_CH2', 'SPI1_SCK'], '默认是 JTAG 引脚，当普通 IO 需关闭 JTAG（保留 SWD）'),
    P('PB4', 40, 1, ['NJTRST'], ['TIM3_CH1', 'SPI1_MISO'], '默认是 JTAG 引脚，当普通 IO 需关闭 JTAG（保留 SWD）'),
    P('PB5', 41, 0, ['I2C1_SMBA'], ['TIM3_CH2', 'SPI1_MOSI']),
    P('PB6', 42, 1, ['I2C1_SCL', 'TIM4_CH1'], ['USART1_TX']),
    P('PB7', 43, 1, ['I2C1_SDA', 'TIM4_CH2'], ['USART1_RX']),
    P('PB8', 45, 1, ['TIM4_CH3'], ['I2C1_SCL', 'CAN_RX']),
    P('PB9', 46, 1, ['TIM4_CH4'], ['I2C1_SDA', 'CAN_TX']),
    P('PB10', 21, 1, ['I2C2_SCL', 'USART3_TX'], ['TIM2_CH3']),
    P('PB11', 22, 1, ['I2C2_SDA', 'USART3_RX'], ['TIM2_CH4']),
    P('PB12', 25, 1, ['SPI2_NSS', 'I2C2_SMBA', 'USART3_CK', 'TIM1_BKIN']),
    P('PB13', 26, 1, ['SPI2_SCK', 'USART3_CTS', 'TIM1_CH1N']),
    P('PB14', 27, 1, ['SPI2_MISO', 'USART3_RTS', 'TIM1_CH2N']),
    P('PB15', 28, 1, ['SPI2_MOSI', 'TIM1_CH3N']),
    P('PC13', 2, 0, ['TAMPER-RTC'], [], '驱动能力弱（只能灌 3mA、速度 ≤2MHz），核心板上常接板载 LED'),
    P('PC14', 3, 0, ['OSC32_IN'], [], '接 32.768kHz 晶振时不能当 IO'),
    P('PC15', 4, 0, ['OSC32_OUT'], [], '接 32.768kHz 晶振时不能当 IO'),
    P('PD0', 5, 1, ['OSC_IN'], [], '外部 8MHz 晶振输入，不能当 IO'),
    P('PD1', 6, 1, ['OSC_OUT'], [], '外部 8MHz 晶振输出，不能当 IO'),
  ];
  var SOURCE = 'ST DS5319 表 5（LQFP48）';
  return { chip: 'STM32F103C8T6', package: 'LQFP48', source: SOURCE, verified: false, pins: pins };
}));
