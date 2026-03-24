#include <cstdint>

namespace
{
constexpr uint32_t kSemihostingSysWrite0 = 0x04;
constexpr uint32_t kSemihostingSysExit = 0x18;
constexpr uint32_t kSemihostingExitApplication = 0x20026;

inline int semihostCall(uint32_t operation, void* argument)
{
    int result;
    asm volatile("mov r0, %1\n"
                 "mov r1, %2\n"
                 "bkpt 0xab\n"
                 "mov %0, r0\n"
                 : "=r"(result)
                 : "r"(operation), "r"(argument)
                 : "r0", "r1", "memory");
    return result;
}

void semihostWrite0(const char* text)
{
    semihostCall(kSemihostingSysWrite0, const_cast<char*>(text));
}

[[noreturn]] void semihostExit(int code)
{
    uint32_t arguments[2] = { kSemihostingExitApplication, static_cast<uint32_t>(code) };
    semihostCall(kSemihostingSysExit, arguments);

    while (1)
    {
    }
}
}

extern "C" int qemu_smoke_main(void)
{
    semihostWrite0("fxpatch qemu smoke test\n");
    semihostWrite0("board: mps2-an500\n");
    semihostWrite0("status: semihosting alive\n");
    semihostExit(0);
}
