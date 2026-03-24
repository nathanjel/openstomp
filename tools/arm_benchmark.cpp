#include "../source/Patch.h"
#include "HostEffectMetadata.h"

#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <optional>
#include <span>

namespace
{
constexpr int kBlockSize = 64;
constexpr int kWarmupBlocks = 32;
constexpr int kMeasuredBlocks = 512;
constexpr int kCounterCalibrationTicks = 20;
constexpr uint32_t kSemihostingSysWrite0 = 0x04;
constexpr uint32_t kSemihostingSysExit = 0x18;
constexpr uint32_t kSemihostingExitApplication = 0x20026;
constexpr uintptr_t kFpgaIoBase = 0x40028000u;
constexpr uintptr_t kFpgaClk100HzOffset = 0x14u;
constexpr uintptr_t kFpgaCounterOffset = 0x18u;
constexpr uintptr_t kFpgaPrescaleOffset = 0x1Cu;

__attribute__((section(".noinit"))) static float gWorkingBuffer[Patch::kWorkingBufferSize];
static float gBlockLeft[kBlockSize];
static float gBlockRight[kBlockSize];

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

void printFixedPointLine(const char* label, float value, const char* suffix = "")
{
    char buffer[128];
    auto negative = value < 0.0f;
    auto absoluteValue = negative ? -value : value;
    auto wholePart = static_cast<unsigned long>(absoluteValue);
    auto fractionalPart = static_cast<unsigned long>((absoluteValue - static_cast<float>(wholePart)) * 1000.0f + 0.5f);
    if (fractionalPart >= 1000ul)
    {
        ++wholePart;
        fractionalPart -= 1000ul;
    }
    std::snprintf(buffer,
                  sizeof(buffer),
                  "%s%s%lu.%03lu%s\n",
                  label,
                  negative ? "-" : "",
                  wholePart,
                  fractionalPart,
                  suffix);
    semihostWrite0(buffer);
}

volatile uint32_t& fpgaIoRegister(uintptr_t offset)
{
    return *reinterpret_cast<volatile uint32_t*>(kFpgaIoBase + offset);
}

void initializeBenchmarkCounter()
{
    fpgaIoRegister(kFpgaPrescaleOffset) = 0u;
}

uint32_t readBenchmarkCounter()
{
    return fpgaIoRegister(kFpgaCounterOffset);
}

uint32_t readClock100HzCounter()
{
    return fpgaIoRegister(kFpgaClk100HzOffset);
}

float calibrateBenchmarkCounterHz()
{
    auto startSlowCounter = readClock100HzCounter();
    auto startFastCounter = readBenchmarkCounter();

    while (static_cast<uint32_t>(readClock100HzCounter() - startSlowCounter) < kCounterCalibrationTicks)
    {
    }

    auto elapsedFastCounter = static_cast<uint32_t>(readBenchmarkCounter() - startFastCounter);
    if (elapsedFastCounter == 0u)
    {
        return 0.0f;
    }

    return static_cast<float>(elapsedFastCounter) * (100.0f / static_cast<float>(kCounterCalibrationTicks));
}

void fillBenchmarkSignal()
{
    for (int sampleIdx = 0; sampleIdx < kBlockSize; ++sampleIdx)
    {
        auto phase = static_cast<float>(sampleIdx) / static_cast<float>(kBlockSize);
        gBlockLeft[sampleIdx] = 0.35f * phase - 0.1f;
        gBlockRight[sampleIdx] = 0.28f * (1.0f - phase) - 0.05f;
    }
}

void applyPresetDefaults(Patch& patch)
{
    const auto& metadata = getHostEffectMetadata();

    if (!metadata.presets.empty())
    {
        const auto& preset = metadata.presets.front();
        for (int paramIdx = 0; paramIdx < endless::kParams; ++paramIdx)
        {
            if (preset.params[paramIdx].has_value())
            {
                patch.setParamValue(paramIdx, *preset.params[paramIdx]);
            }
            else
            {
                patch.setParamValue(paramIdx, patch.getParameterMetadata(paramIdx).defaultValue);
            }
        }

        if (preset.tapBpm.has_value())
        {
            auto intervalSamples = static_cast<int>((60.0f / *preset.tapBpm) * Patch::kSampleRate);
            patch.handleAction(static_cast<int>(endless::ActionId::kLeftFootSwitchPress));
            while (intervalSamples > 0)
            {
                auto framesThisBlock = std::min(kBlockSize, intervalSamples);
                patch.processAudio(std::span<float>(gBlockLeft, static_cast<size_t>(framesThisBlock)),
                                   std::span<float>(gBlockRight, static_cast<size_t>(framesThisBlock)));
                intervalSamples -= framesThisBlock;
            }
            patch.handleAction(static_cast<int>(endless::ActionId::kLeftFootSwitchPress));
        }

        return;
    }

    for (int paramIdx = 0; paramIdx < endless::kParams; ++paramIdx)
    {
        patch.setParamValue(paramIdx, patch.getParameterMetadata(paramIdx).defaultValue);
    }
}
}

extern "C" int arm_benchmark_main(void)
{
    semihostWrite0("fxpatch ARM benchmark boot\n");

    auto* patch = Patch::getInstance();
    patch->init();
    semihostWrite0("initializing working buffer\n");
    patch->setWorkingBuffer(std::span<float, Patch::kWorkingBufferSize>(gWorkingBuffer,
                                                                        Patch::kWorkingBufferSize));
    fillBenchmarkSignal();
    applyPresetDefaults(*patch);

    semihostWrite0("Benchmarking processAudio() on Cortex-M7 model.\n");

    initializeBenchmarkCounter();
    auto counterHz = calibrateBenchmarkCounterHz();
    if (counterHz <= 0.0f)
    {
        semihostWrite0("FPGA counter calibration failed under QEMU.\n");
        semihostExit(2);
    }

    for (int warmupIdx = 0; warmupIdx < kWarmupBlocks; ++warmupIdx)
    {
        patch->processAudio(std::span<float>(gBlockLeft, kBlockSize),
                            std::span<float>(gBlockRight, kBlockSize));
    }

    auto startTicks = readBenchmarkCounter();
    for (int blockIdx = 0; blockIdx < kMeasuredBlocks; ++blockIdx)
    {
        patch->processAudio(std::span<float>(gBlockLeft, kBlockSize),
                            std::span<float>(gBlockRight, kBlockSize));
    }
    auto endTicks = readBenchmarkCounter();

    if (endTicks == startTicks)
    {
        semihostWrite0("FPGA counter did not advance under QEMU.\n");
        semihostExit(2);
    }

    auto totalTicks = static_cast<float>(static_cast<uint32_t>(endTicks - startTicks));
    auto totalFrames = static_cast<float>(kMeasuredBlocks * kBlockSize);
    auto ticksPerBlock = totalTicks / static_cast<float>(kMeasuredBlocks);
    auto ticksPerFrame = totalTicks / totalFrames;
    auto blockMicros = ticksPerBlock * (1000000.0f / counterHz);
    auto audioBlockBudgetMicros =
      (static_cast<float>(kBlockSize) / static_cast<float>(Patch::kSampleRate)) * 1000000.0f;
    auto budgetPercent = (blockMicros / audioBlockBudgetMicros) * 100.0f;

    printFixedPointLine("counter Hz: ", counterHz);
    printFixedPointLine("ticks/block: ", ticksPerBlock);
    printFixedPointLine("ticks/frame: ", ticksPerFrame);
    printFixedPointLine("block time: ", blockMicros, " us");
    printFixedPointLine("48k block budget used: ", budgetPercent, "%");

    semihostExit(0);
}
