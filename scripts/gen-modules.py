# 生成 app/src/kb/modules.json（1.8.0 任务 09）：模块资料目录。
# 已有 modules.md 的 25 个小节保留原文（doc 字段指向小节标题），这里补上结构化字段和中英文检索别名；
# 新增条目的关键参数来自各自的原厂数据手册（source 字段），没有驱动的标明"只有资料"。
import json, re, os
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'src')
md = open(os.path.join(ROOT, 'kb', 'modules.md'), encoding='utf-8').read()
SECS = re.findall(r'\n### (.+)', md)

def M(id, name, cat, models, aliases, iface, supply, logic, wiring, notes, source, platforms='STM32 / 51 / ESP32 / Arduino', driver=None, doc=None, sub=''):
    return dict(id=id, name=name, category=cat, sub=sub, models=models, aliases=aliases, interface=iface, supply=supply, logic=logic, wiring=wiring, notes=notes, source=source, platforms=platforms, driver=driver, doc=doc)

E = []
# ---------- 已有 modules.md 小节（补结构化字段和别名；参数见原小节） ----------
def doc(prefix):
    s = [x for x in SECS if x.startswith(prefix)]
    assert s, prefix
    return s[0]
E += [
 M('oled_ssd1306', '0.96 寸 OLED（SSD1306）', '显示', 'SSD1306 128×64（I2C 4 针 / SPI 7 针）', ['oled', 'ssd1306', '0.96', '屏幕', '显示屏', 'i2c oled'], 'I2C（地址 0x3C / 0x3D）或 SPI', '3.3–5 V（模块自带稳压，以模块丝印为准）', '3.3 V', 'VCC、GND、SCL、SDA', ['1.3 寸外观相似的屏多为 SH1106，显存列偏移 2，用 SSD1306 程序会花屏'], 'Solomon Systech SSD1306 数据手册', driver='oled', doc=doc('0.96')),
 M('lcd1602', 'LCD1602 字符屏', '显示', 'HD44780 兼容 16×2', ['lcd1602', '1602', 'hd44780', '液晶', '字符屏'], '并口（4 位 / 8 位）；带 PCF8574 转接板时为 I2C', '5 V', '5 V（3.3 V 单片机写入一般可用，读忙标志需注意电平）', 'RS、RW、E、D4–D7，V0 接电位器调对比度', ['不显示多半是 V0 对比度没调'], 'Hitachi HD44780U 数据手册', driver='lcd1602', doc=doc('LCD1602')),
 M('tft_spi', 'TFT 彩屏（ST7735 / ST7789 / ILI9341）', '显示', 'ST7735S 1.8″、ST7789 1.3″/1.54″、ILI9341 2.4″/2.8″', ['tft', 'st7735', 'st7789', 'ili9341', '彩屏', 'lcd 彩屏'], 'SPI', '3.3 V（部分模块可 5 V 供电）', '3.3 V', 'SCK、MOSI、CS、DC、RST、BL', ['不同驱动 IC 初始化序列不同，按屏幕实际 IC 选程序'], '各驱动 IC 数据手册（Sitronix / ILITEK）', doc=doc('TFT')),
 M('dht11', 'DHT11 / DHT22 温湿度', '传感器', 'DHT11、DHT22（AM2302）', ['dht11', 'dht22', 'am2302', '温湿度', 'humidity'], '单总线（专有时序）', '3.3–5.5 V', '与供电相同', 'VCC、DATA（4.7–10 kΩ 上拉）、GND', ['两次读取间隔 DHT11 ≥ 1 s、DHT22 ≥ 2 s'], 'Aosong DHT11 / AM2302 说明书', driver='dht11', doc=doc('DHT11'), sub='温湿度'),
 M('ds18b20', 'DS18B20 温度', '传感器', 'DS18B20（TO-92 / 防水探头）', ['ds18b20', '18b20', '温度', '单总线', 'onewire', '1-wire'], '1-Wire', '3.0–5.5 V', '与供电相同', 'DQ 接 4.7 kΩ 上拉', ['12 位转换最长 750 ms'], 'Maxim / ADI DS18B20 数据手册', driver='ds18b20', doc=doc('DS18B20'), sub='温度'),
 M('hcsr04', 'HC-SR04 超声波测距', '传感器', 'HC-SR04（5 V）；3.3 V 版本有 RCWL-9610 等', ['hcsr04', 'hc-sr04', 'sr04', '超声波', '测距', 'ultrasonic'], 'Trig / Echo 脉冲', '5 V', 'Echo 输出 5 V：接 3.3 V 单片机要分压', 'VCC、Trig、Echo、GND', ['Echo 高电平时间 ×声速 /2 = 距离'], '模块厂家说明书', driver='hcsr04', doc=doc('HC-SR04'), sub='测距'),
 M('mpu6050', 'MPU6050 六轴姿态（加速度 + 陀螺仪）', '传感器', 'MPU-6050（GY-521 模块）', ['mpu6050', 'mpu-6050', 'gy-521', 'gy521', '六轴', '陀螺仪', '加速度计', '姿态', 'imu', 'gyro'], 'I2C（0x68；AD0 接高为 0x69）', '模块 3.3–5 V（板载 LDO）；芯片 VDD 2.375–3.46 V', '3.3 V', 'VCC、GND、SCL、SDA；INT 可接中断', ['上电默认睡眠，写 PWR_MGMT_1=0 唤醒', 'WHO_AM_I（0x75）读到 0x68'], 'InvenSense MPU-6000/MPU-6050 Product Specification Rev 3.4、Register Map Rev 4.2', driver='mpu6050', doc=doc('MPU6050'), sub='姿态'),
 M('bh1750', 'BH1750 光照', '传感器', 'BH1750FVI（GY-30 / GY-302 模块）', ['bh1750', 'gy-30', 'gy30', 'gy-302', '光照', '光强', 'lux'], 'I2C（ADDR 低 0x23 / 高 0x5C）', '模块 3.3–5 V', '3.3 V', 'VCC、GND、SCL、SDA、ADDR', ['高分辨率模式单次测量约 120 ms'], 'ROHM BH1750FVI 数据手册', driver='bh1750', doc=doc('BH1750'), sub='光照'),
 M('aht20', 'AHT20 温湿度', '传感器', 'AHT20（常与 BMP280 做在一块板上）', ['aht20', 'aht10', 'aht21', '温湿度'], 'I2C（0x38）', '2.2–5.5 V', '与供电相同', 'VCC、GND、SCL、SDA', ['上电后等 40 ms 再读状态'], 'Aosong AHT20 数据手册', driver='aht20', doc=doc('AHT20'), sub='温湿度'),
 M('bmp280', 'BMP280 气压 / 温度', '传感器', 'BMP280（注意与 BME280 区分）', ['bmp280', 'bme280', '气压', '海拔', 'pressure'], 'I2C（0x76 / 0x77）或 SPI', '模块 3.3 V（部分带 LDO 可 5 V）', '3.3 V', 'VCC、GND、SCL、SDA；SDO 选地址', ['芯片 ID：BMP280=0x58，BME280=0x60'], 'Bosch BMP280 数据手册', driver='bmp280', doc=doc('BMP280'), sub='气压'),
 M('at24c02', 'AT24C02 EEPROM', '存储', 'AT24C02（256 字节）', ['at24c02', '24c02', 'eeprom', '存储'], 'I2C（0x50–0x57，由 A0–A2 决定）', '1.7–5.5 V（视型号）', '与供电相同', 'VCC、GND、SCL、SDA、WP', ['页写 8 字节，写完等 5 ms'], 'Microchip AT24C02C 数据手册', driver='at24c02', doc=doc('AT24C02')),
 M('ir_rx_nec', '红外接收头 + 遥控（NEC）', '通信', 'HS0038B、VS1838B（38 kHz 一体化接收头）', ['红外', '红外接收', '红外遥控', 'ir', 'ir receiver', 'vs1838', 'hs0038', 'nec', '遥控器'], '数字解调输出（低电平有效）', '2.7–5.5 V（视型号）', '与供电相同', 'OUT 接外部中断 / 输入捕获引脚', ['不同于红外避障 / 循迹 / 人体感应模块，那些是另外的器件，见对应条目'], 'Vishay TSOP / HS0038 系列数据手册', driver='ir_nec', doc=doc('红外接收头'), sub='红外遥控'),
 M('servo', 'SG90 / MG996R 舵机', '执行器', 'SG90（9 g）、MG996R', ['舵机', 'sg90', 'mg996r', 'servo'], '50 Hz PWM，0.5–2.5 ms 脉宽', '4.8–6 V（单独供电）', '3.3 V PWM 一般可驱动', '红 VCC、棕 GND、橙 信号', ['不要用单片机板 5 V 直接带多个舵机'], '模块厂家说明书', driver='servo', doc=doc('SG90')),
 M('tb6612', 'TB6612FNG 双路电机驱动', '执行器', 'TB6612FNG', ['tb6612', '电机驱动', 'motor driver', '直流电机'], 'PWM + 方向 IO', 'VM ≤ 15 V，VCC 2.7–5.5 V', '与 VCC 相同', 'PWMA/AIN1/AIN2、PWMB/BIN1/BIN2、STBY 拉高', ['STBY 忘记拉高电机不转'], 'Toshiba TB6612FNG 数据手册', driver='tb6612', doc=doc('TB6612')),
 M('l298n', 'L298N 电机驱动', '执行器', 'L298N 模块', ['l298n', 'l298', '电机驱动'], 'PWM（ENA/ENB）+ IN1–IN4', '电机 5–35 V；逻辑 5 V', '5 V（3.3 V 高电平通常可识别）', 'IN1–IN4、ENA/ENB（去掉跳帽接 PWM）', ['压降约 2 V，发热大'], 'ST L298 数据手册', doc=doc('L298N')),
 M('stepper_28byj', '28BYJ-48 步进电机 + ULN2003', '执行器', '28BYJ-48（5 V）+ ULN2003 驱动板', ['28byj', '28byj-48', 'uln2003', '步进电机', 'stepper'], '4 路 IO（四相八拍）', '5 V', '3.3 / 5 V', 'IN1–IN4', ['减速比约 1:64，转一圈约 4096 拍（八拍）'], '模块厂家说明书', doc=doc('28BYJ')),
 M('relay', '继电器模块', '执行器', '1 / 2 / 4 路 5 V 继电器模块（光耦隔离 / 不隔离）', ['继电器', 'relay'], 'IO（高 / 低电平触发看模块跳线）', '5 V（线圈）', '3.3 V 触发需确认模块是否支持', 'IN、VCC、GND；JD-VCC 隔离供电', ['控制市电注意安全'], '模块厂家说明书', doc=doc('继电器')),
 M('ws2812', 'WS2812B 灯带', '执行器', 'WS2812B', ['ws2812', 'ws2812b', 'neopixel', '灯带', 'rgb'], '单线 800 kHz 时序', '5 V', '高电平需 ≥ 0.7×VDD（3.3 V 驱动 5 V 灯带可能不稳，可加电平转换）', 'DIN、5 V、GND', ['每颗满白约 60 mA'], 'Worldsemi WS2812B 数据手册', driver='ws2812', doc=doc('WS2812')),
 M('hc05', 'HC-05 / HC-06 蓝牙串口（经典蓝牙 SPP）', '通信', 'HC-05（主从一体）、HC-06（仅从机）', ['蓝牙', 'bluetooth', 'hc05', 'hc-05', 'hc06', 'hc-06', 'spp', '蓝牙串口'], 'UART（透传）', '模块底板 3.6–6 V；核心板 3.3 V', 'RX 为 3.3 V，5 V 单片机 TX 建议分压', 'TXD↔RXD 交叉，EN / KEY 进 AT 模式', ['经典蓝牙 SPP：苹果手机不支持，需用 BLE 模块', 'AT 指令以模块厂家手册为准'], '模块厂家说明书', doc=doc('HC-05'), sub='经典蓝牙'),
 M('esp01s_at', 'ESP8266 / ESP-01S（AT 固件）', '通信', 'ESP-01S', ['esp8266', 'esp-01', 'esp-01s', 'wifi', 'at 固件'], 'UART（AT 指令）', '3.3 V，峰值电流约 300 mA', '3.3 V（不耐 5 V）', 'TX、RX、EN 拉高、3V3 独立供电', ['供电不足会反复重启'], 'Espressif ESP8266 AT 指令集', doc=doc('ESP8266')),
 M('w25q', 'W25Q 系列 SPI Flash', '存储', 'W25Q32 / W25Q64 / W25Q128', ['w25q', 'w25q64', 'w25q128', 'spi flash', 'flash'], 'SPI', '2.7–3.6 V', '3.3 V', 'CS、CLK、DI、DO、WP、HOLD', ['写前先擦除（扇区 4 KB）'], 'Winbond W25Q64JV 数据手册', doc=doc('W25Q')),
 M('nrf24l01', 'NRF24L01 2.4 GHz 无线', '通信', 'nRF24L01+（含 PA+LNA 版本）', ['nrf24l01', 'nrf24', '2.4g', '无线'], 'SPI', '1.9–3.6 V（不能接 5 V）', 'IO 耐 5 V（以手册为准）', 'CE、CSN、SCK、MOSI、MISO、IRQ', ['电源处并 10 µF 电容，PA 版电流更大'], 'Nordic nRF24L01+ Product Specification', doc=doc('NRF24L01')),
 M('key', '按键', '输入', '轻触按键', ['按键', 'key', 'button', '消抖'], 'IO', '—', '—', '一端接 IO（上拉），一端接 GND', ['机械抖动 5–20 ms'], '—', driver='key', doc=doc('按键')),
 M('keypad4x4', '4×4 矩阵键盘', '输入', '4×4 薄膜 / 按键矩阵', ['矩阵键盘', '4x4', 'keypad'], '8 路 IO 行列扫描', '—', '—', '4 行 + 4 列', ['行输出、列输入上拉，逐行扫描'], '—', doc=doc('4×4')),
 M('ec11', '旋转编码器（EC11）', '输入', 'EC11', ['编码器', 'ec11', 'encoder', '旋钮'], 'A / B 正交 + 按键', '—', '—', 'A、B 接 IO（上拉），C 接 GND', ['STM32 可用定时器编码器模式'], 'ALPS EC11 规格书', doc=doc('旋转编码器')),
]
assert len(E) == len(SECS), (len(E), len(SECS))
# ---------- 1.8.0 新增（只有资料，没有内置驱动；参数来自原厂资料） ----------
N = [
 # 红外类：与红外遥控是不同器件
 M('ir_obstacle', '红外避障模块（FC-51 类）', '传感器', '红外对管 + LM393 比较器（FC-51 等）', ['红外避障', '避障', 'fc-51', 'fc51', 'ir obstacle', '红外对管'], '数字输出（检测到障碍物时低电平，模块上有指示灯）', '3.3–5 V', '与供电相同', 'VCC、GND、OUT；电位器调检测距离', ['距离受物体颜色和环境光影响，一般只有几厘米', '黑色物体反射弱，可能检测不到'], 'TI LM393 数据手册；模块厂家说明', sub='红外避障'),
 M('tcrt5000', 'TCRT5000 红外循迹', '传感器', 'TCRT5000 反射式光电传感器（单路 / 多路循迹板）', ['循迹', '红外循迹', 'tcrt5000', '巡线', 'line tracking'], '数字输出（LM393 比较）或模拟输出', '3.3–5 V（模块）', '与供电相同', 'VCC、GND、DO / AO', ['检测距离约 1–8 mm（以数据手册为准），装得离地面太高会失灵', '黑线吸收红外：输出电平随模块电路而定，先实测'], 'Vishay TCRT5000 数据手册', sub='红外循迹'),
 M('hcsr501', 'HC-SR501 人体红外（热释电）', '传感器', 'HC-SR501（BISS0001 + 热释电传感器）', ['人体感应', '人体红外', '热释电', 'pir', 'hc-sr501', 'sr501', 'hcsr501'], '数字输出（有人时高电平）', '4.5–20 V（直流）', '输出高电平约 3.3 V', 'VCC、OUT、GND；两个电位器调延时和灵敏度，跳线选可重复触发', ['上电后约 1 分钟初始化，期间可能误触发', '对静止的人不敏感，只检测移动'], 'BISS0001 数据手册；HC-SR501 模块说明', sub='人体感应'),
 M('ir_tx', '红外发射管（遥控发射）', '执行器', '940 nm 红外 LED（如 IR333）+ 三极管驱动', ['红外发射', '红外 led', 'ir led', 'ir transmitter', '遥控发射'], '38 kHz 载波（定时器 PWM）调制', '取决于驱动电路', '—', 'PWM 引脚 → 三极管 → 红外 LED + 限流电阻', ['单片机 IO 直接驱动电流不够，距离很近', '发码格式与接收端协议（NEC 等）一致'], 'Everlight IR333 数据手册', sub='红外遥控'),
 # 蓝牙类
 M('hm10', 'HM-10 BLE 蓝牙 4.0', '通信', 'HM-10（TI CC2541）', ['hm10', 'hm-10', 'ble', '蓝牙4.0', '低功耗蓝牙', 'cc2541', 'bluetooth le'], 'UART 透传（BLE GATT 服务）', '模块底板 3.3–6 V；核心板 3.3 V', '3.3 V', 'TXD↔RXD 交叉', ['BLE，不是经典蓝牙：电脑 / 安卓的"蓝牙串口"SPP 应用连不上，需要 BLE 调试 App', '市面上有很多兼容板（固件不同），AT 指令以实际模块手册为准'], 'TI CC2541 数据手册；HM-10 模块手册', sub='低功耗蓝牙（BLE）'),
 M('jdy31', 'JDY-31 蓝牙串口（SPP）', '通信', 'JDY-31', ['jdy31', 'jdy-31', '蓝牙', 'spp', '蓝牙串口'], 'UART 透传（经典蓝牙 SPP）', '3.6–6 V（底板）', '3.3 V', 'TXD↔RXD 交叉', ['只做从机；苹果手机不支持 SPP'], 'JDY-31 模块手册（深圳嘉达优）', sub='经典蓝牙'),
 M('esp32_ble', 'ESP32 自带蓝牙（经典蓝牙 + BLE）', '通信', 'ESP32（经典蓝牙 + BLE）、ESP32-S3 / C3（只有 BLE）', ['esp32 蓝牙', 'esp32 ble', 'bluetooth serial'], '片上', '—', '—', '无需外接模块', ['ESP32-S3 / C3 / C6 没有经典蓝牙，不能用 BluetoothSerial（SPP）'], 'Espressif ESP32 / ESP32-S3 / ESP32-C3 技术规格书', platforms='ESP32', sub='片上蓝牙'),
 # 传感器
 M('sht30', 'SHT30 温湿度', '传感器', 'SHT30 / SHT31（GY-SHT30 模块）', ['sht30', 'sht31', 'sht3x', '温湿度'], 'I2C（0x44；ADDR 接高 0x45）', '2.15–5.5 V', '与供电相同', 'VCC、GND、SCL、SDA', ['单次测量命令后要等待转换完成（高重复性约 15 ms）', '数据带 CRC-8 校验'], 'Sensirion SHT3x-DIS 数据手册', sub='温湿度'),
 M('max30102', 'MAX30102 心率血氧', '传感器', 'MAX30102', ['max30102', '心率', '血氧', 'spo2', 'heart rate'], 'I2C（0x57）', '芯片 1.8 V 内核 + 3.3 V LED 电源；模块一般带稳压', '模块 I2C 上拉电压以模块为准（有的上拉到 1.8 V）', 'VIN、GND、SCL、SDA、INT', ['部分廉价模块 I2C 上拉到 1.8 V，接 5 V 单片机读不到', '算法需要较高采样率和手指稳定接触'], 'Maxim / ADI MAX30102 数据手册', sub='生理信号'),
 M('hx711', 'HX711 称重（24 位 ADC）', '传感器', 'HX711 + 应变式称重传感器', ['hx711', '称重', '压力传感器', 'load cell', '电子秤'], '两线串行（DOUT、PD_SCK，不是 I2C）', '2.6–5.5 V', '与供电相同', 'DT、SCK、VCC、GND；E+ E- A+ A- 接称重传感器', ['PD_SCK 高电平保持超过 60 µs 会进入掉电', '脉冲数决定下一次的通道和增益（25/26/27 个）'], 'Avia Semiconductor HX711 数据手册', sub='称重'),
 M('mq2', 'MQ-2 烟雾 / 可燃气体', '传感器', 'MQ-2（MQ 系列：MQ-135 空气质量、MQ-7 一氧化碳等是不同传感器）', ['mq2', 'mq-2', '烟雾', '可燃气体', '气体传感器', 'mq135', 'mq-135'], '模拟输出 AO + 比较器数字输出 DO', '5 V（加热丝）', 'AO 最高接近 5 V，接 3.3 V ADC 要分压', 'VCC 5 V、GND、AO / DO', ['加热丝电流较大，需要预热（首次使用建议长时间老化）', '只能做趋势判断，不能当精确浓度计'], 'Hanwei MQ-2 技术资料', sub='气体'),
 M('soil_moisture', '电容式土壤湿度传感器', '传感器', 'Capacitive Soil Moisture Sensor v1.2', ['土壤湿度', '土壤', 'soil', 'soil moisture'], '模拟输出', '3.3–5.5 V（以模块为准）', 'AO 随供电变化', 'VCC、GND、AOUT', ['湿度越高输出电压越低（电容式），需要自己标定干 / 湿两点', '电阻式（叉子形）探针会电解腐蚀，长期使用选电容式'], '模块厂家说明', sub='环境'),
 M('ina219', 'INA219 电流 / 电压 / 功率', '传感器', 'INA219（模块常用 0.1 Ω 采样电阻）', ['ina219', '电流', '功率', 'current sensor', '电压测量'], 'I2C（0x40–0x4F，A0/A1 选择）', '3.0–5.5 V', '与供电相同', 'VCC、GND、SCL、SDA；VIN+ / VIN- 串在被测电路中', ['总线电压最高 26 V', '要先写校准寄存器，电流 / 功率寄存器才有值'], 'TI INA219 数据手册', sub='电量'),
 M('acs712', 'ACS712 霍尔电流', '传感器', 'ACS712-05B / 20A / 30A', ['acs712', '霍尔电流', '电流传感器'], '模拟输出（零电流时约 VCC/2）', '4.5–5.5 V', 'AO 最高接近 5 V', 'VCC 5 V、GND、OUT；被测电流串过螺丝端子', ['灵敏度：5A 版 185 mV/A，20A 版 100 mV/A，30A 版 66 mV/A', '小电流测量噪声明显，需要多次平均'], 'Allegro ACS712 数据手册', sub='电量'),
 M('adxl345', 'ADXL345 三轴加速度', '传感器', 'ADXL345（GY-291 模块）', ['adxl345', 'gy-291', '加速度', 'accelerometer'], 'I2C（SDO 接地 0x53，接高 0x1D）或 SPI', '芯片 2.0–3.6 V（模块带稳压）', '3.3 V', 'VCC、GND、SCL、SDA、CS（I2C 时拉高）', ['DEVID（0x00）读到 0xE5', '上电默认待机，写 POWER_CTL 的 Measure 位开始测量'], 'Analog Devices ADXL345 数据手册', sub='姿态'),
 M('qmc5883l', '电子罗盘（HMC5883L / QMC5883L）', '传感器', 'GY-271 模块（新模块大多是 QMC5883L）', ['罗盘', '电子罗盘', 'hmc5883l', 'qmc5883l', 'gy-271', 'magnetometer', '地磁'], 'I2C（HMC5883L 0x1E；QMC5883L 0x0D）', '模块 3.3–5 V', '3.3 V', 'VCC、GND、SCL、SDA', ['同名 GY-271 模块芯片不同，寄存器完全不同：先扫描 I2C 地址判断', '需要硬铁 / 软铁校准，靠近电机和铁件误差大'], 'Honeywell HMC5883L 数据手册；QST QMC5883L 数据手册', sub='姿态'),
 M('vl53l0x', 'VL53L0X 激光测距（ToF）', '传感器', 'VL53L0X（GY-530 模块）', ['vl53l0x', 'tof', '激光测距', 'laser'], 'I2C（默认 0x29，可软件改地址）', '芯片 2.6–3.5 V（模块带稳压）', '模块以说明为准', 'VCC、GND、SCL、SDA、XSHUT', ['量程约 2 m（受目标反射率和环境光影响）', '多个同时使用：用 XSHUT 逐个上电并改地址', '官方驱动是 ST 的 API（较大），不是简单寄存器读'], 'ST VL53L0X 数据手册', sub='测距'),
 M('max6675', 'MAX6675 K 型热电偶', '传感器', 'MAX6675 + K 型热电偶', ['max6675', '热电偶', 'k型', 'thermocouple', '高温'], 'SPI（只读，SO / SCK / CS）', '3.0–5.5 V', '与供电相同', 'VCC、GND、SCK、CS、SO', ['分辨率 0.25 ℃，测量 0–1024 ℃', '两次读取间隔要大于转换时间（约 0.22 s）', '已停产，新设计可考虑 MAX31855'], 'Maxim MAX6675 数据手册', sub='温度'),
 M('ds3231', 'DS3231 实时时钟', '存储', 'DS3231（ZS-042 模块常带 AT24C32）', ['ds3231', 'rtc', '实时时钟', '时钟模块', 'ds1307'], 'I2C（0x68；板载 AT24C32 为 0x57）', '2.3–5.5 V', '与供电相同', 'VCC、GND、SCL、SDA；纽扣电池', ['时间寄存器是 BCD 码', 'ZS-042 模块的充电电路配不可充电 CR2032 有风险，可去掉充电电阻 / 二极管'], 'Maxim / ADI DS3231 数据手册', sub='时钟'),
 # 显示
 M('tm1637', 'TM1637 四位数码管', '显示', 'TM1637 4 位 0.56″ 数码管模块', ['tm1637', '数码管', '7段', 'seven segment'], '两线（CLK、DIO），类似 I2C 但没有地址，不能挂 I2C 总线', '3.3–5 V', '与供电相同', 'CLK、DIO、VCC、GND', ['数据低位先发（LSB first），和 I2C 相反'], 'Titan Micro TM1637 数据手册', sub='数码管'),
 M('max7219', 'MAX7219 点阵 / 数码管', '显示', 'MAX7219 8×8 点阵（可级联）、8 位数码管', ['max7219', '点阵', '8x8', 'led matrix', '数码管'], '三线串行（DIN、CLK、CS，兼容 SPI）', '4.0–5.5 V', 'VIH 3.5 V：3.3 V 单片机驱动可能不稳，可加电平转换', 'VCC、GND、DIN、CS、CLK；级联 DOUT→DIN', ['上电先关测试模式、设扫描位数和亮度', '多个级联时 CS 拉低期间连续发 N×16 位'], 'Maxim MAX7219 数据手册', sub='点阵'),
 M('lcd12864', 'LCD12864（ST7920）', '显示', '12864 带中文字库（ST7920）', ['12864', 'st7920', 'lcd12864', '中文液晶'], '并口或串口（PSB 选择）', '5 V（也有 3.3 V 版本）', '与供电相同', '串口模式：RS=CS、RW=SID、E=SCLK，PSB 接地', ['自带 GB2312 字库，可直接显示汉字', '绘图模式与文字模式地址排列不同'], 'Sitronix ST7920 数据手册', sub='点阵液晶'),
 M('oled_sh1106', '1.3 寸 OLED（SH1106）', '显示', 'SH1106 128×64', ['sh1106', '1.3寸', '1.3 oled', 'oled'], 'I2C / SPI', '3.3–5 V（模块）', '3.3 V', '同 SSD1306 模块', ['SH1106 显存 132 列，显示要偏移 2 列；没有 SSD1306 的水平寻址模式'], 'Sino Wealth SH1106 数据手册', sub='OLED'),
 # 输入
 M('joystick', '双轴摇杆', '输入', 'PS2 摇杆模块（两个电位器 + 按键）', ['摇杆', 'joystick', '游戏杆'], '两路模拟 + 一路按键', '3.3–5 V', 'AO 随供电', 'VRx、VRy 接 ADC，SW 接 IO（上拉）', ['中位不一定正好在一半，要标定死区'], '模块厂家说明', sub='模拟输入'),
 M('ttp223', 'TTP223 电容触摸按键', '输入', 'TTP223', ['ttp223', '触摸', 'touch'], '数字输出', '2.0–5.5 V', '与供电相同', 'VCC、GND、I/O', ['模块焊盘 A / B 跳线决定点动 / 自锁、高 / 低有效', '上电约 0.5 s 内不要触摸（会自动校准）'], 'Tontek TTP223 数据手册', sub='触摸'),
 # 通信
 M('max485', 'MAX485 RS-485', '通信', 'MAX485 / SP3485（3.3 V 版）', ['rs485', '485', 'max485', 'sp3485', 'modbus'], 'UART + 方向控制（DE / RE）', 'MAX485 5 V；SP3485 3.3 V', '与供电相同', 'RO→RX、DI←TX、DE 与 /RE 接一个 IO', ['半双工：发送前拉高 DE，发完最后一个字节（等 TC 标志）再拉低', '长线两端加 120 Ω 终端电阻'], 'Maxim MAX485 数据手册', sub='有线总线'),
 M('tja1050', 'CAN 收发器（TJA1050 / SN65HVD230）', '通信', 'TJA1050（5 V）、SN65HVD230（3.3 V）', ['can', 'tja1050', 'sn65hvd230', 'can总线'], 'CAN（单片机需有 CAN 控制器）', 'TJA1050 4.75–5.25 V；SN65HVD230 3.3 V', 'TJA1050 TXD 可接受 3.3 V（以手册为准）', 'CAN_TX→TXD、CAN_RX←RXD、CANH / CANL', ['STM32F103 的 CAN 和 USB 共用 SRAM，不能同时用', '总线两端各 120 Ω'], 'NXP TJA1050、TI SN65HVD230 数据手册', platforms='STM32 / ESP32（TWAI）', sub='有线总线'),
 M('sx1278', 'LoRa（SX1278 / Ra-02）', '通信', 'Ai-Thinker Ra-02（SX1278，433 MHz）', ['lora', 'sx1278', 'ra-02', 'ra02', '433'], 'SPI', '3.3 V（不耐 5 V）', '3.3 V', 'NSS、SCK、MOSI、MISO、RESET、DIO0', ['不接天线发射可能损坏模块', '双方频率、扩频因子、带宽、编码率要一致'], 'Semtech SX1276/77/78/79 数据手册', sub='无线'),
 M('w5500', 'W5500 以太网', '通信', 'W5500 模块', ['w5500', '以太网', 'ethernet', '网口', 'tcp'], 'SPI（硬件 TCP/IP 协议栈）', '3.3 V', 'IO 耐 5 V（以手册为准）', 'SCS、SCLK、MOSI、MISO、RST、INT', ['先读 VERSIONR（0x0039）应为 0x04 检查 SPI 通信'], 'WIZnet W5500 Datasheet', sub='有线网络'),
 M('sim800l', 'SIM800L GSM / GPRS', '通信', 'SIM800L', ['sim800', 'sim800l', 'gsm', '短信', '2g'], 'UART（AT 指令）', '3.4–4.4 V，发射峰值电流可达 2 A', 'IO 2.8 V 级（以手册为准），接 5 V 单片机要电平转换', 'VCC（大电流电源 + 大电容）、GND、TXD、RXD', ['供电不足会反复重启——最常见问题', '国内很多地区 2G 网络已退网或逐步退网，使用前确认当地网络'], 'SIMCom SIM800L 硬件设计手册', sub='蜂窝'),
 # 存储
 M('sdcard', 'Micro SD 卡模块', '存储', 'Micro SD 卡槽模块（带 / 不带电平转换）', ['sd卡', 'sd', 'tf卡', 'micro sd', 'fatfs'], 'SPI 模式（或 SDIO）', '模块 5 V 版带 LDO；裸卡槽 3.3 V', '3.3 V', 'CS、SCK、MOSI、MISO', ['初始化阶段 SPI 时钟要低于 400 kHz', '文件系统一般用 FatFs'], 'SD Association Physical Layer Simplified Specification', sub='存储卡'),
 # 执行器
 M('buzzer', '蜂鸣器（有源 / 无源）', '执行器', '有源蜂鸣器、无源蜂鸣器模块', ['蜂鸣器', 'buzzer', '有源蜂鸣器', '无源蜂鸣器'], 'IO（有源）/ PWM（无源）', '3.3–5 V', '模块一般用三极管驱动，低电平或高电平触发看模块', 'VCC、GND、I/O', ['有源：给电平就响，音调固定', '无源：需要 PWM，频率决定音调'], '模块厂家说明', sub='发声'),
 M('a4988', 'A4988 步进电机驱动', '执行器', 'A4988（DRV8825 引脚相似但参数不同）', ['a4988', 'drv8825', '步进驱动', '42步进', 'stepper driver'], 'STEP / DIR 脉冲', 'VMOT 8–35 V；逻辑 VDD 3–5.5 V', '与 VDD 相同', 'STEP、DIR、EN；MS1–MS3 选细分；RESET 与 SLEEP 短接', ['先调 Vref 限流再接电机', 'VMOT 并 100 µF 电容，不要带电插拔电机'], 'Allegro A4988 数据手册', sub='步进'),
 M('mos_irf520', 'MOS 管驱动模块（IRF520 / 逻辑电平 MOS）', '执行器', 'IRF520 模块；逻辑电平可选 IRLZ44N、AO3400 等', ['mos', 'mos管', 'irf520', '水泵', '电磁阀', 'pwm调速'], 'IO / PWM', '负载电源单独供电', 'IRF520 需要约 10 V 栅压才能充分导通，3.3 V 驱动发热严重', 'SIG、VCC、GND；负载接 V+ / V-', ['感性负载（电机、电磁阀）要并续流二极管'], 'Vishay IRF520 数据手册', sub='功率开关'),
]
ids = set()
for e in E + N:
    assert e['id'] not in ids, e['id']; ids.add(e['id'])
out = {'version': '1.8.0', 'note': '模块资料目录。driver 不为空的条目有内置驱动（见驱动的验证等级）；为空的只有资料。参数以 source 列出的原厂资料为准，ZCraft 没有对这些器件做真机测试。', 'modules': E + N}
json.dump(out, open(os.path.join(ROOT, 'kb', 'modules.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print('existing', len(E), 'new', len(N), 'total', len(E) + len(N))
from collections import Counter
print(Counter(e['category'] for e in E + N))
