#include "source/SelectedEffect.h"

#include "source/dsp/BasicFilters.h"
#include "source/dsp/Convolution.h"
#include "source/dsp/EffectBase.h"
#include "source/dsp/ImpulseResponse.h"
#include "source/dsp/Utils.h"

#include <algorithm>
#include <cmath>

#ifndef FXPATCH_WORKING_BUFFER_OFFSET
#define FXPATCH_WORKING_BUFFER_OFFSET 0
#endif

#ifndef FXPATCH_WORKING_BUFFER_SIZE
#define FXPATCH_WORKING_BUFFER_SIZE Patch::kWorkingBufferSize
#endif

#ifndef FXPATCH_IR_LIBRARY_HEADER
#define FXPATCH_IR_LIBRARY_HEADER "IrLibrary.h"
#endif

#ifndef FXPATCH_IR_LIBRARY_GET_ASSETS
#define FXPATCH_IR_LIBRARY_GET_ASSETS getGeneratedIrAssets_main
#endif

#ifndef FXPATCH_IR_LIBRARY_GET_VARIANT
#define FXPATCH_IR_LIBRARY_GET_VARIANT getGeneratedIrVariant_main
#endif

#ifndef FXPATCH_IR_LIBRARY_GET_MAX_TAPS
#define FXPATCH_IR_LIBRARY_GET_MAX_TAPS getGeneratedIrMaxTapCount_main
#endif

#include FXPATCH_IR_LIBRARY_HEADER

namespace
{
constexpr size_t kEffectWorkingBufferOffset = FXPATCH_WORKING_BUFFER_OFFSET;
constexpr size_t kEffectWorkingBufferSize = FXPATCH_WORKING_BUFFER_SIZE;

float makeToneCutoff(float toneAmount)
{
    return 1500.0f + 16500.0f * std::pow(toneAmount, 1.7f);
}

size_t resolveIrIndex(float selectionAmount, size_t irCount)
{
    if (irCount <= 1)
    {
        return 0;
    }

    auto scaled = std::clamp(selectionAmount, 0.0f, 1.0f) * static_cast<float>(irCount - 1);
    return static_cast<size_t>(std::lround(scaled));
}
}

class IrConvolverEffect : public fxdsp::EffectBase
{
  public:
    void init() override
    {
        resetChannel(leftChannel);
        resetChannel(rightChannel);
        irAssets = FXPATCH_IR_LIBRARY_GET_ASSETS();
        currentIrIndex = 0;
        applyDefaultParameterValues();
        applySelectedIr(true);
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> buffer) override
    {
        irAssets = FXPATCH_IR_LIBRARY_GET_ASSETS();
        maxTapCount = std::min(FXPATCH_IR_LIBRARY_GET_MAX_TAPS(), kEffectWorkingBufferSize / 2);
        if (buffer.size() < kEffectWorkingBufferOffset + kEffectWorkingBufferSize || maxTapCount == 0)
        {
            ready = false;
            return;
        }

        auto effectBuffer = buffer.subspan(kEffectWorkingBufferOffset, kEffectWorkingBufferSize);
        if (effectBuffer.size() < maxTapCount * 2)
        {
            ready = false;
            return;
        }

        leftChannel.convolver.attachHistory(effectBuffer.first(maxTapCount));
        rightChannel.convolver.attachHistory(effectBuffer.subspan(maxTapCount, maxTapCount));
        ready = true;
        applySelectedIr(true);
        updateTone();
    }

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        if (!ready || irAssets.empty())
        {
            return;
        }

        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            *leftIt = processSample(*leftIt, leftChannel);
            *rightIt = processSample(*rightIt, rightChannel);
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.0f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.58f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 1.0f };
        default:
            return ParameterMetadata{ 0.0f, 1.0f, 0.0f };
        }
    }

    void setParamValue(int paramIdx, float value) override
    {
        auto clampedValue = std::clamp(value, 0.0f, 1.0f);
        switch (paramIdx)
        {
        case 0:
            irSelectionAmount = clampedValue;
            applySelectedIr(false);
            break;
        case 1:
            toneAmount = clampedValue;
            updateTone();
            break;
        case 2:
            wetMix = clampedValue;
            break;
        default:
            break;
        }
    }

    void handleAction(int actionIdx) override
    {
        if (actionIdx != 0 || irAssets.empty())
        {
            return;
        }

        currentIrIndex = (currentIrIndex + 1) % irAssets.size();
        if (irAssets.size() > 1)
        {
            irSelectionAmount = static_cast<float>(currentIrIndex) / static_cast<float>(irAssets.size() - 1);
        }
        applySelectedIr(true);
    }

    Color getStateLedColor() override
    {
        return Color::kDimWhite;
    }

  private:
    struct ChannelState
    {
        fxdsp::DynamicConvolver convolver;
        fxdsp::OnePoleLowpass toneA;
        fxdsp::OnePoleLowpass toneB;
        fxdsp::DcBlocker dcBlocker;
    };

    static void resetChannel(ChannelState& channel)
    {
        channel.convolver.reset();
        channel.toneA.reset();
        channel.toneB.reset();
        channel.dcBlocker.reset();
    }

    void updateTone()
    {
        auto cutoffHz = makeToneCutoff(toneAmount);
        leftChannel.toneA.setCutoffHz(cutoffHz);
        leftChannel.toneB.setCutoffHz(cutoffHz * 0.78f);
        rightChannel.toneA.setCutoffHz(cutoffHz);
        rightChannel.toneB.setCutoffHz(cutoffHz * 0.78f);
    }

    void applySelectedIr(bool resetHistory)
    {
        irAssets = FXPATCH_IR_LIBRARY_GET_ASSETS();
        if (irAssets.empty())
        {
            currentIrIndex = 0;
            return;
        }

        const auto nextIndex = resolveIrIndex(irSelectionAmount, irAssets.size());
        if (!resetHistory && nextIndex == currentIrIndex)
        {
            return;
        }

        currentIrIndex = nextIndex;
        auto taps = irAssets[currentIrIndex].taps;
        if (maxTapCount > 0 && taps.size() > maxTapCount)
        {
            taps = taps.first(maxTapCount);
        }

        leftChannel.convolver.setImpulseResponse(taps);
        rightChannel.convolver.setImpulseResponse(taps);
    }

    float processSample(float input, ChannelState& channel)
    {
        const auto wet = channel.convolver.process(input);
        const auto darkA = channel.toneA.process(wet);
        const auto darkB = channel.toneB.process(darkA);
        const auto shaped = channel.dcBlocker.process(darkB);
        const auto output = (1.0f - wetMix) * input + wetMix * shaped;
        return fxdsp::clampAudio(output);
    }

    std::span<const fxdsp::ImpulseResponseAsset> irAssets{};
    ChannelState leftChannel;
    ChannelState rightChannel;
    float irSelectionAmount = 0.0f;
    float toneAmount = 0.58f;
    float wetMix = 1.0f;
    size_t currentIrIndex = 0;
    size_t maxTapCount = 0;
    bool ready = false;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static IrConvolverEffect effect;
    return &effect;
}
