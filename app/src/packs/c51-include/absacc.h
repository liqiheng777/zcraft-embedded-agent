/* ZCraft 提供的 Keil C51 absacc.h 兼容实现（供 SDCC 编译使用）。 */
#ifndef __ABSACC_H__
#define __ABSACC_H__
#define CBYTE ((unsigned char volatile __code  *) 0)
#define DBYTE ((unsigned char volatile __data  *) 0)
#define PBYTE ((unsigned char volatile __pdata *) 0)
#define XBYTE ((unsigned char volatile __xdata *) 0)
#define CWORD ((unsigned int volatile __code  *) 0)
#define DWORD ((unsigned int volatile __data  *) 0)
#define PWORD ((unsigned int volatile __pdata *) 0)
#define XWORD ((unsigned int volatile __xdata *) 0)
#endif
