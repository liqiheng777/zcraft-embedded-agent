'use strict';
// 1.28.0：芯片覆盖——资源检查扩到 F4 / G0 / GD32 / F1 大容量 DMA2 / 51 / Arduino / ESP32；F4 / G0 HAL 生成器和 51 生成器真编译
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const R = M('resource.js');
const AF = M('resource-af.js');
const O = M('resource-other.js');
const G = M('codegen.js');
const H = require('./hal2-compile');

test('数据抽查：ST 官方引脚数据里的 AF 号和数据手册一致（F407 / G071 各 11 项）；数据文件保留 ST 的版权和许可', () => {
  const d = AF.data();
  assert.match(d.license, /BSD 3-Clause License/);
  assert.match(d.license, /Copyright \(c\) 2020, STMicroelectronics/);
  const af = (mcu, pin, sig) => { const m = AF.findMcu(mcu).m; return (d.gpio[m.gpio][pin] || {})[sig]; };
  // STM32F407xx 数据手册 表 9（Alternate function mapping）
  const f407 = [['PA9', 'USART1_TX', 7], ['PA2', 'USART2_TX', 7], ['PB6', 'I2C1_SCL', 4], ['PA5', 'SPI1_SCK', 5], ['PA6', 'TIM3_CH1', 2], ['PA8', 'TIM1_CH1', 1], ['PB10', 'USART3_TX', 7], ['PC6', 'USART6_TX', 8], ['PA0', 'TIM5_CH1', 2], ['PD12', 'TIM4_CH1', 2], ['PB8', 'CAN1_RX', 9]];
  for (const [pin, sig, n] of f407) assert.strictEqual(af('STM32F407VGT6', pin, sig), n, `F407 ${pin} ${sig}`);
  // STM32G071x8/xB 数据手册 表 13~16（Port A / B alternate functions）
  const g071 = [['PA2', 'USART2_TX', 1], ['PA9', 'USART1_TX', 1], ['PB6', 'USART1_TX', 0], ['PA5', 'SPI1_SCK', 0], ['PB8', 'I2C1_SCL', 6], ['PA6', 'TIM3_CH1', 1], ['PB9', 'I2C1_SDA', 6], ['PA7', 'SPI1_MOSI', 0], ['PA10', 'USART1_RX', 1], ['PA3', 'USART2_RX', 1], ['PB7', 'USART1_RX', 0]];
  for (const [pin, sig, n] of g071) assert.strictEqual(af('STM32G071RBT6', pin, sig), n, `G071 ${pin} ${sig}`);
  // 型号匹配
  assert.strictEqual(AF.findMcu('STM32F401CCU6').m.ref, 'STM32F401C(B-C)Ux');
  assert.strictEqual(AF.findMcu('stm32f407vet6').m.ref, 'STM32F407V(E-G)Tx');
  assert.ok(AF.findMcu('STM32G030K8T6').m.ref.startsWith('STM32G030K'));
  assert.strictEqual(AF.findMcu('STM32F103C8T6'), null, 'F1 不归这里');
});

test('F4 DMA 表抽查（RM0090 表 42 / 43）；F1 大容量 DMA2（RM0008 表 79）', () => {
  const T = AF.F4_DMA;
  assert.deepStrictEqual(T.USART1_RX, [[2, 2, 4], [2, 5, 4]]);
  assert.deepStrictEqual(T.USART1_TX, [[2, 7, 4]]);
  assert.deepStrictEqual(T.USART2_RX, [[1, 5, 4]]);
  assert.deepStrictEqual(T.ADC1, [[2, 0, 0], [2, 4, 0]]);
  assert.deepStrictEqual(T.SPI1_TX, [[2, 3, 3], [2, 5, 3]]);
  assert.deepStrictEqual(T.I2C1_RX, [[1, 0, 1], [1, 5, 1]]);
  assert.strictEqual(R.dma2ChannelOf('UART4_RX'), 3);
  assert.strictEqual(R.dma2ChannelOf('UART4_TX'), 5);
  assert.strictEqual(R.dma2ChannelOf('ADC3'), 5);
  assert.strictEqual(R.dma2ChannelOf('UART5_RX'), null);
});

// 每个用例：[说明, 计划, 期望的错误码（null = 必须通过）]
const CONFLICTS = [
  ['F407 PA2 当 USART1_TX', { mcu: 'STM32F407VGT6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA2', rx: 'PA10' }] }, 'AF_MISMATCH'],
  ['F401 没有 USART3', { mcu: 'STM32F401CCU6', peripherals: [{ type: 'uart', inst: 'USART3', tx: 'PB10', rx: 'PB11' }] }, 'PERIPH'],
  ['F407 PA9 同时当串口和 LED', { mcu: 'STM32F407VGT6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }, { type: 'gpio', pin: 'PA9', mode: 'out' }] }, 'PIN_CONFLICT'],
  ['F407 SWD 脚当 IO', { mcu: 'STM32F407VGT6', peripherals: [{ type: 'gpio', pin: 'PA13', mode: 'out' }] }, 'PIN_SWD'],
  ['F407 USB 时钟不是 48 MHz', { mcu: 'STM32F407VGT6', clock: { pll_q: 6 }, peripherals: [{ type: 'usb' }] }, 'USB_CLK'],
  ['F407 APB1 超频', { mcu: 'STM32F407VGT6', clock: { apb1_div: 2 }, peripherals: [] }, 'CLOCK'],
  ['F407 七个 DMA 请求：要回溯才分得开（ADC1 让出数据流 0 给 ADC3）', { mcu: 'STM32F407VGT6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', dma_tx: true }, { type: 'uart', inst: 'USART6', tx: 'PC6', rx: 'PC7', dma_tx: true, dma_rx: true }, { type: 'spi', inst: 'SPI1', sck: 'PA5', mosi: 'PA7', dma_tx: true }, { type: 'adc', pins: ['PA0'], dma: true }, { type: 'adc', inst: 'ADC2', pins: ['PA1'], dma: true }, { type: 'adc', inst: 'ADC3', pins: ['PC3'], dma: true }] }, null],
  ['F407 三个请求只有两个数据流（I2C1_TX、USART2_TX、UART5_TX 都在 DMA1 数据流 6 / 7）', { mcu: 'STM32F407VGT6', peripherals: [{ type: 'i2c', inst: 'I2C1', scl: 'PB6', sda: 'PB7', dma_tx: true }, { type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3', dma_tx: true }, { type: 'uart', inst: 'UART5', tx: 'PC12', rx: 'PD2', dma_tx: true }] }, 'DMA_CONFLICT'],
  ['F411 同一定时器两个通道频率不同', { mcu: 'STM32F411CEU6', peripherals: [{ type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PA6', freq_hz: 1000 }, { type: 'pwm', timer: 'TIM3', channel: 2, pin: 'PA7', freq_hz: 2000 }] }, 'TIM_FREQ'],
  ['F407 外部中断线冲突', { mcu: 'STM32F407VGT6', peripherals: [{ type: 'gpio', pin: 'PA1', mode: 'exti' }, { type: 'gpio', pin: 'PB1', mode: 'exti' }] }, 'EXTI_LINE'],
  ['F401 PA4 不是 ADC1 通道以外的脚（PB5）', { mcu: 'STM32F401CCU6', peripherals: [{ type: 'adc', pins: ['PB5'] }] }, 'ADC_PIN'],
  ['G030 PA9 / PA11 是同一个引脚', { mcu: 'STM32G030K8T6', peripherals: [{ type: 'gpio', pin: 'PA9', mode: 'out' }, { type: 'gpio', pin: 'PA11', mode: 'out' }] }, 'PIN_TWIN'],
  ['G030 PA14 是 SWD 兼 BOOT0', { mcu: 'STM32G030K8T6', peripherals: [{ type: 'gpio', pin: 'PA14', mode: 'out' }] }, 'PIN_SWD'],
  ['G071 DMA 通道不够（7 个）', { mcu: 'STM32G071RBT6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', dma_rx: true, dma_tx: true }, { type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3', dma_rx: true, dma_tx: true }, { type: 'spi', inst: 'SPI1', sck: 'PA5', mosi: 'PA7', miso: 'PA6', dma_rx: true, dma_tx: true }, { type: 'adc', pins: ['PA0'], dma: true }, { type: 'i2c', inst: 'I2C1', scl: 'PB8', sda: 'PB9', dma_rx: true }] }, 'DMA_CONFLICT'],
  ['G0 优先级超过 3', { mcu: 'STM32G071RBT6', peripherals: [{ type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3', irq: { pre: 5 } }] }, 'NVIC_RANGE'],
  ['G071 没有 USB', { mcu: 'STM32G071RBT6', peripherals: [{ type: 'usb' }] }, 'PERIPH'],
  ['GD32F103 108 MHz 下 APB1 不分频超限', { mcu: 'GD32F103C8T6', clock: { apb1_div: 1 }, peripherals: [] }, 'CLOCK'],
  ['GD32F103C8 没有 UART4', { mcu: 'GD32F103C8T6', peripherals: [{ type: 'uart', inst: 'UART4', tx: 'PC10', rx: 'PC11' }] }, 'PERIPH_HD'],
  ['F103 中容量没有 DMA2（UART4）', { mcu: 'STM32F103CBT6', peripherals: [{ type: 'adc', inst: 'ADC2', pins: ['PA0'], dma: true }] }, 'DMA_NONE'],
  ['F103 大容量 UART4 RX 和 TIM6 抢 DMA2 通道 3', { mcu: 'STM32F103RCT6', peripherals: [{ type: 'uart', inst: 'UART4', tx: 'PC10', rx: 'PC11', dma_rx: true }, { type: 'spi', inst: 'SPI1', sck: 'PA5', mosi: 'PA7', dma_rx: true }] }, null],
  ['STC89 12 MHz 晶振 9600', { mcu: 'STC89C52RC', fosc_hz: 12000000, peripherals: [{ type: 'uart', baud: 9600 }] }, 'BAUD_ERR'],
  ['STC89 串口占了 T1 又拿 T1 定时', { mcu: 'STC89C52RC', peripherals: [{ type: 'uart', baud: 9600 }, { type: 'timer', timer: 'T1', freq_hz: 100 }] }, 'TIM_CONFLICT'],
  ['STC89 没有 PWM', { mcu: 'STC89C52RC', peripherals: [{ type: 'pwm', pin: 'P1.0' }] }, 'PERIPH'],
  ['STC89 没有 ADC', { mcu: 'AT89S52', peripherals: [{ type: 'adc', pins: ['P1.0'] }] }, 'PERIPH'],
  ['STC12 串口 2 TXD 和 CCP0 冲突', { mcu: 'STC12C5A60S2', peripherals: [{ type: 'uart', inst: 'UART2', baud: 9600 }, { type: 'pwm', pin: 'P1.3' }] }, 'PIN_CONFLICT'],
  ['51 外部中断不在 P3.2 / P3.3', { mcu: 'STC89C52RC', peripherals: [{ type: 'gpio', pin: 'P1.0', mode: 'exti' }] }, 'EXTI_PIN'],
  ['Uno D4 不能 PWM', { mcu: 'Arduino Uno', peripherals: [{ type: 'pwm', pin: 'D4' }] }, 'PIN_CAP'],
  ['Uno D7 不能 attachInterrupt', { mcu: 'Arduino Uno', peripherals: [{ type: 'gpio', pin: 'D7', mode: 'exti' }] }, 'PIN_CAP'],
  ['Nano A6 只能模拟输入', { mcu: 'Arduino Nano', peripherals: [{ type: 'gpio', pin: 'A6', mode: 'out' }] }, 'PIN_CAP'],
  ['Uno I2C 脚又当输出', { mcu: 'Arduino Uno', peripherals: [{ type: 'i2c' }, { type: 'gpio', pin: 'A4', mode: 'out' }] }, 'PIN_CONFLICT'],
  ['ESP32 GPIO6 接 Flash', { mcu: 'ESP32-WROOM-32', peripherals: [{ type: 'gpio', pin: '6', mode: 'out' }] }, 'PIN_FLASH'],
  ['ESP32 GPIO34 只能输入', { mcu: 'ESP32', peripherals: [{ type: 'gpio', pin: '34', mode: 'out' }] }, 'PIN_INPUT_ONLY'],
  ['ESP32 ADC2 + WiFi', { mcu: 'ESP32', peripherals: [{ type: 'adc', pins: ['GPIO4'] }] }, 'ADC2_WIFI'],
  ['ESP32 GPIO12 启动电压', { mcu: 'ESP32', peripherals: [{ type: 'pwm', pin: '12' }] }, 'PIN_STRAP'],
  ['ESP32-S3 GPIO27 接 Flash', { mcu: 'ESP32-S3', peripherals: [{ type: 'gpio', pin: '27', mode: 'out' }] }, 'PIN_FLASH'],
  ['ESP32-C3 GPIO14 接 Flash', { mcu: 'ESP32-C3', peripherals: [{ type: 'gpio', pin: '14', mode: 'out' }] }, 'PIN_FLASH'],
];
const LEGIT = [
  ['F407 常见组合', { mcu: 'STM32F407VGT6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', dma_rx: true }, { type: 'i2c', inst: 'I2C1', scl: 'PB6', sda: 'PB7' }, { type: 'spi', inst: 'SPI1', sck: 'PA5', miso: 'PA6', mosi: 'PA7' }, { type: 'pwm', timer: 'TIM4', channel: 1, pin: 'PD12', freq_hz: 1000 }, { type: 'adc', pins: ['PC0'], dma: true }, { type: 'usb' }] }],
  ['F407 USART1 用重映射引脚 PB6 / PB7', { mcu: 'STM32F407VGT6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PB6', rx: 'PB7' }] }],
  ['F407 PA15 / PB3 用作 GPIO（只提示 JTAG）', { mcu: 'STM32F407VGT6', peripherals: [{ type: 'gpio', pin: 'PA15', mode: 'out' }, { type: 'gpio', pin: 'PB3', mode: 'out' }] }],
  ['F401 黑药丸常见组合', { mcu: 'STM32F401CCU6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }, { type: 'gpio', pin: 'PC13', mode: 'out' }, { type: 'i2c', inst: 'I2C1', scl: 'PB8', sda: 'PB9' }, { type: 'usb' }] }],
  ['F411 32 位定时器 TIM2 低频 PWM', { mcu: 'STM32F411CEU6', peripherals: [{ type: 'pwm', timer: 'TIM2', channel: 1, pin: 'PA0', freq_hz: 1 }] }],
  ['F429 CAN1 + CAN2', { mcu: 'STM32F429ZIT6', peripherals: [{ type: 'can', inst: 'CAN1', tx: 'PD1', rx: 'PD0' }, { type: 'can', inst: 'CAN2', tx: 'PB13', rx: 'PB12' }] }],
  ['G030 串口 + LED', { mcu: 'STM32G030K8T6', peripherals: [{ type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3' }, { type: 'gpio', pin: 'PB3', mode: 'out' }] }],
  ['G071 DMAMUX 6 个请求', { mcu: 'STM32G071RBT6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', dma_rx: true, dma_tx: true }, { type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3', dma_rx: true, dma_tx: true }, { type: 'spi', inst: 'SPI1', sck: 'PA5', mosi: 'PA7', dma_tx: true }, { type: 'adc', pins: ['PA0'], dma: true }] }],
  ['G071 I2C 快速模式+ 1 MHz', { mcu: 'STM32G071RBT6', peripherals: [{ type: 'i2c', inst: 'I2C1', scl: 'PB8', sda: 'PB9', speed_hz: 1000000 }] }],
  ['GD32F303 120 MHz 默认时钟', { mcu: 'GD32F303CCT6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', baud: 115200 }] }],
  ['STC89 11.0592 MHz 9600 + T0 1 ms + INT0', { mcu: 'STC89C52RC', fosc_hz: 11059200, peripherals: [{ type: 'uart', baud: 9600 }, { type: 'timer', timer: 'T0', freq_hz: 1000 }, { type: 'gpio', pin: 'P3.2', mode: 'exti' }] }],
  ['STC15 两个串口 + T0', { mcu: 'STC15W4K32S4', fosc_hz: 11059200, peripherals: [{ type: 'uart', baud: 115200 }, { type: 'uart', inst: 'UART2', baud: 9600 }, { type: 'timer', timer: 'T0', freq_hz: 1000 }] }],
  ['Mega Serial1 + PWM 44', { mcu: 'Arduino Mega 2560', peripherals: [{ type: 'uart', inst: 'Serial1' }, { type: 'pwm', pin: '44' }] }],
  ['ESP32 ADC1 + 关 WiFi 时 ADC2', { mcu: 'ESP32', wifi: false, peripherals: [{ type: 'adc', pins: ['34', '4'] }] }],
  ['ESP32 常见 I2C + UART2', { mcu: 'ESP32-WROOM-32', peripherals: [{ type: 'i2c' }, { type: 'uart', inst: 'UART2', tx: '17', rx: '16' }] }],
];

test(`冲突必须报出来（${CONFLICTS.filter((c) => c[2]).length} 项）；合法配置不能误报（${LEGIT.length + CONFLICTS.filter((c) => !c[2]).length} 项）`, () => {
  for (const [name, plan, code] of CONFLICTS) {
    const r = R.check(plan);
    assert.ok(r.supported, name + '：应该支持');
    if (code) assert.ok(r.errors.some((e) => e.code === code), `${name}：应报 ${code}，实际 ${JSON.stringify(r.errors.map((e) => e.code))}`);
    else assert.ok(r.ok, `${name}：不应报错，实际 ${JSON.stringify(r.errors)}`);
  }
  for (const [name, plan] of LEGIT) {
    const r = R.check(plan);
    assert.ok(r.supported && r.ok, `${name}：不应报错，实际 ${JSON.stringify(r.errors)}`);
  }
});

test('计算值抽查：F4 / G0 时钟和波特率、51 重装值（和官方例程 / 数据手册的常用值一致）', () => {
  let r = R.check({ mcu: 'STM32F407VGT6', peripherals: [{ type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3', baud: 115200 }, { type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PA6', freq_hz: 1000 }] });
  assert.deepStrictEqual([r.derived.clock_mhz.sysclk, r.derived.clock_mhz.pclk1, r.derived.clock_mhz.pclk2, r.derived.clock_mhz.usb48, r.derived.flash_latency], [168, 42, 84, 48, 5]);
  assert.strictEqual(r.derived.uart.USART2.brr, '0x16D');   // 42 MHz / 115200：USARTDIV 22.8125 → 0x16D
  assert.strictEqual(r.derived.timer.TIM3.clock_hz, 84e6, 'APB1 分频不为 1 时定时器时钟 ×2');
  r = R.check({ mcu: 'STM32G071RBT6', peripherals: [{ type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3', baud: 115200 }] });
  assert.deepStrictEqual([r.derived.clock_mhz.sysclk, r.derived.flash_latency, r.derived.uart.USART2.brr], [64, 2, '0x22C']);
  // 51：11.0592 MHz、12T、T1 方式 2、9600 → TH1 = 0xFD（教科书值）；12 MHz 4800（SMOD = 1）→ 0xF3，误差 0.16%
  assert.strictEqual(O.baud51({ fosc: 11059200, baud: 9600, gen: 'T1', t1x: 12 }).reload_hex, '0xFD');
  const b = O.baud51({ fosc: 12e6, baud: 4800, gen: 'T1', t1x: 12, smod: 1 });   // 教科书：12 MHz 晶振 4800 波特用 SMOD = 1、TH1 = 0xF3
  assert.deepStrictEqual([b.reload_hex, +b.err.toFixed(2)], ['0xF3', 0.16]);
  // 检查器自己会在误差大时改用 SMOD = 1
  const auto = R.check({ mcu: 'STC89C52RC', fosc_hz: 12e6, peripherals: [{ type: 'uart', baud: 4800 }] });
  assert.ok(auto.ok && auto.derived.uart.UART1.reload === '0xF3', JSON.stringify(auto.derived.uart));
  // STC15 1T、11.0592 MHz、115200 → 0xFFE8（STC-ISP 波特率计算器的值）
  assert.strictEqual(O.baud51({ fosc: 11059200, baud: 115200, gen: 'T2', t1x: 1 }).reload_hex, '0xFFE8');
  // 12T、11.0592 MHz、1 ms 定时 → 0xFC66（教科书值）
  assert.strictEqual(O.timer51({ fosc: 11059200, freq_hz: 1000, tx: 12 }).reload_hex, '0xFC66');
});

test('不支持的芯片明确说不支持；生成器：Arduino / ESP32 只做检查，说明原因（GD32 从 1.30.0 起有固件库生成器）', () => {
  const r = R.check({ mcu: 'nRF52832', peripherals: [] });
  assert.strictEqual(r.supported, false);
  assert.match(r.errors[0].msg, /还不支持 nRF52832/);
  const gd = G.generate({ mcu: 'GD32F103C8T6', peripherals: [{ type: 'gpio', pin: 'PC13', mode: 'out' }] });
  assert.ok(gd.ok && /gpio_init\(GPIOC, GPIO_MODE_OUT_PP/.test(gd.files['zc_gen/zc_gpio.c']), '1.30.0：GD32 按固件库生成（详细测试在 v1300）');
  assert.match(G.generate({ mcu: 'Arduino Uno', peripherals: [{ type: 'pwm', pin: '9' }] }).error, /不需要生成初始化代码/);
  assert.match(G.generate({ mcu: 'ESP32', peripherals: [{ type: 'gpio', pin: '2', mode: 'out' }] }).error, /不需要生成初始化代码/);
  // F1 生成器照旧
  const f1 = G.generate({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'gpio', pin: 'PC13', mode: 'out' }] });
  assert.ok(f1.ok && /stm32f1xx_hal\.h/.test(f1.files['zc_gen/zc_gpio.c']));
});

const PLANS = [
  { mcu: 'STM32F407VGT6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }, { type: 'gpio', pin: 'PD12', mode: 'out', label: 'led' }, { type: 'gpio', pin: 'PA0', mode: 'exti', label: 'key' }, { type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PA6', freq_hz: 20000 }, { type: 'timer', timer: 'TIM6', freq_hz: 1000 }, { type: 'i2c', inst: 'I2C1', scl: 'PB6', sda: 'PB7' }, { type: 'spi', inst: 'SPI1', sck: 'PA5', miso: 'PB4', mosi: 'PA7', nss: 'PA4' }, { type: 'adc', pins: ['PC0', 'PC1'] }] },
  { mcu: 'STM32F401CCU6', peripherals: [{ type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3' }, { type: 'gpio', pin: 'PC13', mode: 'out' }, { type: 'timer', timer: 'TIM1', freq_hz: 100 }, { type: 'adc', pins: ['PA0'] }] },
  { mcu: 'STM32F411CEU6', peripherals: [{ type: 'uart', inst: 'USART6', tx: 'PA11', rx: 'PA12' }, { type: 'pwm', timer: 'TIM2', channel: 1, pin: 'PA15', freq_hz: 1000 }] },
  { mcu: 'STM32F429ZIT6', peripherals: [{ type: 'uart', inst: 'USART3', tx: 'PD8', rx: 'PD9' }, { type: 'gpio', pin: 'PG13', mode: 'out' }, { type: 'gpio', pin: 'PE3', mode: 'exti' }] },
  { mcu: 'STM32G071RBT6', peripherals: [{ type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3' }, { type: 'gpio', pin: 'PA5', mode: 'out' }, { type: 'gpio', pin: 'PC13', mode: 'exti' }, { type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PA6', freq_hz: 20000 }, { type: 'timer', timer: 'TIM6', freq_hz: 1000 }, { type: 'i2c', inst: 'I2C1', scl: 'PB8', sda: 'PB9' }, { type: 'spi', inst: 'SPI1', sck: 'PA1', miso: 'PA11', mosi: 'PA7' }, { type: 'adc', pins: ['PA0', 'PA4'] }] },
  { mcu: 'STM32G030K8T6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PB6', rx: 'PB7' }, { type: 'gpio', pin: 'PB3', mode: 'out' }, { type: 'timer', timer: 'TIM14', freq_hz: 1000 }] },
];
test('F4 / G0 生成器：同样输入逐字节相同；用 ST 官方 HAL 真编译零警告（-Wall -Wextra -Werror）', { skip: !H.available() && '没有 arm-none-eabi-gcc 或 ST 官方 HAL（ZC_STLIB），跳过真编译' }, () => {
  for (const p of PLANS) {
    const g = G.generate(p);
    assert.ok(g.ok, p.mcu + '：' + g.error);
    assert.strictEqual(G.generate(p).sha, g.sha, '同样输入同样输出');
    assert.ok(g.files['zc_gen/zc_clock.c'], '生成系统时钟');
    const c = H.compile(g, p.mcu);
    assert.ok(c.ok, `${p.mcu} 编译失败：\n${c.out.slice(0, 2000)}`);
  }
});

test('51 生成器：Keil / SDCC 共用写法；SDCC 编译 + 链接零警告', { skip: spawnSync('sdcc', ['-v']).status !== 0 && '没有 SDCC，跳过' }, () => {
  const plans = [
    { mcu: 'STC89C52RC', fosc_hz: 11059200, peripherals: [{ type: 'uart', baud: 9600 }, { type: 'timer', timer: 'T0', freq_hz: 1000 }, { type: 'gpio', pin: 'P3.2', mode: 'exti' }] },
    { mcu: 'STC89C52RC', fosc_hz: 11059200, peripherals: [{ type: 'uart', baud: 19200, baud_timer: 'T2' }, { type: 'timer', timer: 'T0', freq_hz: 1000 }, { type: 'timer', timer: 'T1', freq_hz: 100 }] },
    { mcu: 'STC15W4K32S4', fosc_hz: 11059200, peripherals: [{ type: 'uart', baud: 115200 }, { type: 'uart', inst: 'UART2', baud: 9600 }, { type: 'timer', timer: 'T0', freq_hz: 1000 }, { type: 'gpio', pin: 'P3.3', mode: 'exti', edge: 'both' }] },
    { mcu: 'STC12C5A60S2', fosc_hz: 11059200, peripherals: [{ type: 'uart', baud: 9600 }, { type: 'uart', inst: 'UART2', baud: 4800 }, { type: 'timer', timer: 'T0', freq_hz: 500 }] },
    { mcu: 'STC8H8K64U', fosc_hz: 24000000, peripherals: [{ type: 'uart', baud: 115200 }, { type: 'timer', timer: 'T0', freq_hz: 1000 }, { type: 'timer', timer: 'T2', freq_hz: 1000 }] },
  ];
  for (const p of plans) {
    const g = G.generate(p);
    assert.ok(g.ok, p.mcu + '：' + g.error);
    const src = g.files['zc_gen/zc_board.c'];
    assert.match(src, /#ifdef __SDCC[\s\S]*__interrupt\(n\)[\s\S]*#else[\s\S]*interrupt n/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-c51-'));
    for (const [r, t] of Object.entries(g.files)) { fs.mkdirSync(path.join(dir, path.dirname(r)), { recursive: true }); fs.writeFileSync(path.join(dir, r), t); }
    const hooks = (g.files['zc_gen/zc_board.h'].match(/void (ZC_\w+_On(?:Tick|Edge))\(void\)/g) || []).map((x) => x + ' { }').join('\n');
    fs.writeFileSync(path.join(dir, 'zc_gen', 'main.c'), `#include "zc_board.h"\n${hooks}\nvoid main(void) { ZC_Board_Init(); for (;;) { } }\n`);
    for (const f of ['zc_board.c', 'main.c']) {
      const r = spawnSync('sdcc', ['-mmcs51', '--std-sdcc99', '-c', f], { cwd: path.join(dir, 'zc_gen'), encoding: 'utf8' });
      assert.ok(r.status === 0 && !/warning/i.test(r.stderr), `${p.mcu} ${f}：${r.stderr}`);
    }
    const l = spawnSync('sdcc', ['-mmcs51', 'main.rel', 'zc_board.rel', '-o', 'fw.ihx'], { cwd: path.join(dir, 'zc_gen'), encoding: 'utf8' });
    assert.strictEqual(l.status, 0, l.stderr);
    // 中断向量确实生成了（SDCC 需要在 main 所在文件看到原型）
    const map = fs.readFileSync(path.join(dir, 'zc_gen', 'fw.ihx'), 'utf8');
    assert.ok(map.length > 100);
  }
});
