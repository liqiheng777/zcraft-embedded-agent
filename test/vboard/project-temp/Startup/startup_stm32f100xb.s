/* 最小 GCC 启动文件（STM32F100xB）：栈顶、复位入口，其余异常进入死循环 */
  .syntax unified
  .cpu cortex-m3
  .thumb
  .section .isr_vector,"a",%progbits
  .global g_pfnVectors
g_pfnVectors:
  .word _estack
  .word Reset_Handler
  .word Default_Handler
  .word HardFault_Handler
  .rept 12
  .word Default_Handler
  .endr
  .text
  .thumb_func
  .global Reset_Handler
Reset_Handler:
  ldr r0, =_sidata
  ldr r1, =_sdata
  ldr r2, =_edata
1: cmp r1, r2
  bcs 2f
  ldr r3, [r0], #4
  str r3, [r1], #4
  b 1b
2: ldr r1, =_sbss
  ldr r2, =_ebss
  movs r3, #0
3: cmp r1, r2
  bcs 4f
  str r3, [r1], #4
  b 3b
4: bl main
  b .
  .thumb_func
  .weak HardFault_Handler
HardFault_Handler:
  b .
  .thumb_func
Default_Handler:
  b .
