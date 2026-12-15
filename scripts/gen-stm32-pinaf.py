#!/usr/bin/env python3
"""
1.28.0：从 ST 官方公开的引脚数据（STM32_open_pin_data，BSD-3-Clause）生成资源检查用的引脚 / 复用功能表。

用法：python3 scripts/gen-stm32-pinaf.py <STM32_open_pin_data 目录> app/src/main/chipdata/stm32-af.json
只取 STM32F401 / F411 / F407 / F429 和 G0 全系列。
输出：
  gpio[<GPIO IP 版本>][<引脚>] = { <信号>: <AF 号> }       —— 每个引脚能选哪些复用功能（AF0~AF15）
  mcus[] = { ref, line, package, freq, flash[], ram, gpio, ips[], pins{ 引脚: [信号...] }, extra{...} }
  extra 记录引脚的附加名字（例如 PA14-BOOT0、PF2-NRST），资源检查据此提示。
"""
import json, os, re, sys
import xml.etree.ElementTree as ET

NS = '{http://dummy.com}'
LINES = re.compile(r'^STM32(F401|F411|F407|F429|G0)')


def tag(e):
    return e.tag.replace(NS, '')


def parse_gpio(path):
    out = {}
    for p in ET.parse(path).getroot():
        if tag(p) != 'GPIO_Pin':
            continue
        name = p.get('Name')
        m = re.match(r'^(P[A-K]\d{1,2})', name)
        if not m:
            continue
        pin = m.group(1)
        for s in p:
            if tag(s) != 'PinSignal':
                continue
            for sp in s:
                if tag(sp) == 'SpecificParameter' and sp.get('Name') == 'GPIO_AF':
                    for pv in sp:
                        mm = re.match(r'GPIO_AF(\d+)_', (pv.text or ''))
                        if mm:
                            out.setdefault(pin, {})[s.get('Name')] = int(mm.group(1))
    return out


def main(src, dst):
    mcu_dir = os.path.join(src, 'mcu')
    gpio = {}
    mcus = []
    for f in sorted(os.listdir(mcu_dir)):
        if not f.endswith('.xml') or not LINES.match(f):
            continue
        root = ET.parse(os.path.join(mcu_dir, f)).getroot()
        ref = root.get('RefName')
        info = {'ref': ref, 'line': root.get('Line'), 'package': root.get('Package'), 'flash': [], 'ram': [], 'ips': [], 'pins': {}, 'extra': {}, 'source': 'mcu/' + f}
        gpio_ver = None
        for e in root:
            t = tag(e)
            if t == 'Frequency':
                info['freq'] = int(float(e.text))
            elif t == 'Flash':
                info['flash'].append(int(e.text))
            elif t == 'Ram':
                info['ram'].append(int(e.text))
            elif t == 'IP':
                if e.get('Name') == 'GPIO':
                    gpio_ver = e.get('Version')
                inst = e.get('InstanceName')
                if inst and inst not in info['ips']:
                    info['ips'].append(inst)
            elif t == 'Pin' and e.get('Type') == 'I/O':
                full = e.get('Name')
                m = re.match(r'^(P[A-K]\d{1,2})(?:[-_ ](.*))?$', full)
                if not m:
                    continue
                pin = m.group(1)
                sigs = [s.get('Name') for s in e if tag(s) == 'Signal' and s.get('Name') != 'GPIO']
                info['pins'][pin] = sorted(set(info['pins'].get(pin, []) + sigs))
                if m.group(2):
                    info['extra'][pin] = m.group(2)
        info['ram'] = max(info['ram']) if info['ram'] else 0
        info['gpio'] = gpio_ver
        if gpio_ver and gpio_ver not in gpio:
            p = os.path.join(mcu_dir, 'IP', 'GPIO-' + gpio_ver + '_Modes.xml')
            gpio[gpio_ver] = parse_gpio(p) if os.path.exists(p) else {}
        mcus.append(info)
    lic = open(os.path.join(src, 'LICENSE'), encoding='utf-8').read()
    out = {
        'source': 'STM32_open_pin_data（https://github.com/STMicroelectronics/STM32_open_pin_data），由 scripts/gen-stm32-pinaf.py 生成，请勿手工修改',
        'license': lic,
        'gpio': gpio,
        'mcus': mcus,
    }
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(dst, 'w', encoding='utf-8') as fp:
        json.dump(out, fp, ensure_ascii=False, separators=(',', ':'), sort_keys=True)
    print(f'{len(mcus)} 个型号，{len(gpio)} 套 GPIO 复用表 → {dst}（{os.path.getsize(dst)} 字节）')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
