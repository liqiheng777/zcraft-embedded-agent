#!/usr/bin/env python3
"""
生成"官方例程库"适配包（1.15.0，改造计划第 4 条）。

来源：ST 在 GitHub 上发布的 STM32Cube 固件包（STMicroelectronics/STM32CubeF0、F1、F4、G0）里的
Projects/<开发板>/Examples（HAL）和 Examples_LL（LL）。只取 .c / .h / readme.txt / .ioc，不取 IDE 工程文件。
这些基础例程按 ST 的说明采用 BSD-3-Clause 许可（STM32Cube 的 LICENSE.md："STM32 Projects: ST SLA0044 (BSD-3-Clause for basic Examples)"），
包里附带每个固件包的 LICENSE.md 和版本号。

GD32：GigaDevice 的官方例程只在 gd32mcu.com 发布（没有官方 GitHub），这个环境下载不到，暂不收录。

用法：
  python3 build-examples.py <工作目录> <输出 .7z>
工作目录下需要已经稀疏检出的 cF0 / cF1 / cF4 / cG0（见 SOURCES 里的开发板），脚本只读这些目录。
"""
import json, os, re, sys, shutil, subprocess, hashlib

SOURCES = {
    # 家族: (目录, 固件包名, [优先级从高到低的开发板])
    'F0': ('cF0', 'STM32CubeF0', ['STM32F030R8-Nucleo', 'STM32F072RB-Nucleo']),
    'F1': ('cF1', 'STM32CubeF1', ['STM32F103RB-Nucleo', 'STM32VL-Discovery']),
    'F4': ('cF4', 'STM32CubeF4', ['STM32F411RE-Nucleo', 'STM32F401RE-Nucleo', 'STM32F4-Discovery']),
    'G0': ('cG0', 'STM32CubeG0', ['NUCLEO-G071RB', 'NUCLEO-G031K8']),
}
BOARD_CHIP = {
    'STM32F030R8-Nucleo': 'STM32F030R8', 'STM32F072RB-Nucleo': 'STM32F072RB', 'STM32F103RB-Nucleo': 'STM32F103RB',
    'STM32VL-Discovery': 'STM32F100RB', 'STM32F411RE-Nucleo': 'STM32F411RE', 'STM32F401RE-Nucleo': 'STM32F401RE',
    'STM32F4-Discovery': 'STM32F407VG', 'NUCLEO-G071RB': 'STM32G071RB', 'NUCLEO-G031K8': 'STM32G031K8',
}
KEEP = re.compile(r'\.(c|h|ioc)$|^readme\.txt$', re.I)


def read(p):
    with open(p, 'rb') as f:
        b = f.read()
    try:
        return b.decode('utf-8')
    except UnicodeDecodeError:
        return b.decode('latin-1')


def section(txt, name):
    m = re.search(r'@par\s+' + name + r'\s*\n(.*?)(?=\n@par\s|\Z)', txt, re.S)
    return re.sub(r'[ \t]+', ' ', m.group(1)).strip() if m else ''


def brief(txt):
    m = re.search(r'@page\s+\S+\s+(.*)', txt)
    return m.group(1).strip() if m else ''


def main(work, out):
    stage = os.path.join(work, '_stage')
    shutil.rmtree(stage, ignore_errors=True)
    root = os.path.join(stage, 'examples')
    os.makedirs(root)
    index = []
    for fam, (d, pkg, boards) in SOURCES.items():
        base = os.path.join(work, d)
        px = subprocess.run(['git', '-C', base, 'show', 'HEAD:package.xml'], capture_output=True, text=True).stdout
        vl = subprocess.run(['git', '-C', base, 'show', 'HEAD:version-license.txt'], capture_output=True, text=True).stdout
        m = re.search(r'\[' + pkg + r'\s*:\s*([\d.]+)\]', vl) or re.search(r'Release="FW\.\w+\.([\d.]+)"', px)
        ver = m.group(1) if m else ''
        lic = subprocess.run(['git', '-C', base, 'show', 'HEAD:LICENSE.md'], capture_output=True).stdout
        os.makedirs(os.path.join(root, fam), exist_ok=True)
        with open(os.path.join(root, fam, 'LICENSE.md'), 'wb') as f:
            f.write(lic)
        commit = subprocess.run(['git', '-C', base, 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout.strip()
        seen = {}
        for board in boards:
            for api, sub in (('HAL', 'Examples'), ('LL', 'Examples_LL')):
                top = os.path.join(base, 'Projects', board, sub)
                if not os.path.isdir(top):
                    continue
                for cat in sorted(os.listdir(top)):
                    cdir = os.path.join(top, cat)
                    if not os.path.isdir(cdir):
                        continue
                    for name in sorted(os.listdir(cdir)):
                        edir = os.path.join(cdir, name)
                        if not os.path.isdir(edir):
                            continue
                        key = (api, name)
                        if key in seen:
                            seen[key]['boards'].append(board)
                            continue
                        files = []
                        for r, _, fs in os.walk(edir):
                            for fn in sorted(fs):
                                if KEEP.search(fn):
                                    files.append(os.path.relpath(os.path.join(r, fn), edir).replace(os.sep, '/'))
                        if not any(f.endswith('main.c') for f in files):
                            continue
                        rel = f'{fam}/{api}/{cat}/{name}'
                        dst = os.path.join(root, rel)
                        for f in files:
                            os.makedirs(os.path.dirname(os.path.join(dst, f)), exist_ok=True)
                            shutil.copyfile(os.path.join(edir, f), os.path.join(dst, f))
                        readme = read(os.path.join(edir, 'readme.txt')) if 'readme.txt' in files else ''
                        src = '\n'.join(read(os.path.join(edir, f)) for f in files if f.endswith('.c'))
                        allsrc = '\n'.join(read(os.path.join(edir, f)) for f in files if f.endswith(('.c', '.h')))
                        apis = sorted(set(re.findall(r'\b((?:HAL|LL)_[A-Z0-9]+)_\w*\(', src)))
                        periph = sorted(set(re.findall(r'\b(?:HAL|LL)_(ADC|CAN|CRC|DAC|DMA|EXTI|FLASH|GPIO|I2C|I2S|IWDG|PWR|RCC|RTC|SPI|TIM|LPTIM|UART|USART|LPUART|WWDG|COMP|CEC|SMARTCARD|IRDA|SMBUS|RNG|CORTEX|SYSTICK|UTILS)_', src)))
                        e = {
                            'id': rel, 'family': fam, 'api': api, 'category': cat, 'name': name, 'board': board,
                            'chip': BOARD_CHIP.get(board, ''), 'boards': [board],
                            'title': brief(readme), 'desc': section(readme, 'Example Description')[:1500],
                            'hardware': section(readme, 'Hardware and Software environment')[:800],
                            'files': files, 'periph': periph, 'apis': apis[:40],
                            'bsp': bool(re.search(r'#include\s+"[^"]*(nucleo|discovery|eval|disco)[^"]*\.h"|\bBSP_\w+\(', allsrc, re.I)),
                        }
                        seen[key] = e
                        index.append(e)
        print(fam, pkg, ver, len([e for e in index if e['family'] == fam]), 'examples')
        index_meta = {'family': fam, 'package': pkg, 'version': ver, 'commit': commit}
        with open(os.path.join(root, fam, 'source.json'), 'w', encoding='utf-8') as f:
            json.dump(index_meta, f, ensure_ascii=False, indent=1)
    sources = []
    for fam in SOURCES:
        with open(os.path.join(root, fam, 'source.json'), encoding='utf-8') as f:
            sources.append(json.load(f))
    with open(os.path.join(root, 'index.json'), 'w', encoding='utf-8') as f:
        json.dump({'version': 1, 'sources': sources, 'examples': index}, f, ensure_ascii=False)
    with open(os.path.join(root, 'README.txt'), 'w', encoding='utf-8') as f:
        f.write('ZCraft 官方例程库：取自 STMicroelectronics 在 GitHub 发布的 STM32Cube 固件包（Projects/*/Examples、Examples_LL），未作修改。\n'
                '许可见各家族目录下的 LICENSE.md（基础例程为 BSD-3-Clause）。\n')
    if os.path.exists(out):
        os.remove(out)
    subprocess.run(['7z', 'a', '-t7z', '-mx=9', '-bd', '-bso0', os.path.abspath(out), 'examples'], cwd=stage, check=True)
    h = hashlib.sha256(open(out, 'rb').read()).hexdigest()
    usize = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(root) for f in fs)
    print('pack', out, os.path.getsize(out), h, 'unpacked', usize, 'examples', len(index))
    add_to_manifest(os.path.dirname(os.path.abspath(out)), 'examples', out, os.path.getsize(out), h, '1.15.0')


def add_to_manifest(out_dir, id_, file, size, sha256, version):
    """<output>/packs.json lists every generated pack; ZCraft reads it from the pack source to verify files."""
    mf = os.path.join(out_dir, 'packs.json')
    try:
        with open(mf, encoding='utf-8') as f:
            m = json.load(f)
    except Exception:
        m = {}
    m[id_] = {'file': os.path.basename(file), 'version': version, 'size': size, 'sha256': sha256}
    with open(mf, 'w', encoding='utf-8') as f:
        json.dump(m, f, indent=2)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
