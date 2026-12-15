'use strict';
/**
 * 1.22.0：物料清单与预算。
 *  - 每个器件给出淘宝、拼多多的搜索链接（用户自己点开看实时价格和店铺）；
 *  - 常见模块给一个"参考价区间"：这是 ZCraft 内置的经验估计（常见零售价，含个人小批量购买），不是实时价格，
 *    结果里明确标注；不认识的器件不编价格，标"未知，请看链接"；
 *  - 汇总成总价区间，和用户的预算比较，超了给出省钱建议的方向（由 AI 结合需求说明）。
 * 不抓取、不登录电商网站，只生成搜索链接。
 */
const fs = require('fs');
const path = require('path');

const REF_DATE = '2026 年';
// [匹配规则, 参考名, 最低价, 最高价]（元 / 个，常见零售价，个人小批量）
const PRICES = [
  [/STM32F103C8T6.*(最小系统|核心板|开发板)|蓝色小板|blue ?pill/i, 'STM32F103C8T6 最小系统板', 10, 22],
  [/STM32F103C8T6|STM32F103C6/i, 'STM32F103C8T6 芯片', 3, 8],
  [/STM32F103(RC|RB|ZE|VE)/i, 'STM32F103 大容量开发板', 25, 80],
  [/STM32F4(01|11)/i, 'STM32F401/411 核心板（黑丸）', 15, 30],
  [/STM32F407/i, 'STM32F407 开发板', 40, 120],
  [/ESP32-?S3/i, 'ESP32-S3 开发板', 25, 45],
  [/ESP32-?C3/i, 'ESP32-C3 开发板', 12, 25],
  [/ESP32/i, 'ESP32 开发板（DevKitC / WROOM）', 18, 35],
  [/ESP8266|NodeMCU|ESP-01/i, 'ESP8266 模块 / NodeMCU', 6, 20],
  [/Arduino ?(Uno)/i, 'Arduino Uno（兼容板）', 18, 40],
  [/Arduino ?(Nano)/i, 'Arduino Nano（兼容板）', 12, 25],
  [/51单片机|STC89|STC12|STC15|STC8/i, '51 单片机开发板 / 芯片', 3, 40],
  [/ST-?Link/i, 'ST-Link V2 下载器', 15, 30],
  [/J-?Link/i, 'J-Link（国产兼容 / OB）', 25, 80],
  [/DAP-?Link|CMSIS-?DAP/i, 'DAP-Link 下载器', 15, 40],
  [/CH340|CP2102|USB ?转 ?(TTL|串口)/i, 'USB 转 TTL 串口模块', 5, 12],
  [/DS18B20.*防水|防水.*DS18B20/i, 'DS18B20 防水温度探头', 5, 12],
  [/DS18B20/i, 'DS18B20 温度传感器', 2, 6],
  [/DHT11/i, 'DHT11 温湿度模块', 3, 7],
  [/DHT22|AM2302/i, 'DHT22 / AM2302 温湿度模块', 12, 22],
  [/SHT30|SHT31|SHT3x|AHT20|AHT10/i, 'SHT3x / AHT20 温湿度模块', 4, 20],
  [/BMP280|BME280/i, 'BMP280 / BME280 气压模块', 4, 25],
  [/MPU-?6050/i, 'MPU6050 六轴模块', 6, 12],
  [/HC-?SR04|超声波/i, 'HC-SR04 超声波测距', 3, 7],
  [/水位/i, '水位传感器（电极式 / 浮球）', 2, 15],
  [/pH/i, 'pH 传感器模块（含探头）', 60, 160],
  [/TDS|水质/i, 'TDS 水质检测模块', 15, 35],
  [/光敏|光照|BH1750/i, '光照传感器（光敏 / BH1750）', 2, 8],
  [/MQ-?\d|烟雾|可燃气体/i, 'MQ 系列气体传感器', 4, 12],
  [/人体红外|HC-?SR501/i, 'HC-SR501 人体红外', 3, 7],
  [/OLED.*(0\.96|0.96)|0\.96.*OLED/i, '0.96 寸 OLED（I2C）', 8, 16],
  [/OLED.*1\.3|1\.3.*OLED/i, '1.3 寸 OLED', 12, 22],
  [/1602|LCD1602/i, 'LCD1602 字符屏（可带 I2C 转接板）', 8, 16],
  [/TFT|彩屏/i, 'TFT 彩屏（1.8~2.4 寸）', 15, 40],
  [/数码管/i, '数码管模块', 3, 10],
  [/继电器.*固态|固态继电器|SSR/i, '固态继电器', 15, 35],
  [/继电器/i, '继电器模块（1 路）', 3, 8],
  [/L298N/i, 'L298N 电机驱动', 8, 15],
  [/TB6612/i, 'TB6612FNG 电机驱动', 6, 12],
  [/DRV8833|DRV8871/i, 'DRV88xx 电机驱动', 5, 15],
  [/A4988|DRV8825/i, '步进电机驱动（A4988 / DRV8825）', 4, 12],
  [/28BYJ|ULN2003/i, '28BYJ-48 步进电机 + ULN2003', 6, 12],
  [/SG90|9g舵机/i, 'SG90 舵机', 5, 10],
  [/MG996|MG995/i, 'MG996R 舵机', 15, 28],
  [/编码器电机|减速电机.*编码/i, '带编码器减速电机', 25, 60],
  [/TT马达|减速电机/i, 'TT 减速电机', 3, 8],
  [/水泵/i, '小水泵（5~12 V）', 5, 20],
  [/加热棒/i, '鱼缸加热棒', 20, 60],
  [/HC-?05|HC-?06|蓝牙模块/i, '蓝牙串口模块（HC-05/06）', 12, 25],
  [/NRF24L01/i, 'NRF24L01 无线模块', 4, 10],
  [/LoRa|SX127|SX126/i, 'LoRa 模块', 15, 40],
  [/4G|Air7\d\d|EC20|SIM7600/i, '4G 通信模块（Cat.1）', 30, 70],
  [/流量卡|物联网卡/i, '物联网流量卡（年费）', 10, 40],
  [/SIM800|GSM/i, 'GSM / 2G 模块（多地已停网，不建议）', 15, 30],
  [/SD ?卡模块|Micro ?SD/i, 'Micro SD 卡模块', 3, 7],
  [/W25Q/i, 'W25Qxx SPI Flash 模块', 3, 8],
  [/DS3231|DS1302|RTC/i, 'RTC 时钟模块', 4, 15],
  [/INA219|INA226/i, 'INA219/226 电流电压模块', 5, 15],
  [/18650.*电池盒|电池盒/i, '电池盒', 2, 6],
  [/18650/i, '18650 锂电池', 8, 25],
  [/CR2032/i, 'CR2032 纽扣电池', 1, 3],
  [/TP4056|充电模块/i, 'TP4056 锂电池充电模块', 1, 4],
  [/AMS1117|LDO|3\.3 ?V稳压/i, 'AMS1117-3.3 稳压模块', 1, 4],
  [/LM2596|降压模块|MP1584/i, 'DC-DC 降压模块', 3, 10],
  [/升压模块|MT3608/i, 'DC-DC 升压模块', 2, 8],
  [/电源适配器|12 ?V.*电源|5 ?V.*电源|USB ?充电头/i, '电源适配器', 8, 25],
  [/面包板/i, '面包板', 5, 12],
  [/杜邦线/i, '杜邦线（一扎）', 3, 8],
  [/防水盒|防水接线盒|外壳/i, '防水盒 / 外壳', 8, 25],
  [/洞洞板|万用板/i, '洞洞板', 2, 6],
  [/蜂鸣器/i, '蜂鸣器模块', 1, 4],
  [/按键|轻触开关/i, '按键（一包）', 2, 6],
  [/LED/i, 'LED（一包）', 2, 6],
  [/电阻.*包|电阻/i, '电阻包', 5, 12],
  [/逻辑分析仪/i, 'USB 逻辑分析仪（8 通道）', 25, 60],
];

const enc = (s) => encodeURIComponent(String(s).trim());
const links = (kw) => ({
  taobao: `https://s.taobao.com/search?q=${enc(kw)}`,
  pdd: `https://mobile.yangkeduo.com/search_result.html?search_key=${enc(kw)}`,
});

function lookup(text) {
  for (const [re, name, lo, hi] of PRICES) if (re.test(text)) return { ref_name: name, lo, hi };
  return null;
}

const budgetMax = (b) => {
  if (typeof b === 'number') return b;
  const s = String(b || '');
  if (/100 元以内/.test(s)) return 100;
  if (/100~500/.test(s)) return 500;
  const m = s.match(/(\d+(?:\.\d+)?)\s*元/);
  return m ? +m[1] : null;
};

/**
 * items：[{ name, spec?, qty?, keyword? }]
 * budget：数字（元）或个人资料里的预算文字
 */
function estimate({ items = [], budget = null }) {
  const rows = items.slice(0, 60).map((it) => {
    const qty = Math.max(1, Math.round(+it.qty || 1));
    const kw = (it.keyword || `${it.name} ${it.spec || ''}`).trim();
    const ref = lookup(`${it.name} ${it.spec || ''} ${it.keyword || ''}`);
    return {
      name: it.name, spec: it.spec || '', qty,
      unit_price: ref ? `${ref.lo}~${ref.hi} 元` : '未知，请看链接',
      subtotal: ref ? `${ref.lo * qty}~${ref.hi * qty} 元` : '—',
      lo: ref ? ref.lo * qty : 0, hi: ref ? ref.hi * qty : 0, priced: !!ref, matched: ref ? ref.ref_name : null,
      search_keyword: kw, ...links(kw),
    };
  });
  const lo = rows.reduce((s, r) => s + r.lo, 0);
  const hi = rows.reduce((s, r) => s + r.hi, 0);
  const unknown = rows.filter((r) => !r.priced).map((r) => r.name);
  const max = budgetMax(budget);
  let verdict = null;
  if (max) verdict = lo > max ? 'over' : hi > max ? 'maybe_over' : 'ok';
  return {
    rows: rows.map(({ lo: _l, hi: _h, ...r }) => r),
    total: `${lo}~${hi} 元${unknown.length ? `（另有 ${unknown.length} 项没有参考价）` : ''}`,
    total_lo: lo, total_hi: hi, budget_max: max, verdict,
    unknown,
    note: `参考价是 ZCraft 内置的${REF_DATE}常见零售价经验区间（个人小批量购买、不含运费），不是实时价格；实际价格、店铺和是否包邮请点淘宝 / 拼多多链接查看。拼多多网页版可能要求登录或在手机 App 里打开。`,
  };
}

/** 存成 CSV（Excel 能直接打开），带链接 */
function toCsv(est) {
  const q = (s) => `"${String(s == null ? '' : s).replace(/"/g, '""')}"`;
  const head = ['器件', '型号 / 规格', '数量', '参考单价', '参考小计', '淘宝搜索', '拼多多搜索'];
  const lines = [head.map(q).join(','), ...est.rows.map((r) => [r.name, r.spec, r.qty, r.unit_price, r.subtotal, r.taobao, r.pdd].map(q).join(',')), ['合计', '', '', '', est.total, '', ''].map(q).join(','), q(est.note)];
  return '﻿' + lines.join('\r\n') + '\r\n';
}

function save(dir, est, name = '物料清单与预算.csv') {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name);
  fs.writeFileSync(f, toCsv(est));
  return f;
}

module.exports = { estimate, toCsv, save, lookup, links, budgetMax, PRICES };
