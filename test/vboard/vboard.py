#!/usr/bin/env python3
"""
虚拟开发板（仅用于测试 ZCraft 的硬件闭环，不是产品功能）。

- 用 QEMU 的 stm32vldiscovery 机型（STM32F100RB，Cortex-M3）真实运行编译出的固件；
- 固件的 USART1 输出接到一个固定的虚拟串口 <dir>/ttyZC，ZCraft 的串口助手打开它，就像打开开发板的 USB 转串口；
- 模拟的 pyocd（同目录下的 pyocd 脚本）"下载"时通过 <dir>/ctl.sock 通知这里：停掉旧程序，用新的 .hex 重新启动 QEMU（相当于下载后复位运行）；
- 局限：QEMU 不模拟 RCC / GPIO / ADC，波特率设置也不影响输出；固件只能用寄存器方式操作 USART1。

用法：python3 vboard.py --dir /tmp/vboard
"""
import argparse, json, os, pty, select, signal, socket, subprocess, sys, time, tty

ap = argparse.ArgumentParser()
ap.add_argument('--dir', default='/tmp/vboard')
ap.add_argument('--machine', default='stm32vldiscovery')
a = ap.parse_args()
D = a.dir
os.makedirs(D, exist_ok=True)
LOG = open(os.path.join(D, 'board.log'), 'a', buffering=1)
def log(*x): LOG.write(time.strftime('%H:%M:%S ') + ' '.join(str(i) for i in x) + '\n')

# 1. 固定的虚拟串口（ZCraft 一侧）
master, slave = pty.openpty()
tty.setraw(slave)
link = os.path.join(D, 'ttyZC')
try: os.unlink(link)
except FileNotFoundError: pass
os.symlink(os.ttyname(slave), link)
# 2. QEMU 串口连接用的 unix socket（QEMU 作客户端，重启后自动重连）
uart_path = os.path.join(D, 'uart.sock')
ctl_path = os.path.join(D, 'ctl.sock')
for p in (uart_path, ctl_path):
    try: os.unlink(p)
    except FileNotFoundError: pass
uart_srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); uart_srv.bind(uart_path); uart_srv.listen(4)
ctl_srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); ctl_srv.bind(ctl_path); ctl_srv.listen(4)
uart = None
qemu = None
flashed = {'count': 0, 'file': '', 'at': 0}

def stop_qemu():
    global qemu, uart
    if qemu and qemu.poll() is None:
        qemu.terminate()
        try: qemu.wait(3)
        except subprocess.TimeoutExpired: qemu.kill()
    qemu = None
    if uart:
        try: uart.close()
        except Exception: pass
        uart = None

def start_qemu(hexfile):
    global qemu
    qemu = subprocess.Popen(['qemu-system-arm', '-M', a.machine, '-device', 'loader,file=' + hexfile,
                             '-display', 'none', '-monitor', 'none',
                             '-chardev', 'socket,id=u1,path=' + uart_path + ',reconnect=1', '-serial', 'chardev:u1'],
                            stdout=LOG, stderr=LOG)
    log('启动 QEMU', qemu.pid, hexfile)

def handle_ctl(conn):
    data = b''
    conn.settimeout(5)
    try:
        while not data.endswith(b'\n'):
            chunk = conn.recv(4096)
            if not chunk: break
            data += chunk
        req = json.loads(data.decode() or '{}')
        if req.get('op') == 'flash':
            f = req.get('file', '')
            if not os.path.isfile(f): resp = {'ok': False, 'error': '文件不存在：' + f}
            else:
                stop_qemu(); start_qemu(f)
                flashed.update(count=flashed['count'] + 1, file=f, at=time.time())
                resp = {'ok': True, 'flash_count': flashed['count']}
        elif req.get('op') == 'status':
            resp = {'ok': True, 'running': bool(qemu and qemu.poll() is None), **flashed, 'tty': link}
        else:
            resp = {'ok': False, 'error': '未知操作'}
    except Exception as e:
        resp = {'ok': False, 'error': str(e)}
    log('控制', json.dumps(resp, ensure_ascii=False))
    try: conn.sendall((json.dumps(resp) + '\n').encode())
    except Exception: pass
    conn.close()

def shutdown(*_):
    stop_qemu()
    for p in (uart_path, ctl_path, link):
        try: os.unlink(p)
        except Exception: pass
    sys.exit(0)
signal.signal(signal.SIGTERM, shutdown); signal.signal(signal.SIGINT, shutdown)
open(os.path.join(D, 'ready'), 'w').write(str(os.getpid()))
log('虚拟开发板就绪', link)

while True:
    rs = [uart_srv, ctl_srv, master] + ([uart] if uart else [])
    r, _, _ = select.select(rs, [], [], 1.0)
    for s in r:
        if s is ctl_srv:
            c, _ = ctl_srv.accept(); handle_ctl(c)
        elif s is uart_srv:
            c, _ = uart_srv.accept()
            if uart: uart.close()
            uart = c; log('QEMU 串口已连接')
        elif s is master:
            try: d = os.read(master, 4096)
            except OSError: d = b''
            if d and uart:
                try: uart.sendall(d)       # ZCraft → 开发板（USART1 接收）
                except Exception: pass
        elif s is uart:
            try: d = uart.recv(4096)
            except Exception: d = b''
            if not d: uart.close(); uart = None; continue
            os.write(master, d)            # 开发板 USART1 → ZCraft
