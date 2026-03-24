#include <stdint.h>

extern int qemu_smoke_main(void);

extern uint32_t _estack;
extern uint32_t _etext;
extern uint32_t _sdata;
extern uint32_t _edata;
extern uint32_t _sbss;
extern uint32_t _ebss;

void Reset_Handler(void);
void Default_Handler(void);

__attribute__((section(".isr_vector"))) void (*const g_vector_table[])(void) = {
    (void (*)(void))(&_estack),
    Reset_Handler,
};

void Reset_Handler(void)
{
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

    (void)qemu_smoke_main();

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
