'use strict';
/**
 * 1.30.0：标准库代码生成器。
 *   - ST 标准库（StdPeriph）：STM32F1（V3.5.0）、STM32F4（V1.8.0）；
 *   - GD32 固件库：GD32F10x、GD32F30x（外设从 0 编号：USART0、TIMER2、I2C0、SPI1、ADC0、CAN0）。
 *
 * 和 HAL 生成器同样的规则：先过资源检查，有错误不生成；相同输入得到逐字节相同的代码；
 * 中断函数只在工程里没有同名定义时才生成，否则生成 ZC_xxx_IRQ() 让你在原来的中断函数里调用。
 * 生成的外设和 F4 / G0 的 HAL 生成器对齐：系统时钟、串口（中断接收 + 环形缓冲区）、GPIO（输出 / 输入 / 外部中断）、
 *   定时器（PWM / 定时中断）、I2C（初始化 + 寄存器读写）、SPI（初始化 + 收发）、ADC（逐个通道轮询读）、CAN（收发 + 过滤器）。
 * 还没有生成的：串口 DMA 接收、ADC 的 DMA 扫描（会在结果里说明）。
 * 中断优先级用 CMSIS 的 NVIC_EncodePriority 按工程当前的优先级分组编码，不改分组。
 * 验证：每种配置都用对应的官方库真编译（-Wall -Wextra -Werror），并和启动文件一起链接（test/spl-compile.js）。
 */
const crypto = require('crypto');
const CAN = require('./codegen-can');

const GEN = 'zcgen-1.1-spl';
const OUT_DIR = 'zc_gen';

const hdr = (name, params) => `/**
 * ${name}
 * 由 ZCraft 代码生成器（${GEN}）生成，参数：${JSON.stringify(params)}
 * 重新生成会覆盖这个文件；要改行为请改参数重新生成，或把文件复制出去再改。
 */
`;
const guard = (f) => 'ZC_' + f.replace(/[^A-Za-z0-9]/g, '_').toUpperCase();
const pinNum = (pin) => +pin.slice(2);
const port = (pin) => 'GPIO' + pin[1];

// ST 名字 → GD 名字（GD32 的外设从 0 开始编号）
function gdName(inst) {
  let m;
  if ((m = /^USART(\d)$/.exec(inst))) return 'USART' + (m[1] - 1);
  if ((m = /^UART(\d)$/.exec(inst))) return 'UART' + (m[1] - 1);
  if ((m = /^TIM(\d+)$/.exec(inst))) return 'TIMER' + (m[1] - 1);
  if ((m = /^I2C(\d)$/.exec(inst))) return 'I2C' + (m[1] - 1);
  if ((m = /^SPI(\d)$/.exec(inst))) return 'SPI' + (m[1] - 1);
  if ((m = /^ADC(\d)$/.exec(inst))) return 'ADC' + (m[1] - 1);
  if (/^CAN1?$/.test(inst)) return 'CAN0';
  return inst;
}

// F1 的重映射：HAL 宏 → ST 标准库常量 / GD32 常量
const REMAP = {
  __HAL_AFIO_REMAP_USART1_ENABLE: ['GPIO_Remap_USART1', 'GPIO_USART0_REMAP'],
  __HAL_AFIO_REMAP_USART2_ENABLE: ['GPIO_Remap_USART2', 'GPIO_USART1_REMAP'],
  __HAL_AFIO_REMAP_USART3_PARTIAL: ['GPIO_PartialRemap_USART3', 'GPIO_USART2_PARTIAL_REMAP'],
  __HAL_AFIO_REMAP_USART3_ENABLE: ['GPIO_FullRemap_USART3', 'GPIO_USART2_FULL_REMAP'],
  __HAL_AFIO_REMAP_I2C1_ENABLE: ['GPIO_Remap_I2C1', 'GPIO_I2C0_REMAP'],
  __HAL_AFIO_REMAP_SPI1_ENABLE: ['GPIO_Remap_SPI1', 'GPIO_SPI0_REMAP'],
  __HAL_AFIO_REMAP_TIM1_PARTIAL: ['GPIO_PartialRemap_TIM1', 'GPIO_TIMER0_PARTIAL_REMAP'],
  __HAL_AFIO_REMAP_TIM1_ENABLE: ['GPIO_FullRemap_TIM1', 'GPIO_TIMER0_FULL_REMAP'],
  __HAL_AFIO_REMAP_TIM2_PARTIAL_1: ['GPIO_PartialRemap1_TIM2', 'GPIO_TIMER1_PARTIAL_REMAP0'],
  __HAL_AFIO_REMAP_TIM2_PARTIAL_2: ['GPIO_PartialRemap2_TIM2', 'GPIO_TIMER1_PARTIAL_REMAP1'],
  __HAL_AFIO_REMAP_TIM2_ENABLE: ['GPIO_FullRemap_TIM2', 'GPIO_TIMER1_FULL_REMAP'],
  __HAL_AFIO_REMAP_TIM3_PARTIAL: ['GPIO_PartialRemap_TIM3', 'GPIO_TIMER2_PARTIAL_REMAP'],
  __HAL_AFIO_REMAP_TIM3_ENABLE: ['GPIO_FullRemap_TIM3', 'GPIO_TIMER2_FULL_REMAP'],
  __HAL_AFIO_REMAP_TIM4_ENABLE: ['GPIO_Remap_TIM4', 'GPIO_TIMER3_REMAP'],
  __HAL_AFIO_REMAP_CAN1_2: ['GPIO_Remap1_CAN1', 'GPIO_CAN_PARTIAL_REMAP'],
  __HAL_AFIO_REMAP_CAN1_3: ['GPIO_Remap2_CAN1', 'GPIO_CAN_FULL_REMAP'],
  __HAL_AFIO_REMAP_SWJ_NOJTAG: ['GPIO_Remap_SWJ_JTAGDisable', 'GPIO_SWJ_SWDPENABLE_REMAP'],
};

/**
 * 方言：stf1（ST F1 标准库）、stf4（ST F4 标准库）、gd（GD32F10x / F30x 固件库）
 * 每个方言提供：头文件、时钟使能、GPIO 配置、外设名字、中断名字。
 */
function dialect(kind, res) {
  const chip = res.chip;
  const isGd = kind === 'gd';
  const gdLine = isGd ? (chip.gdLine === 'F30x' ? 'f30x' : 'f10x') : null;
  const header = kind === 'stf1' ? 'stm32f10x.h' : kind === 'stf4' ? 'stm32f4xx.h' : `gd32${gdLine}.h`;
  const name = (inst) => (isGd ? gdName(inst) : inst === 'CAN' ? 'CAN1' : inst);
  const pinMacro = (pin) => (isGd ? `GPIO_PIN_${pinNum(pin)}` : `GPIO_Pin_${pinNum(pin)}`);
  // 外设在哪条总线上（ST 的名字）
  const APB2 = kind === 'stf4' ? /^(USART1|USART6|TIM1|TIM8|TIM9|TIM10|TIM11|SPI1|SPI4|SPI5|SPI6|ADC\d|SYSCFG)$/ : /^(USART1|TIM1|TIM8|TIM9|TIM10|TIM11|SPI1|ADC\d|AFIO)$/;
  function clk(inst) {
    if (isGd) return `rcu_periph_clock_enable(RCU_${name(inst)});`;
    const n = inst === 'CAN' ? 'CAN1' : inst;
    const bus = APB2.test(n) ? 'APB2' : 'APB1';
    return `RCC_${bus}PeriphClockCmd(RCC_${bus}Periph_${n}, ENABLE);`;
  }
  function gpioClk(pin) {
    if (isGd) return `rcu_periph_clock_enable(RCU_GPIO${pin[1]});`;
    if (kind === 'stf4') return `RCC_AHB1PeriphClockCmd(RCC_AHB1Periph_GPIO${pin[1]}, ENABLE);`;
    return `RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIO${pin[1]}, ENABLE);`;
  }
  const afClk = () => (isGd ? 'rcu_periph_clock_enable(RCU_AF);' : kind === 'stf1' ? 'RCC_APB2PeriphClockCmd(RCC_APB2Periph_AFIO, ENABLE);' : 'RCC_APB2PeriphClockCmd(RCC_APB2Periph_SYSCFG, ENABLE);');
  /**
   * 配一个引脚。how：out_pp / out_od / in_up / in_down / in_float / af_pp / af_od / af_in（F1 系列的复用输入，上拉）/ analog
   * F4 的复用功能要给 af 编号。返回若干行 C 代码（已缩进）。
   */
  function pinCfg(pin, how, { af, sig, speed = 'fast' } = {}) {
    const L = [`  ${gpioClk(pin)}`];
    if (isGd) {
      const mode = { out_pp: 'GPIO_MODE_OUT_PP', out_od: 'GPIO_MODE_OUT_OD', in_up: 'GPIO_MODE_IPU', in_down: 'GPIO_MODE_IPD', in_float: 'GPIO_MODE_IN_FLOATING', af_pp: 'GPIO_MODE_AF_PP', af_od: 'GPIO_MODE_AF_OD', af_in: 'GPIO_MODE_IPU', analog: 'GPIO_MODE_AIN' }[how];
      L.push(`  gpio_init(${port(pin)}, ${mode}, ${speed === 'slow' ? 'GPIO_OSPEED_2MHZ' : 'GPIO_OSPEED_50MHZ'}, ${pinMacro(pin)});${sig ? `   /* ${sig} */` : ''}`);
      return L.join('\n');
    }
    if (kind === 'stf1') {
      const mode = { out_pp: 'GPIO_Mode_Out_PP', out_od: 'GPIO_Mode_Out_OD', in_up: 'GPIO_Mode_IPU', in_down: 'GPIO_Mode_IPD', in_float: 'GPIO_Mode_IN_FLOATING', af_pp: 'GPIO_Mode_AF_PP', af_od: 'GPIO_Mode_AF_OD', af_in: 'GPIO_Mode_IPU', analog: 'GPIO_Mode_AIN' }[how];
      L.push(`  g.GPIO_Pin = ${pinMacro(pin)}; g.GPIO_Mode = ${mode}; g.GPIO_Speed = ${speed === 'slow' ? 'GPIO_Speed_2MHz' : 'GPIO_Speed_50MHz'};${sig ? `   /* ${sig} */` : ''}`, `  GPIO_Init(${port(pin)}, &g);`);
      return L.join('\n');
    }
    // stf4
    const M = { out_pp: ['GPIO_Mode_OUT', 'GPIO_OType_PP', 'GPIO_PuPd_NOPULL'], out_od: ['GPIO_Mode_OUT', 'GPIO_OType_OD', 'GPIO_PuPd_NOPULL'], in_up: ['GPIO_Mode_IN', 'GPIO_OType_PP', 'GPIO_PuPd_UP'], in_down: ['GPIO_Mode_IN', 'GPIO_OType_PP', 'GPIO_PuPd_DOWN'], in_float: ['GPIO_Mode_IN', 'GPIO_OType_PP', 'GPIO_PuPd_NOPULL'], af_pp: ['GPIO_Mode_AF', 'GPIO_OType_PP', 'GPIO_PuPd_NOPULL'], af_od: ['GPIO_Mode_AF', 'GPIO_OType_OD', 'GPIO_PuPd_UP'], af_in: ['GPIO_Mode_AF', 'GPIO_OType_PP', 'GPIO_PuPd_UP'], analog: ['GPIO_Mode_AN', 'GPIO_OType_PP', 'GPIO_PuPd_NOPULL'] }[how];
    if (af !== undefined) L.push(`  GPIO_PinAFConfig(${port(pin)}, GPIO_PinSource${pinNum(pin)}, ${af});   /* ${sig || ''}：AF${af} */`);
    L.push(`  g.GPIO_Pin = ${pinMacro(pin)}; g.GPIO_Mode = ${M[0]}; g.GPIO_OType = ${M[1]}; g.GPIO_PuPd = ${M[2]}; g.GPIO_Speed = ${speed === 'slow' ? 'GPIO_Speed_2MHz' : 'GPIO_Speed_50MHz'};`, `  GPIO_Init(${port(pin)}, &g);`);
    return L.join('\n');
  }
  const gpioDecl = isGd ? '' : '  GPIO_InitTypeDef g;\n';
  const gpioDeclInit = isGd ? '' : '  GPIO_StructInit(&g);\n';
  // F1 系列（ST / GD）的重映射
  function remap(inst) {
    const r = res.derived.af && res.derived.af[inst];
    if (kind === 'stf4' || !r || r === 'default') return '';
    const m = REMAP[r];
    if (!m) return `  /* 重映射 ${r}：标准库里没有对应常量，请按参考手册设置 AFIO */\n`;
    return isGd ? `  ${afClk()}\n  gpio_pin_remap_config(${m[1]}, ENABLE);\n` : `  ${afClk()}\n  GPIO_PinRemapConfig(${m[0]}, ENABLE);\n`;
  }
  const afNum = (pin) => (kind === 'stf4' ? (res.derived.af[pin] || {}).af : undefined);
  const nvic = (irq, pre, sub) => `  NVIC_SetPriority(${irq}, NVIC_EncodePriority(NVIC_GetPriorityGrouping(), ${pre}u, ${sub}u));\n  NVIC_EnableIRQ(${irq});`;
  return { kind, isGd, gdLine, header, name, pinMacro, clk, gpioClk, afClk, pinCfg, gpioDecl, gpioDeclInit, remap, afNum, nvic, chip };
}

/* ---------------- 系统时钟 ---------------- */
function genClock(D, res, spec) {
  const M = res.derived.clock_mhz;
  const c = spec.clock || {};
  const files = {};
  const wait = (cond, what) => `  t = ZC_CLK_TIMEOUT;\n  while (${cond}) { if (--t == 0u) return -1; }   /* ${what} */`;
  let body, params, hse;
  if (D.kind === 'stf1') {
    const src = c.pll_src || 'hse';
    hse = c.hse_hz || 8000000;
    const mul = c.pllmul || 9, ahb = c.ahb_div || 1, apb1 = c.apb1_div || 2, apb2 = c.apb2_div || 1, adc = c.adc_div || 6;
    params = { src, hse_hz: hse, pllmul: mul, ahb_div: ahb, apb1_div: apb1, apb2_div: apb2, adc_div: adc, sysclk_mhz: M.sysclk };
    const pllSrc = src === 'hsi_div2' ? 'RCC_PLLSource_HSI_Div2' : src === 'hse_div2' ? 'RCC_PLLSource_HSE_Div2' : 'RCC_PLLSource_HSE_Div1';
    body = `${src === 'hsi_div2' ? '' : `  RCC_HSEConfig(RCC_HSE_ON);
  if (RCC_WaitForHSEStartUp() != SUCCESS) return -1;   /* 外部晶振没起振：检查晶振和负载电容 */
`}  /* 先切到 HSI 并关掉 PLL：启动文件里的 SystemInit 可能已经打开了 PLL，PLL 打开时不能改倍频 */
  RCC_HSICmd(ENABLE);
  RCC_SYSCLKConfig(RCC_SYSCLKSource_HSI);
${wait('RCC_GetSYSCLKSource() != 0x00u', '等系统时钟切到 HSI')}
  RCC_PLLCmd(DISABLE);
  FLASH_PrefetchBufferCmd(FLASH_PrefetchBuffer_Enable);
  FLASH_SetLatency(FLASH_Latency_${res.derived.flash_latency});   /* ${M.sysclk} MHz：${res.derived.flash_latency} 个等待周期 */
  RCC_HCLKConfig(RCC_SYSCLK_Div${ahb});
  RCC_PCLK2Config(RCC_HCLK_Div${apb2});
  RCC_PCLK1Config(RCC_HCLK_Div${apb1});
  RCC_ADCCLKConfig(RCC_PCLK2_Div${adc});
  RCC_PLLConfig(${pllSrc}, RCC_PLLMul_${mul});
  RCC_PLLCmd(ENABLE);
${wait('RCC_GetFlagStatus(RCC_FLAG_PLLRDY) == RESET', '等 PLL 锁定')}
  RCC_SYSCLKConfig(RCC_SYSCLKSource_PLLCLK);
${wait('RCC_GetSYSCLKSource() != 0x08u', '等系统时钟切到 PLL')}`;
  } else if (D.kind === 'stf4') {
    const k = res.derived.clock;
    hse = k.hse_hz;
    params = { ...k, sysclk_mhz: M.sysclk };
    const over = D.chip.line === 'F429' && M.sysclk > 168;
    body = `  RCC_HSEConfig(RCC_HSE_ON);
  if (RCC_WaitForHSEStartUp() != SUCCESS) return -1;   /* 外部晶振没起振 */
  /* 先切到 HSI 并关掉 PLL：SystemInit 可能已经打开了 PLL */
  RCC_HSICmd(ENABLE);
  RCC_SYSCLKConfig(RCC_SYSCLKSource_HSI);
${wait('RCC_GetSYSCLKSource() != 0x00u', '等系统时钟切到 HSI')}
  RCC_PLLCmd(DISABLE);
  RCC_APB1PeriphClockCmd(RCC_APB1Periph_PWR, ENABLE);
  PWR_MainRegulatorModeConfig(${D.chip.line === 'F401' ? 'PWR_Regulator_Voltage_Scale2' : 'PWR_Regulator_Voltage_Scale1'});
  RCC_HCLKConfig(RCC_SYSCLK_Div${k.ahb_div});
  RCC_PCLK2Config(RCC_HCLK_Div${k.apb2_div});
  RCC_PCLK1Config(RCC_HCLK_Div${k.apb1_div});
  RCC_PLLConfig(RCC_PLLSource_HSE, ${k.pll_m}u, ${k.pll_n}u, ${k.pll_p}u, ${k.pll_q}u);   /* ${hse / 1e6} MHz ÷ ${k.pll_m} × ${k.pll_n} ÷ ${k.pll_p} = ${M.sysclk} MHz */
  RCC_PLLCmd(ENABLE);
${wait('RCC_GetFlagStatus(RCC_FLAG_PLLRDY) == RESET', '等 PLL 锁定')}
${over ? `  PWR_OverDriveCmd(ENABLE);   /* 168 MHz 以上要打开过驱动 */
${wait('PWR_GetFlagStatus(PWR_FLAG_ODRDY) == RESET', '等过驱动就绪')}
  PWR_OverDriveSWCmd(ENABLE);
${wait('PWR_GetFlagStatus(PWR_FLAG_ODSWRDY) == RESET', '等过驱动切换完成')}
` : ''}  FLASH_PrefetchBufferCmd(ENABLE);
  FLASH_InstructionCacheCmd(ENABLE);
  FLASH_DataCacheCmd(ENABLE);
  FLASH_SetLatency(FLASH_Latency_${res.derived.flash_latency});   /* ${res.derived.flash_latency} 个等待周期（2.7~3.6 V） */
  RCC_SYSCLKConfig(RCC_SYSCLKSource_PLLCLK);
${wait('RCC_GetSYSCLKSource() != 0x08u', '等系统时钟切到 PLL')}`;
  } else {
    const f30 = D.gdLine === 'f30x';
    const lim = res.chip.limits;
    const src = c.pll_src || 'hse';
    hse = c.hse_hz || 8000000;
    const pre = c.pll_prediv || (lim.sys === 108 ? 2 : 1);
    const mul = c.pllmul || (lim.sys === 108 ? 27 : 15);
    const ahb = c.ahb_div || 1, apb1 = c.apb1_div || 2, apb2 = c.apb2_div || 1, adc = c.adc_div || (lim.adc === 14 ? 8 : 4);
    params = { src, hse_hz: hse, prediv: pre, pllmul: mul, ahb_div: ahb, apb1_div: apb1, apb2_div: apb2, adc_div: adc, sysclk_mhz: M.sysclk };
    const hd = f30 && M.sysclk > 108;
    const pllSrc = src === 'hsi_div2' ? 'RCU_PLLSRC_IRC8M_DIV2' : f30 ? 'RCU_PLLSRC_HXTAL_IRC48M' : 'RCU_PLLSRC_HXTAL';
    body = `${src === 'hsi_div2' ? '' : `  rcu_osci_on(RCU_HXTAL);
  if (rcu_osci_stab_wait(RCU_HXTAL) != SUCCESS) return -1;   /* 外部晶振没起振 */
`}  /* 先切到内部 8 MHz 并关掉 PLL：SystemInit 可能已经打开了 PLL */
  rcu_osci_on(RCU_IRC8M);
  if (rcu_osci_stab_wait(RCU_IRC8M) != SUCCESS) return -1;
  rcu_system_clock_source_config(RCU_CKSYSSRC_IRC8M);
${wait('rcu_system_clock_source_get() != RCU_SCSS_IRC8M', '等系统时钟切到 IRC8M')}
  rcu_osci_off(RCU_PLL_CK);
${hd ? '  rcu_periph_clock_enable(RCU_PMU);\n  pmu_ldo_output_select(PMU_LDOVS_HIGH);   /* 120 MHz 要用高电压的 LDO 输出 */\n' : ''}  rcu_ahb_clock_config(RCU_AHB_CKSYS_DIV${ahb});
  rcu_apb2_clock_config(RCU_APB2_CKAHB_DIV${apb2});
  rcu_apb1_clock_config(RCU_APB1_CKAHB_DIV${apb1});
  rcu_adc_clock_config(RCU_CKADC_CKAPB2_DIV${adc});   /* ADC 时钟 ${M.adc} MHz */
${src === 'hsi_div2' ? '' : `  rcu_predv0_config(RCU_PREDV0_DIV${pre});\n`}  rcu_pll_config(${pllSrc}, RCU_PLL_MUL${mul});   /* ${src === 'hsi_div2' ? '4 MHz' : `${hse / 1e6} MHz ÷ ${pre}`} × ${mul} = ${M.sysclk} MHz */
  rcu_osci_on(RCU_PLL_CK);
  if (rcu_osci_stab_wait(RCU_PLL_CK) != SUCCESS) return -1;
${hd ? `  /* GD32F30x 超过 108 MHz 要打开高驱动模式（和官方 system_gd32f30x.c 的 120 MHz 配置一致） */
  pmu_highdriver_mode_enable();
${wait('pmu_flag_get(PMU_FLAG_HDRF) == RESET', '等高驱动就绪')}
  pmu_highdriver_switch_select(PMU_HIGHDR_SWITCH_EN);
${wait('pmu_flag_get(PMU_FLAG_HDSRF) == RESET', '等高驱动切换完成')}
` : ''}  rcu_system_clock_source_config(RCU_CKSYSSRC_PLL);
${wait('rcu_system_clock_source_get() != RCU_SCSS_PLL', '等系统时钟切到 PLL')}`;
  }
  const hseMacro = D.isGd ? 'HXTAL_VALUE' : 'HSE_VALUE';
  const needHse = !(params.src === 'hsi_div2');
  files['zc_clock.h'] = H('zc_clock.h', params, `#include "${D.header}"

#define ZC_SYSCLK_HZ ${Math.round(M.sysclk * 1e6)}u
/* 按资源计划配置系统时钟：${M.sysclk} MHz，APB1 ${M.pclk1} MHz，APB2 ${M.pclk2} MHz。返回 0 成功，-1 失败（晶振没起振或超时）。
 * 可以在 main 开头调用；也可以不调用，改用启动文件里 SystemInit 的默认配置（那样要自己保证频率和资源计划一致）。 */
int ZC_SystemClock_Config(void);
/* 检查 SystemCoreClock 是否等于资源计划里的频率：0 一致，-1 不一致（串口波特率、定时器频率都会算错） */
int ZC_SystemClock_Check(void);
`);
  files['zc_clock.c'] = `${hdr('zc_clock.c', params)}#include "${D.header}"
#include "zc_clock.h"
${needHse ? `
/* ${D.isGd ? '固件库' : '标准库'}按 ${hseMacro} 计算波特率等：要和板子上的晶振一致${D.kind === 'stf4' ? '（ST F4 标准库默认是 25 MHz，常见的 8 MHz 晶振要在编译选项里定义 HSE_VALUE=8000000）' : ''} */
/* 编译期检查（库头文件里的 ${hseMacro} 带类型转换，不能用 #if 比较）：这一行报"数组大小为负"就是 ${hseMacro} 不对，在编译选项里定义 ${hseMacro}=${hse} */
typedef char zc_check_${hseMacro.toLowerCase()}_is_${hse}[((uint32_t)(${hseMacro}) == ${hse}u) ? 1 : -1];
` : ''}
#define ZC_CLK_TIMEOUT 0x000FFFFFu

int ZC_SystemClock_Config(void)
{
  uint32_t t;
${body}
  SystemCoreClockUpdate();
  return ZC_SystemClock_Check();
}

int ZC_SystemClock_Check(void)
{
  SystemCoreClockUpdate();
  return (SystemCoreClock == ZC_SYSCLK_HZ) ? 0 : -1;
}
`;
  return { files, notes: [], init: null };
}

const H = (file, params, body) => `${hdr(file, params)}#ifndef ${guard(file)}\n#define ${guard(file)}\n\n${body}\n#endif /* ${guard(file)} */\n`;

/* ---------------- 串口：中断接收 + 环形缓冲区 ---------------- */
function genUart(D, u, res, ctx) {
  const inst = u.inst, n = inst.toLowerCase(), P = D.name(inst);
  const d = res.derived.uart[inst];
  const handler = `${P}_IRQHandler`;
  const own = !ctx.existing.has(handler);
  const pre = (u.irq && u.irq.pre) || 5, sub = (u.irq && u.irq.sub) || 0;
  const p = { inst: P, tx: u.tx, rx: u.rx, baud: d.baud };
  const files = {};
  files[`zc_${n}.h`] = H(`zc_${n}.h`, p, `#include <stdint.h>
#include "${D.header}"
#include "zc_ringbuf.h"

extern zc_ringbuf_t zc_${n}_rx;   /* 收到的字节；主循环里用 zc_rb_get / zc_rb_read 取 */

int ZC_${inst}_Init(void);   /* 返回 0 */
void ZC_${inst}_Write(const uint8_t *data, uint16_t len);   /* 阻塞发送 */
void ZC_${inst}_Print(const char *s);
${own ? '' : `void ZC_${inst}_IRQ(void);   /* 工程里已有 ${handler}：请在里面调用它 */\n`}`);
  let init, isr, put;
  if (D.isGd) {
    init = `  usart_deinit(${P});
  usart_baudrate_set(${P}, ${d.baud}u);   /* 总线 ${d.bus_hz / 1e6} MHz，实际 ${d.actual}，误差 ${d.err_pct}% */
  usart_word_length_set(${P}, USART_WL_8BIT);
  usart_stop_bit_set(${P}, USART_STB_1BIT);
  usart_parity_config(${P}, USART_PM_NONE);
  usart_hardware_flow_rts_config(${P}, USART_RTS_DISABLE);
  usart_hardware_flow_cts_config(${P}, USART_CTS_DISABLE);
  usart_receive_config(${P}, USART_RECEIVE_ENABLE);
  usart_transmit_config(${P}, USART_TRANSMIT_ENABLE);
  usart_interrupt_enable(${P}, USART_INT_RBNE);
${D.nvic(`${P}_IRQn`, pre, sub)}
  usart_enable(${P});`;
    isr = `  if (usart_flag_get(${P}, USART_FLAG_RBNE) != RESET) zc_rb_put(&zc_${n}_rx, (uint8_t)(usart_data_receive(${P}) & 0xFFu));
  else if (usart_flag_get(${P}, USART_FLAG_ORERR) != RESET || usart_flag_get(${P}, USART_FLAG_NERR) != RESET || usart_flag_get(${P}, USART_FLAG_FERR) != RESET)
    (void)usart_data_receive(${P});   /* 读状态后读数据清除错误标志，否则会一直进中断 */`;
    put = `  while (len--) {
    uint32_t t = 0x000FFFFFu;
    while (usart_flag_get(${P}, USART_FLAG_TBE) == RESET) { if (--t == 0u) return; }
    usart_data_transmit(${P}, *data++);
  }`;
  } else {
    init = `  USART_StructInit(&s);
  s.USART_BaudRate = ${d.baud}u;   /* 总线 ${d.bus_hz / 1e6} MHz，实际 ${d.actual}，误差 ${d.err_pct}% */
  s.USART_WordLength = USART_WordLength_8b;
  s.USART_StopBits = USART_StopBits_1;
  s.USART_Parity = USART_Parity_No;
  s.USART_HardwareFlowControl = USART_HardwareFlowControl_None;
  s.USART_Mode = USART_Mode_Rx | USART_Mode_Tx;
  USART_Init(${P}, &s);
  USART_ITConfig(${P}, USART_IT_RXNE, ENABLE);
${D.nvic(`${P}_IRQn`, pre, sub)}
  USART_Cmd(${P}, ENABLE);`;
    isr = `  uint16_t sr = ${P}->SR;
  if (sr & USART_SR_RXNE) zc_rb_put(&zc_${n}_rx, (uint8_t)(${P}->DR & 0xFFu));
  else if (sr & (USART_SR_ORE | USART_SR_NE | USART_SR_FE)) (void)${P}->DR;   /* 读 SR 后读 DR 清除错误标志，否则会一直进中断 */`;
    put = `  while (len--) {
    uint32_t t = 0x000FFFFFu;
    while ((${P}->SR & USART_SR_TXE) == 0u) { if (--t == 0u) return; }
    ${P}->DR = *data++;
  }`;
  }
  files[`zc_${n}.c`] = `${hdr(`zc_${n}.c`, p)}#include "${D.header}"
#include "zc_${n}.h"
#include <string.h>

zc_ringbuf_t zc_${n}_rx;

int ZC_${inst}_Init(void)
{
${D.gpioDecl}${D.isGd ? '' : '  USART_InitTypeDef s;\n'}${D.gpioDeclInit}  zc_rb_init(&zc_${n}_rx);
${D.remap(inst)}  ${D.clk(inst)}
${D.pinCfg(u.tx, 'af_pp', { af: D.afNum(u.tx), sig: inst + '_TX' })}
${D.pinCfg(u.rx, D.kind === 'stf4' ? 'af_in' : 'in_up', { af: D.afNum(u.rx), sig: inst + '_RX' })}
${init}
  return 0;
}

void ZC_${inst}_Write(const uint8_t *data, uint16_t len)
{
${put}
}

void ZC_${inst}_Print(const char *s) { ZC_${inst}_Write((const uint8_t *)s, (uint16_t)strlen(s)); }

${own ? `void ${handler}(void)` : `void ZC_${inst}_IRQ(void)`}
{
${isr}
}
`;
  const notes = [];
  if (!own) notes.push(`工程里已经有 ${handler}，没有重复定义：请在 ${handler} 里调用 ZC_${inst}_IRQ()`);
  if (u.dma_rx || u.dma_tx) notes.push(`${inst} 的 DMA 收发这一版的标准库生成器还没有，先生成了中断接收`);
  return { files, notes, ram: (u.rx_buffer || 256) + 16, init: `ZC_${inst}_Init()` };
}

/* ---------------- GPIO：输出 / 输入 / 外部中断 ---------------- */
function extiIrq(D, n) {
  if (n <= 4) return `EXTI${n}`;
  if (D.isGd) return n <= 9 ? 'EXTI5_9' : 'EXTI10_15';
  return n <= 9 ? 'EXTI9_5' : 'EXTI15_10';
}
function genGpio(D, list, ctx) {
  const outs = list.filter((x) => x.mode === 'out'), ins = list.filter((x) => x.mode === 'in'), ex = list.filter((x) => x.mode === 'exti');
  const p = { gpio: list.map((x) => ({ pin: x.pin, mode: x.mode, label: x.label || null, pull: x.pull || null, active_low: !!x.active_low, edge: x.edge || null })) };
  const nm = (x) => (x.label ? String(x.label).replace(/[^A-Za-z0-9_]/g, '_').toUpperCase() : x.pin);
  const pm = (x) => D.pinMacro(x.pin);
  const set = (x, on) => {
    const high = on !== !!x.active_low;
    return D.isGd ? `gpio_bit_${high ? 'set' : 'reset'}(${port(x.pin)}, ${pm(x)})` : `GPIO_${high ? 'SetBits' : 'ResetBits'}(${port(x.pin)}, ${pm(x)})`;
  };
  const toggle = (x) => (D.isGd ? `gpio_bit_write(${port(x.pin)}, ${pm(x)}, (gpio_output_bit_get(${port(x.pin)}, ${pm(x)}) == SET) ? RESET : SET)`
    : D.kind === 'stf4' ? `GPIO_ToggleBits(${port(x.pin)}, ${pm(x)})` : `GPIO_WriteBit(${port(x.pin)}, ${pm(x)}, (GPIO_ReadOutputDataBit(${port(x.pin)}, ${pm(x)}) == Bit_SET) ? Bit_RESET : Bit_SET)`);
  const read = (x) => (D.isGd ? `(gpio_input_bit_get(${port(x.pin)}, ${pm(x)}) == ${x.active_low ? 'RESET' : 'SET'})` : `(GPIO_ReadInputDataBit(${port(x.pin)}, ${pm(x)}) == ${x.active_low ? 'Bit_RESET' : 'Bit_SET'})`);
  const pull = (x) => (x.pull === 'down' ? 'in_down' : x.pull === 'none' ? 'in_float' : 'in_up');
  const handlers = {};
  for (const x of ex) (handlers[extiIrq(D, pinNum(x.pin)) + '_IRQHandler'] = handlers[extiIrq(D, pinNum(x.pin)) + '_IRQHandler'] || []).push(x);
  const notes = [];
  const line = (x) => (D.isGd ? `EXTI_${pinNum(x.pin)}` : `EXTI_Line${pinNum(x.pin)}`);
  const clr = (x) => (D.isGd
    ? `if (exti_interrupt_flag_get(${line(x)}) != RESET) { exti_interrupt_flag_clear(${line(x)}); ZC_${nm(x)}_OnEdge(); }`
    : `if (EXTI_GetITStatus(${line(x)}) != RESET) { EXTI_ClearITPendingBit(${line(x)}); ZC_${nm(x)}_OnEdge(); }`);
  const body = Object.entries(handlers).map(([h, gs]) => {
    const own = !ctx.existing.has(h);
    if (!own) notes.push(`工程里已经有 ${h}，请在里面调用 ZC_${h.replace('_IRQHandler', '')}_IRQ()`);
    return `${own ? `void ${h}(void)` : `void ZC_${h.replace('_IRQHandler', '')}_IRQ(void)`}\n{\n${gs.map((x) => '  ' + clr(x)).join('\n')}\n}`;
  }).join('\n\n');
  const extiCfg = (x) => {
    const edge = x.edge || 'falling';
    if (D.isGd) return `  gpio_exti_source_select(GPIO_PORT_SOURCE_GPIO${x.pin[1]}, GPIO_PIN_SOURCE_${pinNum(x.pin)});
  exti_init(${line(x)}, EXTI_INTERRUPT, ${edge === 'rising' ? 'EXTI_TRIG_RISING' : edge === 'both' ? 'EXTI_TRIG_BOTH' : 'EXTI_TRIG_FALLING'});
  exti_interrupt_flag_clear(${line(x)});`;
    return `  ${D.kind === 'stf4' ? `SYSCFG_EXTILineConfig(EXTI_PortSourceGPIO${x.pin[1]}, EXTI_PinSource${pinNum(x.pin)})` : `GPIO_EXTILineConfig(GPIO_PortSourceGPIO${x.pin[1]}, GPIO_PinSource${pinNum(x.pin)})`};
  e.EXTI_Line = ${line(x)}; e.EXTI_Mode = EXTI_Mode_Interrupt; e.EXTI_Trigger = ${edge === 'rising' ? 'EXTI_Trigger_Rising' : edge === 'both' ? 'EXTI_Trigger_Rising_Falling' : 'EXTI_Trigger_Falling'}; e.EXTI_LineCmd = ENABLE;
  EXTI_Init(&e);
  EXTI_ClearITPendingBit(${line(x)});`;
  };
  const irqs = [...new Set(ex.map((x) => extiIrq(D, pinNum(x.pin))))];
  const files = {
    'zc_gpio.h': H('zc_gpio.h', p, `#include "${D.header}"

void ZC_GPIO_Init(void);
${outs.map((x) => `#define ZC_${nm(x)}_ON()     ${set(x, true)}
#define ZC_${nm(x)}_OFF()    ${set(x, false)}
#define ZC_${nm(x)}_TOGGLE() ${toggle(x)}`).join('\n')}
${ins.concat(ex).map((x) => `#define ZC_${nm(x)}_ACTIVE() ${read(x)}`).join('\n')}
${ex.map((x) => `void ZC_${nm(x)}_OnEdge(void);   /* 外部中断回调：在中断里执行，要短；默认是空函数，可以自己重新定义 */`).join('\n')}
${Object.keys(handlers).filter((h) => ctx.existing.has(h)).map((h) => `void ZC_${h.replace('_IRQHandler', '')}_IRQ(void);`).join('\n')}
`),
    'zc_gpio.c': `${hdr('zc_gpio.c', p)}#include "${D.header}"
#include "zc_gpio.h"

void ZC_GPIO_Init(void)
{
${D.gpioDecl}${ex.length && !D.isGd ? '  EXTI_InitTypeDef e;\n' : ''}${D.gpioDeclInit}${ctx.jtagOff && D.kind !== 'stf4' ? `  ${D.afClk()}\n  ${D.isGd ? 'gpio_pin_remap_config(GPIO_SWJ_SWDPENABLE_REMAP, ENABLE)' : 'GPIO_PinRemapConfig(GPIO_Remap_SWJ_JTAGDisable, ENABLE)'};   /* 关闭 JTAG、保留 SWD：PA15 / PB3 / PB4 才能用 */\n` : ''}${outs.map((x) => `${D.pinCfg(x.pin, x.od ? 'out_od' : 'out_pp', { speed: 'slow', sig: nm(x) })}
  ZC_${nm(x)}_OFF();`).join('\n')}
${ins.map((x) => D.pinCfg(x.pin, pull(x), { sig: nm(x) })).join('\n')}
${ex.length ? `  ${D.afClk()}\n` : ''}${ex.map((x) => `${D.pinCfg(x.pin, pull(x), { sig: nm(x) })}\n${extiCfg(x)}`).join('\n')}
${irqs.map((irq) => { const x = ex.find((y) => extiIrq(D, pinNum(y.pin)) === irq); return D.nvic(`${irq}_IRQn`, (x.irq && x.irq.pre) || 6, (x.irq && x.irq.sub) || 0); }).join('\n')}
}
${ex.map((x) => `\n__attribute__((weak)) void ZC_${nm(x)}_OnEdge(void) {}`).join('')}
${body ? '\n' + body + '\n' : ''}`,
  };
  return { files, notes, init: 'ZC_GPIO_Init()' };
}

/* ---------------- 定时器：PWM / 定时中断 ---------------- */
function timIrq(D, inst) {
  const adv = /^TIM(1|8)$/.test(inst);
  if (D.isGd) {
    const g = gdName(inst);
    if (adv) return D.gdLine === 'f30x' && inst === 'TIM1' && /XD/.test(D.chip.density || '') ? 'TIMER0_UP_TIMER9' : `${g}_UP`;
    if (inst === 'TIM6') return 'TIMER5';
    return g;
  }
  if (D.kind === 'stf4') return ({ TIM1: 'TIM1_UP_TIM10', TIM8: 'TIM8_UP_TIM13', TIM6: 'TIM6_DAC', TIM9: 'TIM1_BRK_TIM9', TIM10: 'TIM1_UP_TIM10', TIM11: 'TIM1_TRG_COM_TIM11' }[inst] || inst);
  return ({ TIM1: 'TIM1_UP', TIM8: 'TIM8_UP' }[inst] || inst);
}
function genTimers(D, plan, res, ctx) {
  const files = {}, notes = [], inits = [];
  const by = {};
  for (const q of plan.peripherals) if (q.type === 'pwm' || q.type === 'timer') (by[q.timer.toUpperCase()] = by[q.timer.toUpperCase()] || []).push(q);
  for (const [inst, list] of Object.entries(by).sort()) {
    const d = res.derived.timer[inst];
    const n = inst.toLowerCase(), P = D.name(inst);
    const pwm = list.filter((x) => x.type === 'pwm').sort((a, b) => a.channel - b.channel);
    const tick = list.find((x) => x.type === 'timer');
    const adv = /^TIM(1|8)$/.test(inst);
    const irqBase = timIrq(D, inst);
    const handler = `${irqBase}_IRQHandler`, irqn = `${irqBase}_IRQn`;
    const own = !ctx.existing.has(handler);
    const p = { inst: P, freq_hz: d.freq_hz, psc: d.psc, arr: d.arr, pwm: pwm.map((x) => ({ ch: x.channel, pin: x.pin, duty_permille: x.duty_permille || 0 })), tick: !!tick };
    const pulse = (x) => Math.round((x.duty_permille || 0) * (d.arr + 1) / 1000);
    let init, duty, isr;
    if (D.isGd) {
      const ch = (c) => `TIMER_CH_${c - 1}`;
      init = `  timer_deinit(${P});
  timer_struct_para_init(&tp);
  tp.prescaler = ${d.psc}u;
  tp.alignedmode = TIMER_COUNTER_EDGE;
  tp.counterdirection = TIMER_COUNTER_UP;
  tp.period = ${d.arr}u;
  tp.clockdivision = TIMER_CKDIV_DIV1;
  tp.repetitioncounter = 0;
  timer_init(${P}, &tp);
${pwm.length ? `  timer_channel_output_struct_para_init(&oc);
  oc.outputstate = TIMER_CCX_ENABLE;
  oc.outputnstate = TIMER_CCXN_DISABLE;
  oc.ocpolarity = TIMER_OC_POLARITY_HIGH;
  oc.ocnpolarity = TIMER_OCN_POLARITY_HIGH;
  oc.ocidlestate = TIMER_OC_IDLE_STATE_LOW;
  oc.ocnidlestate = TIMER_OCN_IDLE_STATE_LOW;
${pwm.map((x) => `  timer_channel_output_config(${P}, ${ch(x.channel)}, &oc);   /* 通道 ${x.channel}（GD 编号 CH${x.channel - 1}）：${x.pin} */
  timer_channel_output_pulse_value_config(${P}, ${ch(x.channel)}, ${pulse(x)}u);
  timer_channel_output_mode_config(${P}, ${ch(x.channel)}, TIMER_OC_MODE_PWM0);
  timer_channel_output_shadow_config(${P}, ${ch(x.channel)}, TIMER_OC_SHADOW_ENABLE);`).join('\n')}
${adv ? `  timer_primary_output_config(${P}, ENABLE);   /* 高级定时器要打开主输出 */\n` : ''}` : ''}  timer_auto_reload_shadow_enable(${P});
${tick ? `  timer_interrupt_flag_clear(${P}, TIMER_INT_FLAG_UP);
  timer_interrupt_enable(${P}, TIMER_INT_UP);
${D.nvic(irqn, (tick.irq && tick.irq.pre) || 6, (tick.irq && tick.irq.sub) || 0)}
` : ''}  timer_enable(${P});`;
      duty = pwm.length ? `  switch (channel) {
${pwm.map((x) => `  case ${x.channel}u: timer_channel_output_pulse_value_config(${P}, ${ch(x.channel)}, (uint16_t)v); break;`).join('\n')}
  default: break;
  }` : '';
      isr = `  if (timer_interrupt_flag_get(${P}, TIMER_INT_FLAG_UP) != RESET) {
    timer_interrupt_flag_clear(${P}, TIMER_INT_FLAG_UP);
    ZC_${inst}_OnTick();
  }`;
    } else {
      init = `  TIM_TimeBaseStructInit(&tb);
  tb.TIM_Prescaler = ${d.psc}u;
  tb.TIM_CounterMode = TIM_CounterMode_Up;
  tb.TIM_Period = ${d.arr}u;
  tb.TIM_ClockDivision = TIM_CKD_DIV1;
  tb.TIM_RepetitionCounter = 0;
  TIM_TimeBaseInit(${P}, &tb);
${pwm.length ? `  TIM_OCStructInit(&oc);
  oc.TIM_OCMode = TIM_OCMode_PWM1;
  oc.TIM_OutputState = TIM_OutputState_Enable;
  oc.TIM_OCPolarity = TIM_OCPolarity_High;
${pwm.map((x) => `  oc.TIM_Pulse = ${pulse(x)}u;
  TIM_OC${x.channel}Init(${P}, &oc);   /* 通道 ${x.channel}：${x.pin} */
  TIM_OC${x.channel}PreloadConfig(${P}, TIM_OCPreload_Enable);`).join('\n')}
${adv ? `  TIM_CtrlPWMOutputs(${P}, ENABLE);   /* 高级定时器要打开主输出 */\n` : ''}` : ''}  TIM_ARRPreloadConfig(${P}, ENABLE);
${tick ? `  TIM_ClearITPendingBit(${P}, TIM_IT_Update);
  TIM_ITConfig(${P}, TIM_IT_Update, ENABLE);
${D.nvic(irqn, (tick.irq && tick.irq.pre) || 6, (tick.irq && tick.irq.sub) || 0)}
` : ''}  TIM_Cmd(${P}, ENABLE);`;
      duty = pwm.length ? `  switch (channel) {
${pwm.map((x) => `  case ${x.channel}u: TIM_SetCompare${x.channel}(${P}, v); break;`).join('\n')}
  default: break;
  }` : '';
      isr = `  if (TIM_GetITStatus(${P}, TIM_IT_Update) != RESET) {
    TIM_ClearITPendingBit(${P}, TIM_IT_Update);
    ZC_${inst}_OnTick();
  }`;
    }
    files[`zc_${n}.h`] = H(`zc_${n}.h`, p, `#include <stdint.h>
#include "${D.header}"

#define ZC_${inst}_ARR ${d.arr}u   /* ${d.clock_hz / 1e6} MHz / (${d.psc} + 1) / (${d.arr} + 1) = ${d.actual_hz} Hz */

int ZC_${inst}_Init(void);   /* 返回 0 */
${pwm.length ? `void ZC_${inst}_SetDuty(uint32_t channel, uint16_t permille);   /* channel：${pwm.map((x) => x.channel).join(' / ')}（按 ST 的 1~4 编号），permille：0~1000（千分比） */\n` : ''}${tick ? `void ZC_${inst}_OnTick(void);   /* 每 ${+(1000 / d.freq_hz).toFixed(6)} ms 调用一次（中断里执行，要短） */\n` : ''}${tick && !own ? `void ZC_${inst}_IRQ(void);   /* 工程里已有 ${handler}：请在里面调用它 */\n` : ''}`);
    files[`zc_${n}.c`] = `${hdr(`zc_${n}.c`, p)}#include "${D.header}"
#include "zc_${n}.h"

int ZC_${inst}_Init(void)
{
${D.isGd ? `  timer_parameter_struct tp;\n${pwm.length ? '  timer_oc_parameter_struct oc;\n' : ''}` : `${pwm.length ? '  GPIO_InitTypeDef g;\n  TIM_OCInitTypeDef oc;\n' : ''}  TIM_TimeBaseInitTypeDef tb;\n${pwm.length ? '  GPIO_StructInit(&g);\n' : ''}`}${pwm.length ? D.remap(inst) : ''}  ${D.clk(inst)}
${pwm.map((x) => D.pinCfg(x.pin, 'af_pp', { af: D.afNum(x.pin), sig: `${inst}_CH${x.channel}` })).join('\n')}${pwm.length ? '\n' : ''}${init}
  return 0;
}
${pwm.length ? `
void ZC_${inst}_SetDuty(uint32_t channel, uint16_t permille)
{
  uint32_t v;
  if (permille > 1000u) permille = 1000u;
  v = (uint32_t)((uint64_t)permille * (ZC_${inst}_ARR + 1u) / 1000u);
${duty}
}
` : ''}${tick ? `
__attribute__((weak)) void ZC_${inst}_OnTick(void) {}

${own ? `void ${handler}(void)` : `void ZC_${inst}_IRQ(void)`}
{
${isr}
}
` : ''}`;
    if (tick && !own) notes.push(`工程里已经有 ${handler}，请在里面调用 ZC_${inst}_IRQ()`);
    if (tick && /_TIM\d|_DAC/.test(irqBase)) notes.push(`${inst} 的中断和别的外设共用 ${handler}：同一工程里别的定时器 / DAC 也用这个中断时，要在同一个处理函数里分别判断`);
    inits.push(`ZC_${inst}_Init()`);
  }
  return { files, notes, inits };
}

/* ---------------- I2C：初始化 + 寄存器读写（阻塞，带超时） ---------------- */
function genI2c(D, c, res) {
  const inst = c.inst.toUpperCase(), n = inst.toLowerCase(), P = D.name(inst);
  const sp = res.derived.i2c[inst].speed_hz;
  const p = { inst: P, scl: c.scl, sda: c.sda, speed_hz: sp };
  let init, xfer;
  if (D.isGd) {
    init = `  i2c_deinit(${P});
  i2c_clock_config(${P}, ${sp}u, I2C_DTCY_2);
  i2c_mode_addr_config(${P}, I2C_I2CMODE_ENABLE, I2C_ADDFORMAT_7BITS, 0u);
  i2c_enable(${P});
  i2c_ack_config(${P}, I2C_ACK_ENABLE);`;
    xfer = `static int wf(i2c_flag_enum f)
{
  uint32_t t = ZC_I2C_TIMEOUT;
  while (i2c_flag_get(${P}, f) == RESET) { if (--t == 0u) return -1; }
  return 0;
}

static int start_addr(uint8_t addr7, uint32_t dir)
{
  i2c_start_on_bus(${P});
  if (wf(I2C_FLAG_SBSEND)) return -1;
  i2c_master_addressing(${P}, (uint32_t)addr7 << 1, dir);
  return 0;
}

static int fail(void) { i2c_stop_on_bus(${P}); i2c_ack_config(${P}, I2C_ACK_ENABLE); return -1; }

static int idle(void)
{
  uint32_t t = ZC_I2C_TIMEOUT;
  while (i2c_flag_get(${P}, I2C_FLAG_I2CBSY) != RESET) { if (--t == 0u) return -1; }
  return 0;
}

static int send_reg(uint8_t addr7, uint8_t reg)
{
  if (start_addr(addr7, I2C_TRANSMITTER)) return -1;
  if (wf(I2C_FLAG_ADDSEND)) return -1;   /* 没有应答：地址错了或者设备没接 */
  i2c_flag_clear(${P}, I2C_FLAG_ADDSEND);
  if (wf(I2C_FLAG_TBE)) return -1;
  i2c_data_transmit(${P}, reg);
  return wf(I2C_FLAG_BTC);
}

int ZC_${inst}_WriteReg(uint8_t addr7, uint8_t reg, const uint8_t *data, uint16_t len)
{
  if (idle()) return -1;
  if (send_reg(addr7, reg)) return fail();
  while (len--) {
    i2c_data_transmit(${P}, *data++);
    if (wf(I2C_FLAG_BTC)) return fail();
  }
  i2c_stop_on_bus(${P});
  return 0;
}

int ZC_${inst}_ReadReg(uint8_t addr7, uint8_t reg, uint8_t *buf, uint16_t len)
{
  if (len == 0u) return 0;
  if (idle()) return -1;
  if (send_reg(addr7, reg)) return fail();
  if (start_addr(addr7, I2C_RECEIVER)) return fail();
  if (len == 1u) i2c_ack_config(${P}, I2C_ACK_DISABLE);   /* 只读 1 个字节：清 ADDSEND 之前就要关应答 */
  if (wf(I2C_FLAG_ADDSEND)) return fail();
  i2c_flag_clear(${P}, I2C_FLAG_ADDSEND);
  if (len == 1u) i2c_stop_on_bus(${P});
  while (len) {
    if (len == 1u) { i2c_ack_config(${P}, I2C_ACK_DISABLE); i2c_stop_on_bus(${P}); }   /* 最后一个字节回 NACK 并发停止位 */
    if (wf(I2C_FLAG_RBNE)) return fail();
    *buf++ = i2c_data_receive(${P});
    len--;
  }
  i2c_ack_config(${P}, I2C_ACK_ENABLE);
  return 0;
}`;
  } else {
    init = `  I2C_DeInit(${P});
  I2C_StructInit(&i);
  i.I2C_ClockSpeed = ${sp}u;
  i.I2C_Mode = I2C_Mode_I2C;
  i.I2C_DutyCycle = I2C_DutyCycle_2;
  i.I2C_OwnAddress1 = 0;
  i.I2C_Ack = I2C_Ack_Enable;
  i.I2C_AcknowledgedAddress = I2C_AcknowledgedAddress_7bit;
  I2C_Init(${P}, &i);
  I2C_Cmd(${P}, ENABLE);`;
    xfer = `static int ev(uint32_t e)
{
  uint32_t t = ZC_I2C_TIMEOUT;
  while (I2C_CheckEvent(${P}, e) != SUCCESS) { if (--t == 0u) return -1; }
  return 0;
}

static int fail(void) { I2C_GenerateSTOP(${P}, ENABLE); I2C_AcknowledgeConfig(${P}, ENABLE); return -1; }

static int idle(void)
{
  uint32_t t = ZC_I2C_TIMEOUT;
  while (I2C_GetFlagStatus(${P}, I2C_FLAG_BUSY) != RESET) { if (--t == 0u) return -1; }
  return 0;
}

static int send_reg(uint8_t addr7, uint8_t reg)
{
  I2C_GenerateSTART(${P}, ENABLE);
  if (ev(I2C_EVENT_MASTER_MODE_SELECT)) return -1;
  I2C_Send7bitAddress(${P}, (uint8_t)(addr7 << 1), I2C_Direction_Transmitter);
  if (ev(I2C_EVENT_MASTER_TRANSMITTER_MODE_SELECTED)) return -1;   /* 没有应答：地址错了或者设备没接 */
  I2C_SendData(${P}, reg);
  return ev(I2C_EVENT_MASTER_BYTE_TRANSMITTED);
}

int ZC_${inst}_WriteReg(uint8_t addr7, uint8_t reg, const uint8_t *data, uint16_t len)
{
  if (idle()) return -1;
  if (send_reg(addr7, reg)) return fail();
  while (len--) {
    I2C_SendData(${P}, *data++);
    if (ev(I2C_EVENT_MASTER_BYTE_TRANSMITTED)) return fail();
  }
  I2C_GenerateSTOP(${P}, ENABLE);
  return 0;
}

int ZC_${inst}_ReadReg(uint8_t addr7, uint8_t reg, uint8_t *buf, uint16_t len)
{
  if (len == 0u) return 0;
  if (idle()) return -1;
  if (send_reg(addr7, reg)) return fail();
  I2C_GenerateSTART(${P}, ENABLE);   /* 重复起始 */
  if (ev(I2C_EVENT_MASTER_MODE_SELECT)) return fail();
  if (len == 1u) I2C_AcknowledgeConfig(${P}, DISABLE);   /* 只读 1 个字节：清 ADDR 之前就要关应答 */
  I2C_Send7bitAddress(${P}, (uint8_t)(addr7 << 1), I2C_Direction_Receiver);
  if (ev(I2C_EVENT_MASTER_RECEIVER_MODE_SELECTED)) return fail();
  if (len == 1u) I2C_GenerateSTOP(${P}, ENABLE);
  while (len) {
    if (len == 1u) { I2C_AcknowledgeConfig(${P}, DISABLE); I2C_GenerateSTOP(${P}, ENABLE); }   /* 最后一个字节回 NACK 并发停止位 */
    if (ev(I2C_EVENT_MASTER_BYTE_RECEIVED)) return fail();
    *buf++ = I2C_ReceiveData(${P});
    len--;
  }
  I2C_AcknowledgeConfig(${P}, ENABLE);
  return 0;
}`;
  }
  const files = {
    [`zc_${n}.h`]: H(`zc_${n}.h`, p, `#include <stdint.h>
#include "${D.header}"

int ZC_${inst}_Init(void);   /* 返回 0 */
/* 读写设备寄存器（addr7 是 7 位地址，不用左移）。返回 0 成功，-1 失败（没有应答、总线忙或超时）。
 * 阻塞执行；读多个字节时，读的过程中不要被长时间的高优先级中断打断（最后一个字节的 NACK 要及时设置） */
int ZC_${inst}_WriteReg(uint8_t addr7, uint8_t reg, const uint8_t *data, uint16_t len);
int ZC_${inst}_ReadReg(uint8_t addr7, uint8_t reg, uint8_t *buf, uint16_t len);
`),
    [`zc_${n}.c`]: `${hdr(`zc_${n}.c`, p)}#include "${D.header}"
#include "zc_${n}.h"

#define ZC_I2C_TIMEOUT 0x0000FFFFu

int ZC_${inst}_Init(void)
{
${D.gpioDecl}${D.isGd ? '' : '  I2C_InitTypeDef i;\n'}${D.gpioDeclInit}${D.remap(inst)}${D.pinCfg(c.scl, 'af_od', { af: D.afNum(c.scl), sig: inst + '_SCL' })}
${D.pinCfg(c.sda, 'af_od', { af: D.afNum(c.sda), sig: inst + '_SDA' })}
  ${D.clk(inst)}
${init}
  return 0;
}

${xfer}
`,
  };
  return { files, notes: [`${inst} 的 SCL / SDA 要外接 4.7 kΩ 上拉`], init: `ZC_${inst}_Init()`, ram: 0 };
}

/* ---------------- SPI：主机，初始化 + 收发 ---------------- */
function genSpi(D, s, res) {
  const inst = s.inst.toUpperCase(), n = inst.toLowerCase(), P = D.name(inst);
  const d = res.derived.spi[inst];
  const p = { inst: P, sck: s.sck, miso: s.miso || null, mosi: s.mosi || null, nss: s.nss || null, speed_hz: s.speed_hz || 1000000, mode: s.mode || 0 };
  const mode = p.mode & 3;
  const cs = s.nss && !s.nss_hw;
  let init, xfer, csMacros = '';
  if (D.isGd) {
    init = `  spi_i2s_deinit(${P});
  spi_struct_para_init(&sp);
  sp.trans_mode = SPI_TRANSMODE_FULLDUPLEX;
  sp.device_mode = SPI_MASTER;
  sp.frame_size = SPI_FRAMESIZE_8BIT;
  sp.clock_polarity_phase = SPI_CK_PL_${mode & 2 ? 'HIGH' : 'LOW'}_PH_${mode & 1 ? '2' : '1'}EDGE;   /* 模式 ${mode} */
  sp.nss = SPI_NSS_SOFT;
  sp.prescale = SPI_PSC_${d.prescaler};   /* ${d.bus_hz / 1e6} MHz / ${d.prescaler} = ${d.actual_hz / 1e6} MHz */
  sp.endian = SPI_ENDIAN_MSB;
  spi_init(${P}, &sp);
  spi_enable(${P});`;
    xfer = `    while (spi_i2s_flag_get(${P}, SPI_FLAG_TBE) == RESET) { if (--t == 0u) return -1; }
    spi_i2s_data_transmit(${P}, tx ? tx[i] : 0xFFu);
    t = ZC_SPI_TIMEOUT;
    while (spi_i2s_flag_get(${P}, SPI_FLAG_RBNE) == RESET) { if (--t == 0u) return -1; }
    b = (uint8_t)spi_i2s_data_receive(${P});`;
    if (cs) csMacros = `#define ZC_${inst}_CS_LOW()  gpio_bit_reset(${port(s.nss)}, GPIO_PIN_${pinNum(s.nss)})\n#define ZC_${inst}_CS_HIGH() gpio_bit_set(${port(s.nss)}, GPIO_PIN_${pinNum(s.nss)})\n`;
  } else {
    init = `  SPI_I2S_DeInit(${P});
  SPI_StructInit(&sp);
  sp.SPI_Direction = SPI_Direction_2Lines_FullDuplex;
  sp.SPI_Mode = SPI_Mode_Master;
  sp.SPI_DataSize = SPI_DataSize_8b;
  sp.SPI_CPOL = ${mode & 2 ? 'SPI_CPOL_High' : 'SPI_CPOL_Low'};
  sp.SPI_CPHA = ${mode & 1 ? 'SPI_CPHA_2Edge' : 'SPI_CPHA_1Edge'};   /* 模式 ${mode} */
  sp.SPI_NSS = SPI_NSS_Soft;
  sp.SPI_BaudRatePrescaler = SPI_BaudRatePrescaler_${d.prescaler};   /* ${d.bus_hz / 1e6} MHz / ${d.prescaler} = ${d.actual_hz / 1e6} MHz */
  sp.SPI_FirstBit = SPI_FirstBit_MSB;
  sp.SPI_CRCPolynomial = 7;
  SPI_Init(${P}, &sp);
  SPI_Cmd(${P}, ENABLE);`;
    xfer = `    while (SPI_I2S_GetFlagStatus(${P}, SPI_I2S_FLAG_TXE) == RESET) { if (--t == 0u) return -1; }
    SPI_I2S_SendData(${P}, tx ? tx[i] : 0xFFu);
    t = ZC_SPI_TIMEOUT;
    while (SPI_I2S_GetFlagStatus(${P}, SPI_I2S_FLAG_RXNE) == RESET) { if (--t == 0u) return -1; }
    b = (uint8_t)SPI_I2S_ReceiveData(${P});`;
    if (cs) csMacros = `#define ZC_${inst}_CS_LOW()  GPIO_ResetBits(${port(s.nss)}, GPIO_Pin_${pinNum(s.nss)})\n#define ZC_${inst}_CS_HIGH() GPIO_SetBits(${port(s.nss)}, GPIO_Pin_${pinNum(s.nss)})\n`;
  }
  const files = {
    [`zc_${n}.h`]: H(`zc_${n}.h`, p, `#include <stdint.h>
#include "${D.header}"

int ZC_${inst}_Init(void);   /* 返回 0 */
${csMacros}/* 全双工收发 len 个字节：tx 为 NULL 时发 0xFF，rx 为 NULL 时丢掉收到的数据。返回 0 成功，-1 超时 */
int ZC_${inst}_Transfer(const uint8_t *tx, uint8_t *rx, uint16_t len);
`),
    [`zc_${n}.c`]: `${hdr(`zc_${n}.c`, p)}#include "${D.header}"
#include "zc_${n}.h"
#include <stddef.h>

#define ZC_SPI_TIMEOUT 0x0000FFFFu

int ZC_${inst}_Init(void)
{
${D.gpioDecl}${D.isGd ? '  spi_parameter_struct sp;\n' : '  SPI_InitTypeDef sp;\n'}${D.gpioDeclInit}${D.remap(inst)}  ${D.clk(inst)}
${D.pinCfg(s.sck, 'af_pp', { af: D.afNum(s.sck), sig: inst + '_SCK' })}
${s.mosi ? D.pinCfg(s.mosi, 'af_pp', { af: D.afNum(s.mosi), sig: inst + '_MOSI' }) + '\n' : ''}${s.miso ? D.pinCfg(s.miso, D.kind === 'stf4' ? 'af_in' : 'in_up', { af: D.afNum(s.miso), sig: inst + '_MISO' }) + '\n' : ''}${cs ? `${D.pinCfg(s.nss, 'out_pp', { sig: inst + ' 片选（软件控制）' })}\n  ZC_${inst}_CS_HIGH();\n` : ''}${init}
  return 0;
}

int ZC_${inst}_Transfer(const uint8_t *tx, uint8_t *rx, uint16_t len)
{
  uint16_t i;
  for (i = 0; i < len; i++) {
    uint32_t t = ZC_SPI_TIMEOUT;
    uint8_t b;
${xfer}
    if (rx != NULL) rx[i] = b;
  }
  return 0;
}
`,
  };
  return { files, notes: [], init: `ZC_${inst}_Init()`, ram: 0 };
}

/* ---------------- ADC：逐个通道轮询读 ---------------- */
function genAdc(D, a, res) {
  const inst = (a.inst || 'ADC1').toUpperCase(), n = inst.toLowerCase(), P = D.name(inst);
  const d = res.derived.adc[inst];
  const pins = a.pins.map((x) => String(x).toUpperCase());
  const p = { inst: P, pins, channels: d.channels };
  let init, read;
  if (D.isGd) {
    init = `  adc_deinit(${P});
  adc_mode_config(ADC_MODE_FREE);
  adc_special_function_config(${P}, ADC_SCAN_MODE, DISABLE);
  adc_special_function_config(${P}, ADC_CONTINUOUS_MODE, DISABLE);
  adc_data_alignment_config(${P}, ADC_DATAALIGN_RIGHT);
  adc_channel_length_config(${P}, ADC_REGULAR_CHANNEL, 1u);
  adc_external_trigger_source_config(${P}, ADC_REGULAR_CHANNEL, ADC0_1_2_EXTTRIG_REGULAR_NONE);
  adc_external_trigger_config(${P}, ADC_REGULAR_CHANNEL, ENABLE);
  adc_enable(${P});
  for (t = 0; t < 0x4000u; t++) { __NOP(); }   /* 上电后等一会儿再校准（官方例程等 1 ms） */
  adc_calibration_enable(${P});`;
    read = `  adc_regular_channel_config(${P}, 0u, s_ch[idx], ADC_SAMPLETIME_239POINT5);
  adc_flag_clear(${P}, ADC_FLAG_EOC);
  adc_software_trigger_enable(${P}, ADC_REGULAR_CHANNEL);
  while (adc_flag_get(${P}, ADC_FLAG_EOC) == RESET) { if (--t == 0u) return 0xFFFFu; }
  adc_flag_clear(${P}, ADC_FLAG_EOC);
  return adc_regular_data_read(${P});`;
  } else if (D.kind === 'stf1') {
    init = `  ADC_DeInit(${P});
  ADC_StructInit(&ai);
  ai.ADC_Mode = ADC_Mode_Independent;
  ai.ADC_ScanConvMode = DISABLE;
  ai.ADC_ContinuousConvMode = DISABLE;
  ai.ADC_ExternalTrigConv = ADC_ExternalTrigConv_None;
  ai.ADC_DataAlign = ADC_DataAlign_Right;
  ai.ADC_NbrOfChannel = 1;
  ADC_Init(${P}, &ai);
  ADC_Cmd(${P}, ENABLE);
  ADC_ResetCalibration(${P});   /* 上电校准，提高精度 */
  t = 0x000FFFFFu;
  while (ADC_GetResetCalibrationStatus(${P}) == SET) { if (--t == 0u) return -1; }
  ADC_StartCalibration(${P});
  t = 0x000FFFFFu;
  while (ADC_GetCalibrationStatus(${P}) == SET) { if (--t == 0u) return -1; }`;
    read = `  ADC_RegularChannelConfig(${P}, s_ch[idx], 1, ADC_SampleTime_239Cycles5);
  ADC_ClearFlag(${P}, ADC_FLAG_EOC);
  ADC_SoftwareStartConvCmd(${P}, ENABLE);
  while (ADC_GetFlagStatus(${P}, ADC_FLAG_EOC) == RESET) { if (--t == 0u) return 0xFFFFu; }
  return ADC_GetConversionValue(${P});`;
  } else {
    init = `  ADC_DeInit();
  ADC_CommonStructInit(&ci);
  ci.ADC_Mode = ADC_Mode_Independent;
  ci.ADC_Prescaler = ADC_Prescaler_Div${d.prescaler};   /* ADC 时钟 ${d.adc_clock_mhz} MHz */
  ci.ADC_DMAAccessMode = ADC_DMAAccessMode_Disabled;
  ci.ADC_TwoSamplingDelay = ADC_TwoSamplingDelay_5Cycles;
  ADC_CommonInit(&ci);
  ADC_StructInit(&ai);
  ai.ADC_Resolution = ADC_Resolution_12b;
  ai.ADC_ScanConvMode = DISABLE;
  ai.ADC_ContinuousConvMode = DISABLE;
  ai.ADC_ExternalTrigConvEdge = ADC_ExternalTrigConvEdge_None;
  ai.ADC_DataAlign = ADC_DataAlign_Right;
  ai.ADC_NbrOfConversion = 1;
  ADC_Init(${P}, &ai);
  ADC_Cmd(${P}, ENABLE);
  (void)t;`;
    read = `  ADC_RegularChannelConfig(${P}, s_ch[idx], 1, ADC_SampleTime_84Cycles);
  ADC_ClearFlag(${P}, ADC_FLAG_EOC);
  ADC_SoftwareStartConv(${P});
  while (ADC_GetFlagStatus(${P}, ADC_FLAG_EOC) == RESET) { if (--t == 0u) return 0xFFFFu; }
  return ADC_GetConversionValue(${P});`;
  }
  const chMacro = (c) => (D.isGd ? `ADC_CHANNEL_${c}` : `ADC_Channel_${c}`);
  const files = {
    [`zc_${n}.h`]: H(`zc_${n}.h`, p, `#include <stdint.h>
#include "${D.header}"

#define ZC_${inst}_NCH ${d.channels.length}u
int ZC_${inst}_Init(void);   /* 返回 0 成功，-1 校准超时 */
/* 读第 idx 个通道（按资源计划里的顺序：${pins.join('、')}），返回 12 位原始值（0~4095）；失败返回 0xFFFF */
uint16_t ZC_${inst}_Read(uint8_t idx);
uint32_t ZC_${inst}_ToMillivolt(uint16_t raw);   /* 按 VDDA = 3300 mV 换算 */
`),
    [`zc_${n}.c`]: `${hdr(`zc_${n}.c`, p)}#include "${D.header}"
#include "zc_${n}.h"

static const uint8_t s_ch[ZC_${inst}_NCH] = { ${d.channels.map(chMacro).join(', ')} };

int ZC_${inst}_Init(void)
{
${D.gpioDecl}${D.isGd ? '' : D.kind === 'stf4' ? '  ADC_InitTypeDef ai;\n  ADC_CommonInitTypeDef ci;\n' : '  ADC_InitTypeDef ai;\n'}  uint32_t t;
${D.gpioDeclInit}${pins.map((x) => D.pinCfg(x, 'analog', { sig: 'ADC 输入' })).join('\n')}
${D.kind === 'stf1' ? `  RCC_ADCCLKConfig(RCC_PCLK2_Div${[2, 4, 6, 8].find((v) => res.derived.clock_mhz.pclk2 / v <= 14) || 8});   /* ADC 时钟不能超过 14 MHz */\n` : ''}  ${D.clk(inst)}
${init}
  return 0;
}

uint16_t ZC_${inst}_Read(uint8_t idx)
{
  uint32_t t = 0x000FFFFFu;
  if (idx >= ZC_${inst}_NCH) return 0xFFFFu;
${read}
}

uint32_t ZC_${inst}_ToMillivolt(uint16_t raw) { return (uint32_t)raw * 3300u / 4095u; }
`,
  };
  const notes = a.dma ? [`${inst} 的 DMA 扫描这一版的标准库生成器还没有，生成的是逐个通道轮询读`] : [];
  return { files, notes, init: `ZC_${inst}_Init()`, ram: 0 };
}

/**
 * 入口。kind：stf1 / stf4 / gd。res 是已经通过的资源检查结果。
 */
function generate(kind, spec, res, { existing, ringbuf, jtagOff } = {}) {
  const D = dialect(kind, res);
  const per = spec.peripherals || [];
  const mods = spec.modules || {};
  const ctx = { existing: existing || new Set(), jtagOff: !!jtagOff };
  const files = {}, notes = [], warnings = [], inits = [];
  let ram = 0;
  const add = (r) => { Object.assign(files, r.files); notes.push(...(r.notes || [])); warnings.push(...(r.warnings || [])); if (r.init) inits.push(r.init); if (r.inits) inits.push(...r.inits); ram += r.ram || 0; };
  add(genClock(D, res, spec));
  const uarts = per.filter((p) => p.type === 'uart');
  if (uarts.length) Object.assign(files, ringbuf({ size: (mods.ringbuf && mods.ringbuf.size) || 256 }));
  for (const u of uarts.sort((a, b) => a.inst.localeCompare(b.inst))) add(genUart(D, { ...u, inst: u.inst.toUpperCase(), tx: u.tx.toUpperCase(), rx: u.rx.toUpperCase() }, res, ctx));
  const gp = per.filter((p) => p.type === 'gpio').map((g) => ({ ...g, pin: g.pin.toUpperCase() }));
  if (gp.length || ctx.jtagOff) add(genGpio(D, gp, ctx));
  if (per.some((p) => p.type === 'pwm' || p.type === 'timer')) add(genTimers(D, { peripherals: per.map((p) => (p.pin ? { ...p, pin: p.pin.toUpperCase() } : p)) }, res, ctx));
  const adc = per.find((p) => p.type === 'adc');
  if (adc) add(genAdc(D, adc, res));
  for (const c of per.filter((p) => p.type === 'i2c')) add(genI2c(D, { ...c, scl: c.scl.toUpperCase(), sda: c.sda.toUpperCase() }, res));
  for (const s of per.filter((p) => p.type === 'spi')) add(genSpi(D, { ...s, sck: s.sck.toUpperCase(), mosi: s.mosi && s.mosi.toUpperCase(), miso: s.miso && s.miso.toUpperCase(), nss: s.nss && s.nss.toUpperCase() }, res));
  for (const c of per.filter((p) => p.type === 'can')) {
    const r = CAN.generate({ dialect: kind === 'gd' ? 'gd' : 'spl', family: kind === 'stf4' ? 'f4' : 'f1', can: c, res, existing: ctx.existing, header: D.header, D });
    if (!r.ok) return { ok: false, error: r.error, resource: res };
    add(r);
  }
  for (const p of per.filter((x) => x.type === 'usb')) warnings.push(`${p.type.toUpperCase()} 目前只做资源检查，没有代码生成器，需要按手册或原厂例程编写`);
  const incs = Object.keys(files).filter((f) => f.endsWith('.h') && !/^zc_(ringbuf|clock)/.test(f) && f !== 'zc_board.h').sort();
  files['zc_board.h'] = H('zc_board.h', { inits }, `#include "${D.header}"
#include "zc_clock.h"
${incs.map((f) => `#include "${f}"`).join('\n')}

/* 按资源计划初始化所有外设；在 ZC_SystemClock_Config() 之后调用。返回 0 表示全部成功 */
int ZC_Board_Init(void);
`);
  files['zc_board.c'] = `${hdr('zc_board.c', { inits })}#include "${D.header}"
#include "zc_board.h"

int ZC_Board_Init(void)
{
${inits.map((i) => (i === 'ZC_GPIO_Init()' ? `  ${i};` : `  if (${i} != 0) return -1;`)).join('\n')}
  return 0;
}
`;
  const out = {};
  for (const k of Object.keys(files).sort()) out[`${OUT_DIR}/${k}`] = files[k];
  const libName = kind === 'stf1' ? 'ST 标准库 STM32F10x_StdPeriph_Lib V3.5' : kind === 'stf4' ? 'ST 标准库 STM32F4xx_DSP_StdPeriph_Lib V1.8' : `GD32${D.gdLine === 'f30x' ? 'F30x' : 'F10x'} 固件库`;
  notes.push(`生成的是 ${libName} 的代码：工程里要有对应的库文件，并在编译选项里定义 ${kind === 'gd' ? `${gdDensity(res.chip)}` : kind === 'stf1' ? `USE_STDPERIPH_DRIVER 和 ${stf1Density(res.chip)}` : `USE_STDPERIPH_DRIVER、${stf4Define(res.chip)} 和 HSE_VALUE=${res.derived.clock.hse_hz}`}`);
  if (kind === 'gd' && D.gdLine === 'f10x') notes.push('GD32F10x 固件库的 gd32f10x_libopt.h 包含了 gd32f10x_enet.h，用 GCC -Wall 编译会报两个"declared static but never defined"警告，是库本身的问题；非互联型（C8 / CB / RC 等）没有以太网，可以在 gd32f10x_libopt.h 里去掉这一行');
  if (kind === 'gd') notes.push('GD32 的外设从 0 编号：资源计划里的 USART1 / TIM3 / I2C1 / SPI2 / ADC1 / CAN 对应 GD 的 USART0 / TIMER2 / I2C0 / SPI1 / ADC0 / CAN0；PWM 通道 1~4 对应 GD 的 CH0~CH3');
  return {
    ok: true, files: out, resource: res, notes: [...new Set(notes)], warnings, sha: crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex').slice(0, 16),
    board_init: 'ZC_SystemClock_Config(); ZC_Board_Init();', lib: kind,
    usage: `main.c 里 #include "zc_board.h"，开头调用 ZC_SystemClock_Config() 和 ZC_Board_Init()（两个都返回 0 表示成功）。`,
  };
}

function stf1Density(chip) { return chip.flashKB > 128 ? 'STM32F10X_HD' : chip.flashKB > 32 ? 'STM32F10X_MD' : 'STM32F10X_LD'; }
function gdDensity(chip) {
  if (chip.gdLine === 'F30x') return chip.flashKB > 512 ? 'GD32F30X_XD' : 'GD32F30X_HD';
  return chip.flashKB > 512 ? 'GD32F10X_XD' : chip.flashKB > 128 ? 'GD32F10X_HD' : 'GD32F10X_MD';
}
function stf4Define(chip) { return ({ F401: 'STM32F401xx', F411: 'STM32F411xE', F407: 'STM32F40_41xxx', F429: 'STM32F429_439xx' }[chip.line]) || 'STM32F40_41xxx'; }

module.exports = { generate, gdName, gdDensity, stf1Density, stf4Define, REMAP, GEN };
