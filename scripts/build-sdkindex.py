#!/usr/bin/env python3
"""
1.20.0：生成 SDK 语义索引（开发机运行，结果随客户端发布）。

从官方 SDK 源码（只取头文件和 Kconfig）提取：
  - 符号：函数 / 宏 / 枚举常量 / typedef / 结构体名 / 全局变量，所在头文件，参数个数，出现在哪些版本；
  - 结构体成员（含 typedef 到匿名结构体的映射）；
  - 头文件之间的 #include 关系（用来判断"间接包含"）；
  - Kconfig 配置项（config / menuconfig / choice）。

用法：python3 scripts/build-sdkindex.py <SDK 源码根目录> <输出目录>
源码目录结构：<根>/zephyr-v4.1.0、esp-idf-v5.5.6、freertos-V11.1.0 ……；STM32 HAL 取 /tmp/tc/src 与客户端内置 F1 包。
依赖：universal-ctags。只读源码，不联网。
"""
import gzip, json, os, re, subprocess, sys
from collections import defaultdict

SRC = sys.argv[1] if len(sys.argv) > 1 else './sdk-src'
OUT = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), '..', 'app', 'src', 'sdkindex')
os.makedirs(OUT, exist_ok=True)

KIND = {'function': 'f', 'prototype': 'f', 'macro': 'm', 'enumerator': 'e', 'typedef': 't', 'struct': 's', 'union': 's', 'enum': 's', 'variable': 'v', 'externvar': 'v'}
INC_RE = re.compile(r'^\s*#\s*include\s*[<"]([^>"]+)[>"]', re.M)
KCFG_RE = re.compile(r'^\s*(?:menu)?config\s+([A-Za-z0-9_]+)\s*$', re.M)
BAG_RE = re.compile(r'#\s*define\s+([A-Za-z_]\w*)|\b([A-Za-z_]\w*)\s*\(|^\s*([A-Z_][A-Z0-9_]*)\s*(?:=[^,\n]*)?,', re.M)
MBAG_RE = re.compile(r'\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?::\s*\w+)?\s*;')


def inc_name(rel):
    rel = rel.replace('\\', '/')
    i = rel.rfind('/include/')
    if i >= 0:
        return rel[i + len('/include/'):]
    if rel.startswith('include/'):
        return rel[len('include/'):]
    return rel.split('/')[-1]


def argc(sig):
    if not sig:
        return None
    s = sig.strip()[1:-1].strip()
    if s in ('', 'void'):
        return 0
    depth, n = 0, 1
    for ch in s:
        if ch in '([{': depth += 1
        elif ch in ')]}': depth -= 1
        elif ch == ',' and depth == 0: n += 1
    return -1 if '...' in s else n


class Family:
    def __init__(self, name):
        self.name = name
        self.versions = []
        self.hdr = {}            # 头文件名 → 序号
        self.sym = {}            # 符号 → [种类, 版本掩码, {头文件序号}, 参数个数]
        self.mem = defaultdict(dict)   # 结构体 → {成员: 版本掩码}
        self.tdef = {}           # typedef 名 → 结构体键
        self.inc = defaultdict(set)    # 头文件序号 → {被包含的头文件名}
        self.kcfg = {}           # 配置项 → 版本掩码
        self.anon_parent = {}    # 匿名嵌套 union / struct → 外层
        self.bag = set()         # 头文件里出现过的函数 / 宏 / 枚举样式的名字（含 ctags 漏掉的条件编译分支）
        self.mbag = set()        # 头文件里出现过的成员样式的名字

    def hid(self, n):
        if n not in self.hdr:
            self.hdr[n] = len(self.hdr)
        return self.hdr[n]

    def add_version(self, label, root, paths, kconfig=True):
        bit = 1 << len(self.versions)
        self.versions.append(label)
        files = []
        for p in paths:
            ap = os.path.join(root, p)
            for dp, dn, fn in os.walk(ap):
                dn[:] = [d for d in dn if not d.startswith('.') and d not in ('test', 'tests', 'samples', 'examples', 'doc', 'docs')]
                for f in fn:
                    if f.endswith('.h'):
                        files.append(os.path.join(dp, f))
        files = sorted(set(files))
        print(f'  {self.name} {label}: {len(files)} 个头文件', flush=True)
        # 包含关系
        for fp in files:
            rel = os.path.relpath(fp, root)
            h = self.hid(inc_name(rel))
            try:
                txt = open(fp, encoding='utf-8', errors='ignore').read()
            except OSError:
                continue
            for m in INC_RE.finditer(txt):
                self.inc[h].add(m.group(1))
            # ctags 只解析 #if / #else 的一个分支：再用正则收一遍"出现过的名字"，检查时用来避免误报
            body = re.sub(r'/\*.*?\*/|//[^\n]*', ' ', txt, flags=re.S)
            for m in BAG_RE.finditer(body):
                self.bag.add(m.group(1) or m.group(2) or m.group(3))
            for m in MBAG_RE.finditer(body):
                self.mbag.add(m.group(1))
        # 符号
        lst = os.path.join(OUT, '_files.txt')
        with open(lst, 'w') as f:
            f.write('\n'.join(files))
        cmd = ['ctags', '--languages=C,C++', '--langmap=C:.h.c', '--kinds-C=+pxdegmstuv', '--fields=+nKSsZ', '--output-format=json', '-L', lst, '-o', '-']
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, cwd=root, text=True, errors='ignore')
        anon_td = {}
        for line in p.stdout:
            try:
                t = json.loads(line)
            except ValueError:
                continue
            if t.get('_type') != 'tag':
                continue
            name, kind = t.get('name', ''), t.get('kind', '')
            path = t.get('path', '')
            if path.startswith('/'):
                path = os.path.relpath(path, root)
            if kind == 'member':
                sc = t.get('scope', '')
                # 嵌套作用域写成 A::__anonX：匿名 union / struct 里的成员算到外层 A
                segs = sc.split('::')
                while len(segs) > 1 and segs[-1].startswith('__anon'):
                    segs.pop()
                sc = segs[-1]
                if sc:
                    self.mem[sc][name] = self.mem[sc].get(name, 0) | bit
                continue
            # 匿名的嵌套 union / struct：成员要算到外层结构体上（如 spi_bus_config_t 里的 mosi_io_num）
            if kind in ('struct', 'union') and name.startswith('__anon') and t.get('scope'):
                self.anon_parent[name] = t['scope']
                continue
            k = KIND.get(kind)
            if not k or name.startswith('__anon'):
                continue
            if kind == 'typedef':
                tr = t.get('typeref', '')
                m = re.match(r'(?:struct|union):(.+)$', tr)
                if m:
                    self.tdef[name] = m.group(1)
            h = self.hid(inc_name(path))
            e = self.sym.get(name)
            if not e:
                e = self.sym[name] = [k, 0, set(), None]
            elif e[0] != k and k in ('f', 'm'):
                e[0] = k if e[0] not in ('f', 'm') else e[0]
            e[1] |= bit
            e[2].add(h)
            if k == 'f':
                a = argc(t.get('signature'))
                if a is not None:
                    e[3] = a if e[3] is None or e[3] == a else -2   # -2：不同版本 / 重载参数个数不同
        p.wait()
        os.remove(lst)
        if kconfig:
            n = 0
            for dp, dn, fn in os.walk(root):
                dn[:] = [d for d in dn if not d.startswith('.') and d not in ('samples', 'examples', 'tests', 'test')]
                for f in fn:
                    if f.startswith('Kconfig'):
                        try:
                            txt = open(os.path.join(dp, f), encoding='utf-8', errors='ignore').read()
                        except OSError:
                            continue
                        for m in KCFG_RE.finditer(txt):
                            self.kcfg[m.group(1)] = self.kcfg.get(m.group(1), 0) | bit
                            n += 1
            print(f'    Kconfig 配置项 {n}', flush=True)

    def fold_anon(self):
        for anon in list(self.anon_parent):
            top, hops = self.anon_parent[anon], 0
            while top in self.anon_parent and hops < 8:
                top, hops = self.anon_parent[top], hops + 1
            for k, v in self.mem.get(anon, {}).items():
                self.mem[top][k] = self.mem[top].get(k, 0) | v

    def dump(self):
        self.fold_anon()
        hdr = [None] * len(self.hdr)
        for k, v in self.hdr.items():
            hdr[v] = k
        out = {
            'family': self.name, 'versions': self.versions, 'hdr': hdr,
            'sym': {k: [v[0], v[1], sorted(v[2])[:6]] + ([v[3]] if v[3] is not None else []) for k, v in self.sym.items()},
            'mem': self.mem, 'tdef': self.tdef,
            'inc': {str(k): sorted(v) for k, v in self.inc.items() if v},
            'kcfg': self.kcfg,
            'bag': sorted(self.bag - set(self.sym)),
            'mbag': sorted(self.mbag),
        }
        fp = os.path.join(OUT, self.name + '.json.gz')
        with gzip.open(fp, 'wt', encoding='utf-8', compresslevel=9) as f:
            json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
        print(f'  → {fp}  符号 {len(self.sym)}，结构体 {len(self.mem)}，配置项 {len(self.kcfg)}，{os.path.getsize(fp) // 1024} KB', flush=True)


def ver_dirs(prefix):
    return sorted(d for d in os.listdir(SRC) if d.startswith(prefix) and os.path.isdir(os.path.join(SRC, d)))


z = Family('zephyr')
for d in ver_dirs('zephyr-'):
    z.add_version(d.split('-', 1)[1], os.path.join(SRC, d), ['include', 'soc'])
z.dump()

e = Family('espidf')
for d in ver_dirs('esp-idf-'):
    e.add_version(d.split('-', 2)[2], os.path.join(SRC, d), ['components'])
e.dump()

f = Family('freertos')
for d in ver_dirs('freertos-'):
    f.add_version(d.split('-', 1)[1], os.path.join(SRC, d), ['include', 'portable'], kconfig=False)
f.dump()

s = Family('stm32hal')
TC = '/tmp/tc/src'
F1 = os.path.join(os.path.dirname(__file__), '..', 'app', 'src', 'packs', 'stm32f1')
for label, root, paths in [('F1', F1, ['HAL', 'Device', 'CMSIS']),
                           ('F0', TC, ['stm32f0xx_hal_driver', 'cmsis_device_f0']),
                           ('F4', TC, ['stm32f4xx_hal_driver', 'cmsis_device_f4']),
                           ('G0', TC, ['stm32g0xx_hal_driver', 'cmsis_device_g0'])]:
    if all(os.path.isdir(os.path.join(root, p)) for p in paths):
        s.add_version(label, root, paths, kconfig=False)
s.dump()
print('完成')
