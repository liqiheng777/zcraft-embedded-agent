# 生成测试用的"参考手册"PDF（版式仿照 ST 参考手册的寄存器小节；内容是虚构的测试数据，不是任何原厂手册）
# 用法：python3 make.py rm-test.pdf
import sys
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont

pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
c = canvas.Canvas(sys.argv[1], pagesize=A4)
W, H = A4
PAGES = [
    ['Contents', '27 Universal synchronous asynchronous receiver transmitter (USART) . . . 780',
     '27.6.3 Baud rate register (USART_BRR) . . . 820', '9.2.1 Port configuration register low (GPIOx_CRL) (x=A..G) . . . 171'],
    ['9 General-purpose and alternate-function I/Os (GPIOs and AFIOs)', '9.2 GPIO registers',
     '9.2.1 Port configuration register low (GPIOx_CRL) (x=A..G)', 'Address offset: 0x00', 'Reset value: 0x4444 4444',
     'Bits 31:30, 27:26, 23:22, 19:18, 15:14, 11:10, 7:6, 3:2', 'Bits 31:30 CNF7[1:0]: Port x configuration bits (y= 0 .. 7)',
     'These bits are written by software to configure the corresponding I/O port.', 'In input mode (MODE[1:0]=00):',
     'Bits 29:28 MODE7[1:0]: Port x mode bits (y= 0 .. 7)', 'These bits are written by software to configure the corresponding I/O port.',
     '00: Input mode (reset state)', '01: Output mode, max speed 10 MHz.'],
    ['9.2.4 Port output data register (GPIOx_ODR) (x=A..G)', 'Address offset: 0x0C', 'Reset value: 0x0000 0000',
     'Bits 31:16 Reserved, must be kept at reset value.', 'Bits 15:0 ODRy: Port output data (y= 0 .. 15)',
     'These bits can be read and written by software and can be accessed in Word mode only.'],
    ['27.6 USART registers', '27.6.3 Baud rate register (USART_BRR)', 'Note: The baud counters stop counting if the TE or RE bits are disabled respectively.',
     'Address offset: 0x08', 'Reset value: 0x0000 0000', 'Bits 31:16 Reserved, must be kept at reset value.',
     'Bits 15:4 DIV_Mantissa[11:0]: mantissa of USARTDIV', 'These 12 bits define the mantissa of the USART Divider (USARTDIV)',
     'Bits 3:0 DIV_Fraction[3:0]: fraction of USARTDIV', 'These 4 bits define the fraction of the USART Divider (USARTDIV)'],
    ['27.6.8 USART register map', 'Offset Register 31 30 29 ... 0', '0x00 USART_SR Reserved CTS LBD TXE TC RXNE', '0x08 USART_BRR Reserved DIV_Mantissa DIV_Fraction',
     'Baud rate generation: Tx/Rx baud = fCK / (16 * USARTDIV)'],
    ['25.4.3 波特率寄存器（USART_BAUD）', '偏移地址：0x08', '复位值：0x0000 0000', '该寄存器只有在 UEN=0 时才能写入。',
     'Bits Fields Descriptions', '31:16 保留 必须保持复位值。', '15:4 INTDIV[11:0] 波特率分频系数的整数部分', '3:0 FRADIV[3:0] 波特率分频系数的小数部分'],
]
for i, lines in enumerate(PAGES, 1):
    y = H - 60
    for ln in lines:
        heading = ln[:1].isdigit() and ('(' in ln or '（' in ln) and '. .' not in ln
        c.setFont('STSong-Light', 12 if heading else 9.5)
        if any(ch in ln for ch in '寄存器偏移复位值该保留波特'):
            c.setFont('STSong-Light', 12 if heading else 9.5)
        else:
            c.setFont('Helvetica-Bold' if heading else 'Helvetica', 12 if heading else 9.5)
        # 字段行：位号、字段名分两段写（模拟原手册的表格列）
        if ln.startswith('Bits ') and ':' in ln[5:] and ' ' in ln[5:]:
            head, rest = ln.split(' ', 2)[:2], ln.split(' ', 2)[2]
            c.drawString(60, y, head[0] + ' ' + head[1])
            c.drawString(120, y, rest)
        else:
            c.drawString(60, y, ln)
        y -= 20 if heading else 14
    c.setFont('Helvetica', 8)
    c.drawString(60, 30, 'RM9999 Rev 3')
    c.drawString(W - 100, 30, f'{i}/{len(PAGES)}')
    c.showPage()
c.save()
