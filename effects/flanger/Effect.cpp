#include "Effect.h"

#include "../../source/dsp/EffectDsp.h"

#include <algorithm>
#include <cmath>

#ifndef FXPATCH_WORKING_BUFFER_OFFSET
#define FXPATCH_WORKING_BUFFER_OFFSET 0
#endif

#ifndef FXPATCH_WORKING_BUFFER_SIZE
#define FXPATCH_WORKING_BUFFER_SIZE 4096
#endif

namespace
{
constexpr int kEffectWorkingBufferOffset = FXPATCH_WORKING_BUFFER_OFFSET;
constexpr int kEffectWorkingBufferSize = FXPATCH_WORKING_BUFFER_SIZE;
constexpr int kMinimumDelaySamplesPerChannel = 1024;

static_assert(kEffectWorkingBufferOffset >= 0);
static_assert(kEffectWorkingBufferSize > 0);
static_assert((kEffectWorkingBufferSize % 2) == 0);
static_assert(kEffectWorkingBufferOffset + kEffectWorkingBufferSize <= Patch::kWorkingBufferSize);
static_assert((kEffectWorkingBufferSize / 2) >= kMinimumDelaySamplesPerChannel,
              "Flanger working buffer slice is too small.");
}

class FlangerEffect : public Patch
{
  public:
    static constexpr int kDelayLineSamples = kEffectWorkingBufferSize / 2;

    void init() override
    {
        lfo.reset();
        writeIndex = 0;
        setParamValue(0, getParameterMetadata(0).defaultValue);
        setParamValue(1, getParameterMetadata(1).defaultValue);
        setParamValue(2, getParameterMetadata(2).defaultValue);
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> buffer) override
    {
        auto* effectBuffer = buffer.data() + kEffectWorkingBufferOffset;
        delayLineLeft = effectBuffer;
        delayLineRight = effectBuffer + kDelayLineSamples;

        for (int idx = 0; idx < kDelayLineSamples; ++idx)
        {
            delayLineLeft[idx] = 0.0f;
            delayLineRight[idx] = 0.0f;
        }
    }

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        if (delayLineLeft == nullptr || delayLineRight == nullptr)
        {
            return;
        }

        auto dryGain = std::cos(mixAmount * 0.5f * fxdsp::kPi);
        auto wetGain = std::sin(mixAmount * 0.5f * fxdsp::kPi);
        auto baseDelaySamples = 42.0f + 24.0f * amount;
        auto depthSamples = 48.0f + 216.0f * amount;
        auto feedback = 0.08f + 0.28f * amount;

        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            auto inputLeft = *leftIt;
            auto inputRight = *rightIt;

            auto modulation = 0.5f + 0.5f * lfo.next();
            auto delaySamples = baseDelaySamples + depthSamples * modulation;

            auto delayedLeft = fxdsp::readLinearInterpolated(delayLineLeft,
                                                             kDelayLineSamples,
                                                             static_cast<float>(writeIndex) - delaySamples);
            auto delayedRight = fxdsp::readLinearInterpolated(delayLineRight,
                                                              kDelayLineSamples,
                                                              static_cast<float>(writeIndex) - delaySamples);

            delayLineLeft[writeIndex] = fxdsp::clampAudio(inputLeft + delayedLeft * feedback);
            delayLineRight[writeIndex] = fxdsp::clampAudio(inputRight + delayedRight * feedback);

            *leftIt = fxdsp::clampAudio(dryGain * inputLeft + wetGain * delayedLeft);
            *rightIt = fxdsp::clampAudio(dryGain * inputRight + wetGain * delayedRight);

            ++writeIndex;
            if (writeIndex >= kDelayLineSamples)
            {
                writeIndex = 0;
            }
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.58f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.34f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.52f };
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
            amount = clampedValue;
            break;
        case 1:
            speed = clampedValue;
            lfo.setRateHz(0.05f + 0.85f * speed);
            break;
        case 2:
            mixAmount = clampedValue;
            break;
        default:
            break;
        }
    }

    void handleAction(int /* actionIdx */) override {}

    Color getStateLedColor() override
    {
        return Color::kLightBlueColor;
    }

  private:
    float* delayLineLeft = nullptr;
    float* delayLineRight = nullptr;
    fxdsp::SineLfo lfo;
    int writeIndex = 0;
    float amount = 0.58f;
    float speed = 0.34f;
    float mixAmount = 0.52f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static FlangerEffect effect;
    return &effect;
}
