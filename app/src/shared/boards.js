/*
 * 常见开发板的板载接线预设（只含板子上已经焊好的器件：LED、按键、蜂鸣器、板载串口、晶振、调试口）。
 * 数据来自各厂家公开的开发板原理图和例程，由 ZCraft 开发者整理，尚未逐项核对；
 * 不同版本的板子可能不同，导入后每一行都标为"请对照原理图确认"。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZBoards = factory();
}(this, function () {
  'use strict';
  var W = function (pin, device, devPin, note) { return { mcu_pin: pin, device: device, device_pin: devPin || '', note: note || '' }; };
  var SWD = [W('PA13', '调试器', 'SWDIO', 'SWD 下载调试口，勿另作他用'), W('PA14', '调试器', 'SWCLK', 'SWD 下载调试口，勿另作他用')];
  var boards = [
    {
      id: 'f103c8-min', name: 'STM32F103C8T6 最小系统板（蓝色核心板 / Blue Pill）', mcu: 'STM32F103C8T6',
      wiring: [W('PC13', '板载 LED', '', '低电平点亮'), W('PD0', '8MHz 晶振', 'OSC_IN'), W('PD1', '8MHz 晶振', 'OSC_OUT'), W('PC14', '32.768kHz 晶振', 'OSC32_IN'), W('PC15', '32.768kHz 晶振', 'OSC32_OUT'),
        W('PA11', 'USB 接口', 'D-'), W('PA12', 'USB 接口', 'D+', '板上有 1.5k 上拉（部分板子阻值不对）')].concat(SWD),
      notes: 'BOOT0 / BOOT1 跳线帽都接 0 时从 Flash 启动。PC13~PC15 驱动能力弱，不宜直接驱动大电流负载。',
    },
    {
      id: 'atk-elite-f103', name: '正点原子 精英 STM32F103ZET6', mcu: 'STM32F103ZET6',
      wiring: [W('PB5', 'LED0', '', '低电平点亮'), W('PE5', 'LED1', '', '低电平点亮'), W('PE4', 'KEY0', '', '按下为低电平'), W('PE3', 'KEY1', '', '按下为低电平'), W('PA0', 'WK_UP', '', '按下为高电平'),
        W('PB8', '蜂鸣器', '', '高电平响'), W('PA9', 'USB 转串口 CH340', 'RXD', 'USART1_TX'), W('PA10', 'USB 转串口 CH340', 'TXD', 'USART1_RX')].concat(SWD),
      notes: '板载 8MHz 主晶振和 32.768kHz 晶振。',
    },
    {
      id: 'atk-warship-f103', name: '正点原子 战舰 STM32F103ZET6', mcu: 'STM32F103ZET6',
      wiring: [W('PB5', 'LED0', '', '低电平点亮'), W('PE5', 'LED1', '', '低电平点亮'), W('PE4', 'KEY0', '', '按下为低电平'), W('PE3', 'KEY1', '', '按下为低电平'), W('PE2', 'KEY2', '', '按下为低电平'),
        W('PA0', 'WK_UP', '', '按下为高电平'), W('PB8', '蜂鸣器', '', '高电平响'), W('PA9', 'USB 转串口', 'RXD', 'USART1_TX'), W('PA10', 'USB 转串口', 'TXD', 'USART1_RX')].concat(SWD),
      notes: '板载 8MHz 主晶振和 32.768kHz 晶振。',
    },
    {
      id: 'atk-mini-f103', name: '正点原子 MiniSTM32 STM32F103RCT6', mcu: 'STM32F103RCT6',
      wiring: [W('PA8', 'LED0', '', '低电平点亮'), W('PD2', 'LED1', '', '低电平点亮'), W('PC5', 'KEY0', '', '按下为低电平'), W('PA15', 'KEY1', '', '按下为低电平；PA15 默认是 JTAG 引脚，需关闭 JTAG'),
        W('PA0', 'WK_UP', '', '按下为高电平'), W('PA9', 'USB 转串口', 'RXD', 'USART1_TX'), W('PA10', 'USB 转串口', 'TXD', 'USART1_RX')].concat(SWD),
      notes: '板载 8MHz 主晶振。',
    },
    {
      id: 'fire-guide-f103', name: '野火 指南者 STM32F103VET6', mcu: 'STM32F103VET6',
      wiring: [W('PB5', 'RGB 灯', '红', '低电平点亮'), W('PB0', 'RGB 灯', '绿', '低电平点亮'), W('PB1', 'RGB 灯', '蓝', '低电平点亮'), W('PA0', 'KEY1', '', '按下为高电平'), W('PC13', 'KEY2', '', '按下为高电平'),
        W('PA9', 'USB 转串口', 'RXD', 'USART1_TX'), W('PA10', 'USB 转串口', 'TXD', 'USART1_RX')].concat(SWD),
      notes: '板载 8MHz 主晶振和 32.768kHz 晶振。',
    },
    {
      id: 'fire-badao-f103', name: '野火 霸道 STM32F103ZET6', mcu: 'STM32F103ZET6',
      wiring: [W('PB5', 'RGB 灯', '红', '低电平点亮'), W('PB0', 'RGB 灯', '绿', '低电平点亮'), W('PB1', 'RGB 灯', '蓝', '低电平点亮'), W('PA0', 'KEY1', '', '按下为高电平'), W('PC13', 'KEY2', '', '按下为高电平'),
        W('PA9', 'USB 转串口', 'RXD', 'USART1_TX'), W('PA10', 'USB 转串口', 'TXD', 'USART1_RX')].concat(SWD),
      notes: '板载 8MHz 主晶振和 32.768kHz 晶振。',
    },
    {
      id: 'c51-min', name: '51 单片机最小系统板（STC89C52 / STC12 等）', mcu: 'STC89C52RC',
      wiring: [W('P3.0', 'USB 转串口', 'TXD', 'RXD，下载程序也用这对引脚'), W('P3.1', 'USB 转串口', 'RXD', 'TXD'), W('XTAL1', '晶振', '', '常见 11.0592MHz（串口波特率无误差）或 12MHz'), W('XTAL2', '晶振')],
      notes: 'P0 口是开漏输出，做普通输出时需要外接上拉电阻（一般 10k 排阻）。不同厂家的 51 开发板 LED、数码管、按键接法差别很大，请按自己板子的原理图补充。',
    },
  ];
  return { verified: false, source: '各厂家公开的开发板原理图与例程（ZCraft 整理，未逐项核对）', boards: boards };
}));
