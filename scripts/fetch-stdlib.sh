#!/bin/bash
# 1.30.0：准备标准库生成器 / GD32 生成器的真编译测试用的库（只用于测试，不放进产品）。
# 用法：bash scripts/fetch-stdlib.sh [目录，默认 /tmp/stdlib]；测试时用 ZC_STDLIB 指向这个目录。
# 来源（GitHub 上的公开副本）：
#   ST F1 标准库 V3.5.0：shenyiqun/STM32F10x_StdPeriph_Lib_V3.5.0
#   ST F4 标准库 V1.8.0：kex2017/STM32F4xx_DSP_StdPeriph_Lib_V1.8.0（仓库里是 ST 官方 zip）
#   GD32F10x / F30x 固件库、启动文件：CommunityGD32Cores/gd32-pio-spl-package
#   GD32F10x 官方例程（对照用）：GigaDevice-GD32-MCU/GD32F10x_Firmware_Library
# 许可：ST 标准库是 MCD-ST Liberty SW License，GD32 固件库是 GigaDevice SLA（只能用于 GD32 芯片）。
# 生成的代码不包含库的任何内容；库只在测试机上用来编译验证。
set -eu
D=${1:-/tmp/stdlib}
mkdir -p "$D"
cd "$D"
T=$(mktemp -d)

# ST F1
if [ ! -d spl/f1 ]; then
  git clone -q --depth 1 https://github.com/shenyiqun/STM32F10x_StdPeriph_Lib_V3.5.0.git "$T/f1"
  mkdir -p spl && mv "$T/f1" spl/f1 && rm -rf spl/f1/.git spl/f1/Project/STM32F10x_StdPeriph_Examples spl/f1/Utilities
fi

# ST F4（只解压用到的部分）
if [ ! -d spl/f4 ]; then
  git clone -q --depth 1 https://github.com/kex2017/STM32F4xx_DSP_StdPeriph_Lib_V1.8.0.git "$T/f4"
  ( cd "$T/f4" && unzip -q en.stm32f4_dsp_stdperiph_lib.zip '*/Libraries/STM32F4xx_StdPeriph_Driver/*' '*/Libraries/CMSIS/Device/ST/STM32F4xx/Include/*' '*/Libraries/CMSIS/Include/*' '*/STM32F4xx_StdPeriph_Templates/stm32f4xx_conf.h' '*/Libraries/CMSIS/Device/ST/STM32F4xx/Source/Templates/system_stm32f4xx.c' '*/Libraries/CMSIS/Device/ST/STM32F4xx/Source/Templates/TrueSTUDIO/*' -d x )
  mkdir -p spl/f4/startup
  S="$T/f4/x/STM32F4xx_DSP_StdPeriph_Lib_V1.8.0"
  mv "$S/Libraries" spl/f4/Libraries && mv "$S/Project" spl/f4/Project
  cp spl/f4/Libraries/CMSIS/Device/ST/STM32F4xx/Source/Templates/system_stm32f4xx.c spl/f4/
  cp spl/f4/Libraries/CMSIS/Device/ST/STM32F4xx/Source/Templates/TrueSTUDIO/*.s spl/f4/startup/
fi

# GD32F10x / F30x
if [ ! -d gd32/f10x ]; then
  git clone -q --depth 1 https://github.com/CommunityGD32Cores/gd32-pio-spl-package.git "$T/pio"
  P="$T/pio/gd32"
  mkdir -p gd32/f10x gd32/f30x gd32/core gd32/startup
  cp -r "$P"/cmsis/cores/gd32/* gd32/core/
  for s in f10x f30x; do
    cp -r "$P/spl/variants/gd32$s/inc" "$P/spl/variants/gd32$s/src" gd32/$s/
    cp "$P"/cmsis/variants/gd32$s/* gd32/$s/
  done
  cp "$P"/cmsis/startup_files/startup_gd32f10x_*.S "$P"/cmsis/startup_files/startup_gd32f30x_*.S gd32/startup/
fi
if [ ! -d gd32/examples ]; then
  git clone -q --depth 1 https://github.com/GigaDevice-GD32-MCU/GD32F10x_Firmware_Library.git "$T/gdoff"
  mkdir -p gd32/examples
  cp -r "$T"/gdoff/Examples/{CAN,USART,TIMER,ADC,GPIO,EXTI,I2C,SPI,RCU,FMC} gd32/examples/ 2>/dev/null || true
  cp "$T/gdoff/LICENSE" gd32/LICENSE-GD
fi
rm -rf "$T"
echo "标准库准备好了：$D（测试时 ZC_STDLIB=$D）"
du -sh "$D"
