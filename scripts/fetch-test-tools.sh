#!/bin/bash
# 测试用工具链和源码的下载（Linux 测试环境用，2026-11 实际用过的版本）。不进安装包。
# 另外需要：ARM GCC xpack 14.2.1-1.1（GitHub xpack-dev-tools/arm-none-eabi-gcc-xpack 发布页，解压到 /tmp/gl）
mkdir -p /tmp/tc/dl/win /tmp/tc/dl/linux /tmp/tc/src
set -x
cd /tmp/tc/dl
G=https://github.com
curl -sSL --retry 3 -o win/arduino-cli_1.1.1_Windows_64bit.zip $G/arduino/arduino-cli/releases/download/v1.1.1/arduino-cli_1.1.1_Windows_64bit.zip
curl -sSL --retry 3 -o linux/arduino-cli_1.1.1_Linux_64bit.tar.gz $G/arduino/arduino-cli/releases/download/v1.1.1/arduino-cli_1.1.1_Linux_64bit.tar.gz
curl -sSL --retry 3 -o win/avr-gcc-14.1.0-x64-windows.zip $G/ZakKemble/avr-gcc-build/releases/download/v14.1.0-1/avr-gcc-14.1.0-x64-windows.zip
curl -sSL --retry 3 -o linux/avr-gcc-14.1.0-x64-linux.tar.bz2 $G/ZakKemble/avr-gcc-build/releases/download/v14.1.0-1/avr-gcc-14.1.0-x64-linux.tar.bz2
curl -sSL --retry 3 -o win/avrdude-v8.0-windows-x64.zip $G/avrdudes/avrdude/releases/download/v8.0/avrdude-v8.0-windows-x64.zip
curl -sSL --retry 3 -o win/sdcc-mcs51-i586-mingw32msvc-20220422-13407_2.tar.bz2 $G/DeqingSun/ch55xduino/releases/download/0.0.17/sdcc-mcs51-i586-mingw32msvc-20220422-13407_2.tar.bz2
curl -sSL --retry 3 -o linux/sdcc-mcs51-amd64-ubuntu20.04-linux2.5-20220422-13407_2.tar.bz2 $G/DeqingSun/ch55xduino/releases/download/0.0.17/sdcc-mcs51-amd64-ubuntu20.04-linux2.5-20220422-13407_2.tar.bz2
curl -sSL --retry 3 -o win/cpython-3.12.7-win64-install_only.tar.gz "$G/astral-sh/python-build-standalone/releases/download/20241016/cpython-3.12.7+20241016-x86_64-pc-windows-msvc-install_only.tar.gz"
mkdir -p wheels && pip download --no-deps -d wheels stcgal pyserial tqdm pyusb 2>&1 | tail -2
cd /tmp/tc && for r in cmsis_device_f0 cmsis_device_f4 cmsis_device_g0 stm32f0xx_hal_driver stm32f4xx_hal_driver stm32g0xx_hal_driver; do git clone -q --depth 1 https://github.com/STMicroelectronics/$r src/$r; done
git clone -q --depth 1 --branch 1.8.6 https://github.com/arduino/ArduinoCore-avr src/ArduinoCore-avr
git clone -q --depth 1 https://github.com/grigorig/stcgal src/stcgal
echo DONE2
