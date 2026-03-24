#include <stdint.h>

extern int arm_benchmark_main(void);
extern void __libc_init_array(void);

extern uint32_t _estack;
extern uint32_t _etext;
extern uint32_t _sdata;
extern uint32_t _edata;
extern uint32_t _sbss;
extern uint32_t _ebss;

void Reset_Handler(void);
void Default_Handler(void);
void _init(void);
void _fini(void);

static void enable_fpu(void);

void* __dso_handle = 0;

__attribute__((section(".isr_vector"))) void (*const g_vector_table[])(void) = {
    (void (*)(void))(&_estack),
    Reset_Handler,
};

void Reset_Handler(void)
{
    enable_fpu();

    uint32_t* src = &_etext;
    uint32_t* dst = &_sdata;
    while (dst < &_edata)
    {
        *dst++ = *src++;
    }

    for (dst = &_sbss; dst < &_ebss; ++dst)
    {
        *dst = 0;
    }

    __libc_init_array();
    (void)arm_benchmark_main();

    while (1)
    {
    }
}

void Default_Handler(void)
{
    while (1)
    {
    }
}

void _init(void) {}

void _fini(void) {}

static void enable_fpu(void)
{
    volatile uint32_t* cpacr = (volatile uint32_t*)0xE000ED88u;
    *cpacr |= (0xFu << 20);
    __asm volatile("dsb");
    __asm volatile("isb");
}
