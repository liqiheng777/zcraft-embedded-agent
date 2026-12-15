/* ZCraft 提供的 Keil C51 intrins.h 兼容实现（供 SDCC 编译使用）。 */
#ifndef __INTRINS_H__
#define __INTRINS_H__
#define _nop_() __asm nop __endasm
static unsigned char _crol_(unsigned char c, unsigned char b) { b &= 7; return (unsigned char)((c << b) | (c >> (8 - b))); }
static unsigned char _cror_(unsigned char c, unsigned char b) { b &= 7; return (unsigned char)((c >> b) | (c << (8 - b))); }
static unsigned int _irol_(unsigned int i, unsigned char b) { b &= 15; return (unsigned int)((i << b) | (i >> (16 - b))); }
static unsigned int _iror_(unsigned int i, unsigned char b) { b &= 15; return (unsigned int)((i >> b) | (i << (16 - b))); }
static unsigned long _lrol_(unsigned long l, unsigned char b) { b &= 31; return (l << b) | (l >> (32 - b)); }
static unsigned long _lror_(unsigned long l, unsigned char b) { b &= 31; return (l >> b) | (l << (32 - b)); }
#endif
