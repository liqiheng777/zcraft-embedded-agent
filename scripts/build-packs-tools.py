#!/usr/bin/env python3
"""
1.11.0：生成平台相关的芯片适配包（51 单片机 / Arduino / ESP32）。
用法：python3 scripts/build-packs-tools.py <下载目录> <源码目录> <输出目录> <平台 win|linux> [包名…]
  下载目录：scripts/fetch 拉取的官方发布文件（win/、linux/、esp32-3.0.7.zip、esp32_index.json、wheels/）
  源码目录：ArduinoCore-avr（git clone，tag 1.8.6）
  平台 linux 只用于在 Linux 上自动测试；交付给用户的是 win 版本。
输出：<输出目录>/<平台>/<id>/（目录）和 zcraft-pack-<id>-1.11.0-win32-x64.7z，并打印大小和 SHA256。
所有内容原样取自各项目官方发布，pack.json 记录来源、版本和许可。
"""
import hashlib, json, os, shutil, subprocess, sys, tarfile, zipfile

DL, SRC, OUT, PLAT = sys.argv[1:5]
ONLY = sys.argv[5:]
V = '1.11.0'
SEVEN = os.path.join(os.path.dirname(__file__), '..', 'app', 'src', 'vendor', '7zip', 'linux-x64', '7za')
W = PLAT == 'win'
D = os.path.join(DL, 'win' if W else 'linux')


def extract(archive, dest, strip_single_top=True):
    tmp = dest + '.tmp'
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    if archive.endswith('.zip'):
        with zipfile.ZipFile(archive) as z:
            z.extractall(tmp)
        # zipfile 不保留可执行权限：Linux 测试包按原权限补上
        if not W:
            with zipfile.ZipFile(archive) as z:
                for i in z.infolist():
                    mode = (i.external_attr >> 16) & 0o777
                    if mode:
                        os.chmod(os.path.join(tmp, i.filename), mode)
    else:
        with tarfile.open(archive) as t:
            t.extractall(tmp)
    kids = os.listdir(tmp)
    src = os.path.join(tmp, kids[0]) if strip_single_top and len(kids) == 1 and os.path.isdir(os.path.join(tmp, kids[0])) else tmp
    os.makedirs(dest, exist_ok=True)
    for k in os.listdir(src):
        shutil.move(os.path.join(src, k), os.path.join(dest, k))
    shutil.rmtree(tmp, ignore_errors=True)


def sha(f):
    h = hashlib.sha256()
    with open(f, 'rb') as fp:
        for b in iter(lambda: fp.read(1 << 20), b''):
            h.update(b)
    return h.hexdigest()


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


def du(d):
    return sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(d) for f in fs if not os.path.islink(os.path.join(r, f)))


def pack(id_, d, meta):
    with open(os.path.join(d, 'pack.json'), 'w', encoding='utf-8') as f:
        json.dump({'id': id_, 'version': V, 'platform': 'win32-x64' if W else 'linux-x64', **meta}, f, ensure_ascii=False, indent=1)
    if not W:
        print(json.dumps({'id': id_, 'dir': d, 'unpacked': du(d)}))
        return
    out = os.path.join(OUT, f'zcraft-pack-{id_}-{V}-win32-x64.7z')
    if os.path.exists(out):
        os.remove(out)
    subprocess.run([SEVEN, 'a', '-t7z', '-mx=7', '-mmt=8', '-bd', out, '.'], cwd=d, check=True, stdout=subprocess.DEVNULL)
    h = sha(out)
    print(json.dumps({'id': id_, 'file': os.path.basename(out), 'size': os.path.getsize(out), 'sha256': h, 'unpacked': du(d)}))
    add_to_manifest(OUT, id_, out, os.path.getsize(out), h, V)


def builtin_discoveries(data):
    for name, ver in (('serial-discovery', '1.4.1'), ('mdns-discovery', '1.0.9')):
        a = os.path.join(D, f'{name}_v{ver}_{"Windows_64bit.zip" if W else "Linux_64bit.tar.gz"}')
        tgt = os.path.join(data, 'packages', 'builtin', 'tools', name, ver)
        extract(a, tgt)
        # 压缩包里是 <name>_<平台>/ 子目录：把可执行文件放到版本目录下，名字统一为 <name>(.exe)
        for k in list(os.listdir(tgt)):
            p = os.path.join(tgt, k)
            if os.path.isdir(p):
                for f in os.listdir(p):
                    shutil.move(os.path.join(p, f), os.path.join(tgt, f))
                os.rmdir(p)


def arduino_common(d):
    cli = os.path.join(D, 'arduino-cli_1.1.1_' + ('Windows_64bit.zip' if W else 'Linux_64bit.tar.gz'))
    extract(cli, d, strip_single_top=False)
    for f in ('LICENSE.txt',):
        if os.path.exists(os.path.join(d, f)):
            os.rename(os.path.join(d, f), os.path.join(d, 'arduino-cli-LICENSE.txt'))
    if W:
        extract(os.path.join(D, 'ctags-v6.2.1-x64.zip'), os.path.join(d, 'ctags'), strip_single_top=False)
    else:
        os.makedirs(os.path.join(d, 'ctags'), exist_ok=True)
        shutil.copy('/usr/bin/ctags-universal' if os.path.exists('/usr/bin/ctags-universal') else '/usr/bin/ctags', os.path.join(d, 'ctags', 'ctags'))
    data = os.path.join(d, 'data')
    os.makedirs(os.path.join(data, 'staging'), exist_ok=True)
    with open(os.path.join(data, 'package_index.json'), 'w') as f:
        json.dump({'packages': []}, f)
    with open(os.path.join(data, 'library_index.json'), 'w') as f:
        json.dump({'libraries': []}, f)
    builtin_discoveries(data)
    os.makedirs(os.path.join(d, 'index'), exist_ok=True)
    return data


def build_avr():
    d = os.path.join(OUT, PLAT, 'arduino-avr')
    shutil.rmtree(d, ignore_errors=True)
    data = arduino_common(d)
    core = os.path.join(data, 'packages', 'arduino', 'hardware', 'avr', '1.8.6')
    shutil.copytree(os.path.join(SRC, 'ArduinoCore-avr'), core, ignore=shutil.ignore_patterns('.git', '.github'))
    gcc = os.path.join(data, 'packages', 'arduino', 'tools', 'avr-gcc', '14.1.0-zc')
    extract(os.path.join(D, 'avr-gcc-14.1.0-x64-windows.zip' if W else 'avr-gcc-14.1.0-x64-linux.tar.bz2'), gcc)
    dude = os.path.join(data, 'packages', 'arduino', 'tools', 'avrdude', '8.0-zc')
    if W:
        tmp = dude + '.x'
        extract(os.path.join(D, 'avrdude-v8.0-windows-x64.zip'), tmp)
        os.makedirs(os.path.join(dude, 'bin'))
        os.makedirs(os.path.join(dude, 'etc'))
        for f in os.listdir(tmp):
            shutil.move(os.path.join(tmp, f), os.path.join(dude, 'etc' if f.endswith('.conf') else 'bin', f))
        shutil.rmtree(tmp)
    idx = {'packages': [{'name': 'arduino', 'maintainer': 'Arduino', 'websiteURL': 'https://www.arduino.cc/', 'email': '', 'help': {'online': ''},
            'platforms': [{'name': 'Arduino AVR Boards', 'architecture': 'avr', 'version': '1.8.6', 'category': 'Arduino', 'url': 'https://zcraft.invalid/ArduinoCore-avr-1.8.6.tar.bz2', 'archiveFileName': 'ArduinoCore-avr-1.8.6.tar.bz2',
                           'checksum': 'SHA-256:' + '0' * 64, 'size': '1', 'boards': [{'name': 'Arduino Uno'}, {'name': 'Arduino Nano'}, {'name': 'Arduino Mega or Mega 2560'}],
                           'toolsDependencies': [{'packager': 'arduino', 'name': 'avr-gcc', 'version': '14.1.0-zc'}, {'packager': 'arduino', 'name': 'avrdude', 'version': '8.0-zc'}]}],
            'tools': [{'name': 'avr-gcc', 'version': '14.1.0-zc', 'systems': []}, {'name': 'avrdude', 'version': '8.0-zc', 'systems': []}]}]}
    with open(os.path.join(d, 'index', 'package_zcraft_avr_index.json'), 'w') as f:
        json.dump(idx, f, indent=1)
    pack('arduino-avr', d, {'components': [
        {'name': 'arduino-cli', 'version': '1.1.1', 'source': 'https://github.com/arduino/arduino-cli', 'license': 'GPL-3.0'},
        {'name': 'Arduino AVR Boards（ArduinoCore-avr）', 'version': '1.8.6', 'source': 'https://github.com/arduino/ArduinoCore-avr', 'license': 'LGPL-2.1'},
        {'name': 'AVR GCC（Zak Kemble 构建）', 'version': '14.1.0', 'source': 'https://github.com/ZakKemble/avr-gcc-build', 'license': 'GPL-3.0 / avr-libc BSD'},
        {'name': 'avrdude', 'version': '8.0', 'source': 'https://github.com/avrdudes/avrdude', 'license': 'GPL-2.0'},
        {'name': 'Universal Ctags', 'version': '6.2.1', 'source': 'https://github.com/universal-ctags/ctags-win32', 'license': 'GPL-2.0'},
        {'name': 'serial-discovery / mdns-discovery', 'version': '1.4.1 / 1.0.9', 'source': 'https://github.com/arduino', 'license': 'GPL-3.0'},
    ]})


def build_esp32():
    d = os.path.join(OUT, PLAT, 'esp32')
    shutil.rmtree(d, ignore_errors=True)
    data = arduino_common(d)
    core = os.path.join(data, 'packages', 'esp32', 'hardware', 'esp32', '3.0.7')
    extract(os.path.join(DL, 'esp32-3.0.7.zip'), core)
    idx = json.load(open(os.path.join(DL, 'esp32_index.json')))
    p = idx['packages'][0]
    p['platforms'] = [x for x in p['platforms'] if x['version'] == '3.0.7']
    keep = {'esp32-arduino-libs', 'esp-x32', 'esp-xs3', 'esp-rv32', 'esptool_py', 'mkspiffs', 'mklittlefs'}
    deps = [t for t in p['platforms'][0]['toolsDependencies'] if t['name'] in keep]
    p['platforms'][0]['toolsDependencies'] = deps
    ver = {t['name']: t['version'] for t in deps}
    p['tools'] = [t for t in p['tools'] if t['name'] in keep and t['version'] == ver[t['name']]]
    with open(os.path.join(d, 'index', 'esp32_index_zc.json'), 'w') as f:
        json.dump(idx, f, indent=1)
    host = 'x86_64-mingw32' if W else 'x86_64-pc-linux-gnu'
    for t in p['tools']:
        s = next((s for s in t['systems'] if s['host'] == host), None)
        if not s:
            continue
        a = os.path.join(D, s['archiveFileName'])
        if not os.path.exists(a):
            a = os.path.join(DL, 'win' if W else 'linux', s['archiveFileName'])
        tgt = os.path.join(data, 'packages', 'esp32', 'tools', t['name'], t['version'])
        extract(a, tgt)
        if t['name'] == 'esp32-arduino-libs':
            for chip in os.listdir(tgt):
                if os.path.isdir(os.path.join(tgt, chip)) and chip not in ('esp32', 'esp32s3', 'esp32c3'):
                    shutil.rmtree(os.path.join(tgt, chip))
    # 只保留 ESP32 / S3 / C3 三块板子的菜单（其余芯片的编译库没有打包）
    pack('esp32', d, {'chips': ['esp32', 'esp32s3', 'esp32c3'], 'components': [
        {'name': 'arduino-cli', 'version': '1.1.1', 'source': 'https://github.com/arduino/arduino-cli', 'license': 'GPL-3.0'},
        {'name': 'Arduino ESP32 开发板支持（arduino-esp32）', 'version': '3.0.7', 'source': 'https://github.com/espressif/arduino-esp32', 'license': 'LGPL-2.1'},
        {'name': 'ESP-IDF 预编译库（esp32-arduino-libs，仅 ESP32 / S3 / C3）', 'version': 'idf-release_v5.1-632e0c2a', 'source': 'https://github.com/espressif/esp32-arduino-lib-builder', 'license': 'Apache-2.0'},
        {'name': 'Xtensa / RISC-V 编译器（crosstool-NG esp-12.2.0_20230208）', 'version': '2302', 'source': 'https://github.com/espressif/crosstool-NG', 'license': 'GPL-3.0'},
        {'name': 'esptool', 'version': '4.6', 'source': 'https://github.com/espressif/esptool', 'license': 'GPL-2.0'},
        {'name': 'Universal Ctags', 'version': '6.2.1', 'source': 'https://github.com/universal-ctags/ctags-win32', 'license': 'GPL-2.0'},
    ]})


def build_c51():
    d = os.path.join(OUT, PLAT, 'c51')
    shutil.rmtree(d, ignore_errors=True)
    extract(os.path.join(D, 'sdcc-mcs51-i586-mingw32msvc-20220422-13407_2.tar.bz2' if W else 'sdcc-mcs51-amd64-ubuntu20.04-linux2.5-20220422-13407_2.tar.bz2'), os.path.join(d, 'sdcc'))
    # 注意：保持 SDCC 原有目录布局（Windows 版 bin/include/lib；Linux 版 bin/share/sdcc），sdcc 按相对自身的路径找头文件和库
    if W:
        extract(os.path.join(D, 'cpython-3.12.7-win64-install_only.tar.gz'), os.path.join(d, 'python'))
        # 精简：stcgal 只需要标准库和 pyserial，去掉图形界面、测试、文档等
        py = os.path.join(d, 'python')
        for rel in ('tcl', 'Lib/test', 'Lib/idlelib', 'Lib/tkinter', 'Lib/turtledemo', 'Lib/ensurepip', 'Lib/lib2to3', 'Lib/pydoc_data', 'include', 'libs', 'Scripts', 'Lib/site-packages/pip'):
            shutil.rmtree(os.path.join(py, rel), ignore_errors=True)
        for f in os.listdir(os.path.join(py, 'DLLs')):
            if f.startswith(('_tkinter', 'tcl', 'tk')):
                os.remove(os.path.join(py, 'DLLs', f))
    lib = os.path.join(d, 'pylib')
    os.makedirs(lib)
    for whl in sorted(os.listdir(os.path.join(DL, 'wheels'))):
        with zipfile.ZipFile(os.path.join(DL, 'wheels', whl)) as z:
            z.extractall(lib)
    pack('c51', d, {'components': [
        {'name': 'SDCC（MCS-51 精简构建，取自 ch55xduino 项目发布）', 'version': '4.2.2 #13407', 'source': 'https://github.com/DeqingSun/ch55xduino/releases/tag/0.0.17', 'license': 'GPL-2.0（运行库带链接例外）'},
        {'name': 'Python（python-build-standalone，已精简）', 'version': '3.12.7', 'source': 'https://github.com/astral-sh/python-build-standalone', 'license': 'PSF-2.0'},
        {'name': 'stcgal', 'version': '1.10', 'source': 'https://github.com/grigorig/stcgal', 'license': 'MIT'},
        {'name': 'pyserial / tqdm / pyusb', 'version': '3.5 / 4.70.1 / 1.3.1', 'source': 'https://pypi.org/', 'license': 'BSD / MIT+MPL-2.0 / BSD'},
    ]})


os.makedirs(os.path.join(OUT, PLAT), exist_ok=True)
for name, fn in (('c51', build_c51), ('arduino-avr', build_avr), ('esp32', build_esp32)):
    if not ONLY or name in ONLY:
        fn()
