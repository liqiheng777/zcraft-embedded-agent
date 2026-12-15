/* 仅用于主机 GCC 语法检查的桩头文件：只声明模板用到的符号，地址和数值不代表真实芯片。不是 ST 的头文件。 */
#ifndef STM32F10X_STUB_H
#define STM32F10X_STUB_H
#include <stdint.h>
typedef struct { volatile uint32_t CRL, CRH, IDR, ODR, BSRR, BRR, LCKR; } GPIO_TypeDef;
typedef struct { volatile uint32_t CR, CFGR, CIR, APB2RSTR, APB1RSTR, AHBENR, APB2ENR, APB1ENR; } RCC_TypeDef;
typedef struct { volatile uint32_t SR, DR, BRR, CR1, CR2, CR3, GTPR; } USART_TypeDef;
extern GPIO_TypeDef *GPIOA, *GPIOB, *GPIOC;
extern RCC_TypeDef *RCC;
extern USART_TypeDef *USART1;
#define RCC_APB2ENR_IOPCEN (1u << 4)
extern uint32_t SystemCoreClock;
void SystemCoreClockUpdate(void);
uint32_t SysTick_Config(uint32_t ticks);
void __disable_irq(void); void __enable_irq(void);
typedef enum { RESET = 0, SET = 1 } FlagStatus, ITStatus;
typedef enum { DISABLE = 0, ENABLE = 1 } FunctionalState;
typedef enum { Bit_RESET = 0, Bit_SET } BitAction;
typedef enum { GPIO_Speed_10MHz = 1, GPIO_Speed_2MHz, GPIO_Speed_50MHz } GPIOSpeed_TypeDef;
typedef enum { GPIO_Mode_AIN = 0, GPIO_Mode_IN_FLOATING = 4, GPIO_Mode_IPD = 0x28, GPIO_Mode_IPU = 0x48, GPIO_Mode_Out_OD = 0x14, GPIO_Mode_Out_PP = 0x10, GPIO_Mode_AF_OD = 0x1C, GPIO_Mode_AF_PP = 0x18 } GPIOMode_TypeDef;
typedef struct { uint16_t GPIO_Pin; GPIOSpeed_TypeDef GPIO_Speed; GPIOMode_TypeDef GPIO_Mode; } GPIO_InitTypeDef;
#define GPIO_Pin_6 ((uint16_t)0x0040)
#define GPIO_Pin_7 ((uint16_t)0x0080)
#define GPIO_Pin_9 ((uint16_t)0x0200)
#define GPIO_Pin_10 ((uint16_t)0x0400)
#define GPIO_Pin_13 ((uint16_t)0x2000)
#define RCC_APB2Periph_GPIOA 0x4u
#define RCC_APB2Periph_GPIOB 0x8u
#define RCC_APB2Periph_GPIOC 0x10u
#define RCC_APB2Periph_USART1 0x4000u
void RCC_APB2PeriphClockCmd(uint32_t p, FunctionalState s);
void GPIO_Init(GPIO_TypeDef *g, GPIO_InitTypeDef *i);
void GPIO_SetBits(GPIO_TypeDef *g, uint16_t p);
void GPIO_ResetBits(GPIO_TypeDef *g, uint16_t p);
void GPIO_WriteBit(GPIO_TypeDef *g, uint16_t p, BitAction v);
uint8_t GPIO_ReadOutputDataBit(GPIO_TypeDef *g, uint16_t p);
uint8_t GPIO_ReadInputDataBit(GPIO_TypeDef *g, uint16_t p);
typedef struct { uint32_t USART_BaudRate; uint16_t USART_WordLength, USART_StopBits, USART_Parity, USART_Mode, USART_HardwareFlowControl; } USART_InitTypeDef;
#define USART_WordLength_8b 0
#define USART_StopBits_1 0
#define USART_Parity_No 0
#define USART_Mode_Rx 4
#define USART_Mode_Tx 8
#define USART_HardwareFlowControl_None 0
#define USART_IT_RXNE 0x0525
#define USART_FLAG_TXE 0x80
#define USART_FLAG_ORE 0x08
void USART_Init(USART_TypeDef *u, USART_InitTypeDef *i);
void USART_ITConfig(USART_TypeDef *u, uint16_t it, FunctionalState s);
void USART_Cmd(USART_TypeDef *u, FunctionalState s);
void USART_SendData(USART_TypeDef *u, uint16_t d);
uint16_t USART_ReceiveData(USART_TypeDef *u);
FlagStatus USART_GetFlagStatus(USART_TypeDef *u, uint16_t f);
ITStatus USART_GetITStatus(USART_TypeDef *u, uint16_t f);
typedef enum { USART1_IRQn = 37 } IRQn_Type;
typedef struct { uint8_t NVIC_IRQChannel, NVIC_IRQChannelPreemptionPriority, NVIC_IRQChannelSubPriority; FunctionalState NVIC_IRQChannelCmd; } NVIC_InitTypeDef;
void NVIC_Init(NVIC_InitTypeDef *n);
#endif
