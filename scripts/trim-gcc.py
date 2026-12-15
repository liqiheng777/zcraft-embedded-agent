#!/usr/bin/env python3
"""
精简 xPack GNU Arm Embedded GCC（arm-none-eabi）供 ZCraft 内置编译使用（任务书 14）。

只保留 Cortex-M 开发需要的内容：
  - 编译器、汇编器、链接器、objcopy / size 等 binutils，C / C++ 前端
  - Cortex-M 各架构的 newlib / newlib-nano / libgcc 多库：v6-m（M0/M0+/M1）、v7-m（M3）、v7e-m（M4/M7，含 fp / dp）、
    v8-m.base（M23）、v8-m.main（M33/M35P，含 fp / dp），以及默认 / nofp
删除：
  - 文档（share/doc、info、man、texinfo）
  - GDB 及其自带的 Python（ZCraft 用 OpenOCD 烧录，不用 GDB）、lto-dump
  - Cortex-A / Cortex-R 和 Armv8.1-M（MVE / PACBTI）的多库，以及 ARM 指令集（非 Thumb）多库
  - 只供编写 GCC 插件用的静态库（顶层 lib/*.a）

同一套规则同时用于 Windows 包和 Linux 包；Linux 包精简后在 ZCraft 的测试里实际编译多种 Cortex-M 工程，
用来证明这些规则没有删掉编译所需的文件。

用法：trim-gcc.py <解压后的工具链根目录>   （会直接删除文件，打印删除统计）
"""
import os
import shutil
import sys

KEEP_THUMB = {'nofp', 'v6-m', 'v7-m', 'v7e-m', 'v7e-m+fp', 'v7e-m+dp', 'v8-m.base', 'v8-m.main', 'v8-m.main+fp', 'v8-m.main+dp'}


def size_of(p):
    if os.path.isfile(p) or os.path.islink(p):
        return os.lstat(p).st_size
    t = 0
    for r, _, fs in os.walk(p):
        for f in fs:
            try:
                t += os.lstat(os.path.join(r, f)).st_size
            except OSError:
                pass
    return t


def main(root):
    removed = []

    def rm(p, why):
        if os.path.lexists(p):
            removed.append((p, size_of(p), why))
            if os.path.isdir(p) and not os.path.islink(p):
                shutil.rmtree(p)
            else:
                os.remove(p)

    for d in ('share/doc', 'share/info', 'share/man', 'share/texinfo', 'share/gdb'):
        rm(os.path.join(root, d), '文档 / GDB 数据')
    share = os.path.join(root, 'share')
    if os.path.isdir(share):
        for n in os.listdir(share):
            if n.startswith('gcc-'):
                rm(os.path.join(share, n), 'GDB 用的 Python 美化打印脚本')
    b = os.path.join(root, 'bin')
    for n in sorted(os.listdir(b)):
        low = n.lower()
        if 'gdb' in low or low.startswith('python') or n in ('DLLs', 'Lib', 'lib') or 'lto-dump' in low:
            rm(os.path.join(b, n), 'GDB / Python / lto-dump')
    top_lib = os.path.join(root, 'lib')
    if os.path.isdir(top_lib):
        for n in os.listdir(top_lib):
            p = os.path.join(top_lib, n)
            if n.endswith('.a') or n.startswith('python'):
                rm(p, '插件开发用静态库 / Python')
    # 多库目录：arm-none-eabi/lib 和 lib/gcc/arm-none-eabi/<版本>
    ml_roots = [os.path.join(root, 'arm-none-eabi', 'lib')]
    gccdir = os.path.join(root, 'lib', 'gcc', 'arm-none-eabi')
    if os.path.isdir(gccdir):
        for v in os.listdir(gccdir):
            ml_roots.append(os.path.join(gccdir, v))
    for mr in ml_roots:
        rm(os.path.join(mr, 'arm'), 'ARM 指令集（非 Thumb）多库')
        th = os.path.join(mr, 'thumb')
        if os.path.isdir(th):
            for n in os.listdir(th):
                if n not in KEEP_THUMB:
                    rm(os.path.join(th, n), 'Cortex-A / R 或 Armv8.1-M 多库')
    total = sum(x[1] for x in removed)
    print(f'删除 {len(removed)} 项，共 {total / 1e6:.1f} MB；剩余 {size_of(root) / 1e6:.1f} MB')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1]))
