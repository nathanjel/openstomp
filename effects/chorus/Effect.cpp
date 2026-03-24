#include "Effect.h"

#include "../../source/dsp/EffectDsp.h"

#include <algorithm>
#include <cmath>

#ifndef FXPATCH_WORKING_BUFFER_OFFSET
#define FXPATCH_WORKING_BUFFER_OFFSET 0
#endif

#ifndef FXPATCH_WORKING_BUFFER_SIZE
#define FXPATCH_WORKING_BUFFER_SIZE 8192
#endif

namespace
{
constexpr int kEffectWorkingBufferOffset = FXPATCH_WORKING_BUFFER_OFFSET;
constexpr int kEffectWorkingBufferSize = FXPATCH_WORKING_BUFFER_SIZE;
constexpr int kMinimumDelaySamplesPerChannel = 1792;

static_assert(kEffectWorkingBufferOffset >= 0);
static_assert(kEffectWorkingBufferSize > 0);
static_assert((kEffectWorkingBufferSize % 2) == 0);
static_assert(kEffectWorkingBufferOffset + kEffectWorkingBufferSize <= Patch::kWorkingBufferSize);
static_assert((kEffectWorkingBufferSize / 2) >= kMinimumDelaySamplesPerChannel,
              "Chorus working buffer slice is too small.");
}

class ChorusEffect : public Patch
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
        auto baseDelaySamples = 620.0f + 260.0f * amount;
        auto depthSamples = 120.0f + 420.0f * amount;
        auto wetTrim = 0.72f + 0.24f * amount;

        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            auto inputLeft = *leftIt;
            auto inputRight = *rightIt;

            auto leftModulation = 0.5f + 0.5f * lfo.next();
            auto rightModulation = 0.5f + 0.5f * std::sin(secondaryPhase);
            secondaryPhase = fxdsp::wrapPhase(secondaryPhase + secondaryIncrement);

            auto leftDelaySamples = baseDelaySamples + depthSamples * leftModulation;
            auto rightDelaySamples = baseDelaySamples + depthSamples * rightModulation;

            auto delayedLeft = fxdsp::readLinearInterpolated(delayLineLeft,
                                                             kDelayLineSamples,
                                                             static_cast<float>(writeIndex) - leftDelaySamples);
            auto delayedRight = fxdsp::readLinearInterpolated(delayLineRight,
                                                              kDelayLineSamples,
                                                              static_cast<float>(writeIndex) - rightDelaySamples);

            delayLineLeft[writeIndex] = inputLeft;
            delayLineRight[writeIndex] = inputRight;

            *leftIt = fxdsp::clampAudio(dryGain * inputLeft + wetGain * wetTrim * delayedLeft);
            *rightIt = fxdsp::clampAudio(dryGain * inputRight + wetGain * wetTrim * delayedRight);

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
            return ParameterMetadata{ 0.0f, 1.0f, 0.52f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.28f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.48f };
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
            lfo.setRateHz(0.08f + 1.9f * speed);
            secondaryIncrement = fxdsp::kTwoPi * (0.11f + 2.15f * speed) / static_cast<float>(kSampleRate);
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
        return Color::kDimCyan;
    }

  private:
    float* delayLineLeft = nullptr;
    float* delayLineRight = nullptr;
    fxdsp::SineLfo lfo;
    int writeIndex = 0;
    float secondaryPhase = 1.57079632679f;
    float secondaryIncrement = 0.0f;
    float amount = 0.52f;
    float speed = 0.28f;
    float mixAmount = 0.48f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static ChorusEffect effect;
    return &effect;
}
