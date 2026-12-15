# Keil MDK / C51 常见报错与处理
## 编译 / 链接报错
| 报错 | 常见原因与处理 |
|---|---|
| `L6218E: Undefined symbol xxx` | 用了函数但对应的 .c 文件没加入工程，或没有在 Options → C/C++ → Define 中加 `USE_STDPERIPH_DRIVER`；检查 Manage Project Items |
| `L6200E: Symbol xxx multiply defined` | 在 .h 文件里定义了变量（应在 .c 中定义，.h 中 `extern` 声明），或同一个 .c 加入工程两次 |
| `error: #5: cannot open source input file "xxx.h"` | Include Paths 没加对应目录（Options → C/C++ → Include Paths） |
| `error: #20: identifier "xxx" is undefined` | 没 include 对应头文件，或者宏 / 设备型号定义不对（例如 F103 没定义 `STM32F10X_MD`） |
| `warning: #223-D: function "xxx" declared implicitly` | 函数没有声明就调用了：把头文件 include 进来 |
| `L6406E: No space in execution regions` | Flash 或 RAM 不够：减少大数组、关掉没用的库、提高优化等级 |
| `L6050U: The code size of this image exceeds the maximum allowed` | Keil 评估版限制（MDK-Lite 32 KB，C51 评估版 2 KB），需要正版授权或精简代码 |
| `*** ERROR L104: MULTIPLE PUBLIC DEFINITIONS`（C51） | 同 L6200E |
| `*** WARNING L16: UNCALLED SEGMENT, IGNORED FOR OVERLAY PROCESS`（C51） | 有函数没被调用，一般可以忽略 |
| `error C141: syntax error`（C51） | C51 中变量必须在函数开头定义（C89），不能写在语句中间 |
| `#error "Please select first the target STM32F10x device"` | Define 中没写芯片容量宏（`STM32F10X_MD` / `STM32F10X_HD`） |
| AC6 编译器报大量 `__asm` 相关错误 | 老工程是给 AC5（ARMCC）写的；Options → Target → ARM Compiler 改成 V5，或修改汇编语法 |

## 下载 / 调试报错
| 报错 | 处理 |
|---|---|
| `No ST-LINK detected` / `No Cortex-M SW Device Found` | 检查接线（SWDIO、SWCLK、GND、3.3 V）、ST-Link 驱动；程序把 SWD 脚改作 IO 后要按住复位再下载 |
| `Flash Download failed - Target DLL has been cancelled` | Debug 设置里 Port 选 SW，Flash Download 里添加对应容量的编程算法 |
| `Flash Download failed - "Cortex-M3"` | 芯片被读保护，或编程算法不匹配；用 STM32CubeProgrammer 解除读保护（会擦除芯片） |
| 下载成功但程序不运行 | 勾选 Flash Download → Reset and Run；检查 BOOT0 是否为 0；printf 卡在半主机模式（见 STM32 资料） |
| `Internal command error` | 降低 SWD 时钟（Max Clock 改成 1 MHz），或更新 ST-Link 固件 |

## 工程配置要点
- Options → Target：勾选 Use MicroLIB（printf 更省空间）
- Options → Output：勾选 Create HEX File（串口 ISP 下载需要 HEX）
- Options → C/C++：Optimization 调试时用 -O0，发布时用 -O2 / -O3；与时序相关的软件延时在不同优化等级下长短不同
- 命令行编译：`UV4.exe -b 工程.uvprojx -j0 -o build_log.txt`（-j0 不弹出界面）
