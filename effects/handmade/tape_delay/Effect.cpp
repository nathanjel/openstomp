#include "source/SelectedEffect.h"

#include "source/dsp/EffectDsp.h"

#include <algorithm>
#include <cmath>

#ifndef FXPATCH_WORKING_BUFFER_OFFSET
#define FXPATCH_WORKING_BUFFER_OFFSET 0
#endif

#ifndef FXPATCH_WORKING_BUFFER_SIZE
#define FXPATCH_WORKING_BUFFER_SIZE Patch::kWorkingBufferSize
#endif

namespace
{
constexpr float kDefaultTempoBpm = 120.0f;
constexpr float kMinTempoBpm = 40.0f;
constexpr float kMaxTempoBpm = 240.0f;
constexpr float kMinDelaySeconds = 0.05f;
constexpr float kFeedbackDampingMin = 0.07f;
constexpr float kFeedbackDampingMax = 0.16f;
constexpr float kDcBlockCoefficient = 0.995f;
constexpr float kWowRateHz = 0.31f;
constexpr float kFlutterRateHz = 4.7f;
constexpr float kWowDepthSeconds = 0.00038f;
constexpr float kFlutterDepthSeconds = 0.00006f;
constexpr float kWobbleSmoothing = 0.0025f;
constexpr float kTwoPi = 6.28318530718f;
constexpr float kHalfPi = 1.57079632679f;
constexpr int kEffectWorkingBufferOffset = FXPATCH_WORKING_BUFFER_OFFSET;
constexpr int kEffectWorkingBufferSize = FXPATCH_WORKING_BUFFER_SIZE;
constexpr int kMinimumDelayLineSamples =
  static_cast<int>((60.0f / kMinTempoBpm) * static_cast<float>(Patch::kSampleRate)) + 4;

static_assert(kEffectWorkingBufferOffset >= 0);
static_assert(kEffectWorkingBufferSize > 0);
static_assert((kEffectWorkingBufferSize % 2) == 0);
static_assert(kEffectWorkingBufferOffset + kEffectWorkingBufferSize <= Patch::kWorkingBufferSize);
static_assert((kEffectWorkingBufferSize / 2) >= kMinimumDelayLineSamples,
              "Tape delay working buffer slice is too small for the supported tempo range.");

float clampAudio(float value)
{
    return std::clamp(value, -0.98f, 0.98f);
}

float wrapPhase(float phase)
{
    if (phase >= kTwoPi)
    {
        phase -= kTwoPi;
    }

    return phase;
}

float fastTanh(float value)
{
    auto valueSquared = value * value;
    return value * (27.0f + valueSquared) / (27.0f + 9.0f * valueSquared);
}

float softSaturate(float sample, float amount)
{
    auto drive = 1.0f + amount * 2.8f;
    auto compressed = fastTanh(sample * drive) / drive;
    auto blend = 0.45f + amount * 0.35f;
    return clampAudio(sample + blend * (compressed - sample));
}

float wrapIndex(float index, float size)
{
    while (index < 0.0f)
    {
        index += size;
    }

    while (index >= size)
    {
        index -= size;
    }

    return index;
}
}

class TapeDelayEffect : public fxdsp::EffectBase
{
  public:
    static constexpr int kDelayLineSamples = kEffectWorkingBufferSize / 2;

    void init() override
    {
        resetState();
        applyDefaultParameterValues();
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> buffer) override
    {
        auto* effectBuffer = buffer.data() + kEffectWorkingBufferOffset;
        delayLineLeft = effectBuffer;
        delayLineRight = effectBuffer + kDelayLineSamples;
        clearDelayLine();
        resetState();
    }

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        if (delayLineLeft == nullptr || delayLineRight == nullptr)
        {
            return;
        }

        auto delaySamples = currentDelaySamples;
        auto dryGain = std::cos(mixAmount * kHalfPi);
        auto wetGain = std::sin(mixAmount * kHalfPi);
        auto feedbackGain = getFeedbackGain();
        auto writeLevel = getWriteLevel();

        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            auto inputLeft = *leftIt;
            auto inputRight = *rightIt;

            auto wobbleSamples = getWobbleSamples();
            auto readPosition =
              wrapIndex(static_cast<float>(writeIndex) - delaySamples - wobbleSamples,
                        static_cast<float>(kDelayLineSamples));

            auto delayedLeft = readDelaySample(delayLineLeft, readPosition);
            auto delayedRight = readDelaySample(delayLineRight, readPosition);

            auto feedbackDamping = getFeedbackDamping();
            feedbackFilterLeft += feedbackDamping * (delayedLeft - feedbackFilterLeft);
            feedbackFilterRight += feedbackDamping * (delayedRight - feedbackFilterRight);

            auto feedbackSampleLeft = highpassFeedback(feedbackFilterLeft, feedbackDcInputLeft, feedbackDcStateLeft);
            auto feedbackSampleRight =
              highpassFeedback(feedbackFilterRight, feedbackDcInputRight, feedbackDcStateRight);

            auto writeInputLeft = inputLeft + feedbackGain * feedbackSampleLeft;
            auto writeInputRight = inputRight + feedbackGain * feedbackSampleRight;

            delayLineLeft[writeIndex] = writeLevel * softSaturate(writeInputLeft, saturationAmount);
            delayLineRight[writeIndex] = writeLevel * softSaturate(writeInputRight, saturationAmount);

            *leftIt = clampAudio(dryGain * inputLeft + wetGain * delayedLeft);
            *rightIt = clampAudio(dryGain * inputRight + wetGain * delayedRight);

            advanceWriteIndex();
        }

        processedSamples += static_cast<unsigned long long>(audioBufferLeft.size());
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.62f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.28f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.32f };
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
            feedbackAmount = clampedValue;
            break;
        case 1:
            saturationAmount = clampedValue;
            break;
        case 2:
            mixAmount = clampedValue;
            break;
        default:
            break;
        }
    }

    void handleAction(int actionIdx) override
    {
        if (actionIdx != static_cast<int>(endless::ActionId::kLeftFootSwitchPress))
        {
            return;
        }

        auto tapSample = processedSamples;

        if (hasPreviousTap)
        {
            auto deltaSamples = tapSample - previousTapSample;
            if (deltaSamples > 0)
            {
                setTempoFromInterval(deltaSamples);
            }
        }

        previousTapSample = tapSample;
        hasPreviousTap = true;
    }

    Color getStateLedColor() override
    {
        return Color::kLightYellow;
    }

  private:
    float getFeedbackGain() const
    {
        auto shapedFeedback = std::pow(feedbackAmount, 1.15f);
        auto tapeLoss = 0.95f - 0.10f * saturationAmount;
        return (0.12f + 0.72f * shapedFeedback) * tapeLoss;
    }

    float getWriteLevel() const
    {
        return 0.92f - 0.12f * saturationAmount;
    }

    float getFeedbackDamping() const
    {
        return kFeedbackDampingMin + (1.0f - saturationAmount) * (kFeedbackDampingMax - kFeedbackDampingMin);
    }

    float getWobbleSamples()
    {
        auto wowIncrement = kTwoPi * kWowRateHz / static_cast<float>(kSampleRate);
        auto flutterIncrement = kTwoPi * kFlutterRateHz / static_cast<float>(kSampleRate);

        wowPhase = wrapPhase(wowPhase + wowIncrement);
        flutterPhase = wrapPhase(flutterPhase + flutterIncrement);

        auto wobbleTargetSeconds =
          std::sin(wowPhase) * kWowDepthSeconds + std::sin(flutterPhase) * kFlutterDepthSeconds;

        wobbleStateSeconds += kWobbleSmoothing * (wobbleTargetSeconds - wobbleStateSeconds);
        return wobbleStateSeconds * static_cast<float>(kSampleRate);
    }

    float highpassFeedback(float input, float& previousInput, float& previousOutput) const
    {
        auto output = input - previousInput + kDcBlockCoefficient * previousOutput;
        previousInput = input;
        previousOutput = output;
        return output;
    }

    float readDelaySample(const float* delayLine, float readPosition) const
    {
        auto wrappedReadPosition = wrapIndex(readPosition, static_cast<float>(kDelayLineSamples));

        auto sampleIdx = static_cast<int>(wrappedReadPosition);
        auto fraction = wrappedReadPosition - static_cast<float>(sampleIdx);

        auto idx0 = sampleIdx - 1;
        auto idx1 = sampleIdx;
        auto idx2 = sampleIdx + 1;
        auto idx3 = sampleIdx + 2;

        if (idx0 < 0)
        {
            idx0 += kDelayLineSamples;
        }
        if (idx2 >= kDelayLineSamples)
        {
            idx2 -= kDelayLineSamples;
        }
        if (idx3 >= kDelayLineSamples)
        {
            idx3 -= kDelayLineSamples;
        }

        auto x0 = delayLine[idx0];
        auto x1 = delayLine[idx1];
        auto x2 = delayLine[idx2];
        auto x3 = delayLine[idx3];

        auto c0 = x1;
        auto c1 = 0.5f * (x2 - x0);
        auto c2 = x0 - 2.5f * x1 + 2.0f * x2 - 0.5f * x3;
        auto c3 = 0.5f * (x3 - x0) + 1.5f * (x1 - x2);
        return ((c3 * fraction + c2) * fraction + c1) * fraction + c0;
    }

    void advanceWriteIndex()
    {
        ++writeIndex;
        if (writeIndex >= kDelayLineSamples)
        {
            writeIndex = 0;
        }
    }

    void resetState()
    {
        writeIndex = 0;
        feedbackFilterLeft = 0.0f;
        feedbackFilterRight = 0.0f;
        feedbackDcInputLeft = 0.0f;
        feedbackDcInputRight = 0.0f;
        feedbackDcStateLeft = 0.0f;
        feedbackDcStateRight = 0.0f;
        wowPhase = 0.0f;
        flutterPhase = 0.0f;
        wobbleStateSeconds = 0.0f;
        processedSamples = 0;
        previousTapSample = 0;
        hasPreviousTap = false;
        setTempoBpm(kDefaultTempoBpm);
    }

    void clearDelayLine()
    {
        if (delayLineLeft != nullptr)
        {
            std::fill_n(delayLineLeft, kDelayLineSamples, 0.0f);
        }

        if (delayLineRight != nullptr)
        {
            std::fill_n(delayLineRight, kDelayLineSamples, 0.0f);
        }
    }

    void setTempoFromInterval(unsigned long long intervalSamples)
    {
        auto intervalSeconds = static_cast<float>(intervalSamples) / static_cast<float>(kSampleRate);
        if (intervalSeconds <= 0.0f)
        {
            return;
        }

        auto bpm = 60.0f / intervalSeconds;
        setTempoBpm(bpm);
    }

    void setTempoBpm(float bpm)
    {
        auto clampedBpm = std::clamp(bpm, kMinTempoBpm, kMaxTempoBpm);
        auto requestedDelaySamples = (60.0f / clampedBpm) * static_cast<float>(kSampleRate);
        auto maxDelaySamples = static_cast<float>(kDelayLineSamples - 4);
        currentDelaySamples = std::clamp(requestedDelaySamples,
                                         kMinDelaySeconds * static_cast<float>(kSampleRate),
                                         maxDelaySamples);
    }

    float* delayLineLeft = nullptr;
    float* delayLineRight = nullptr;
    int writeIndex = 0;
    float feedbackFilterLeft = 0.0f;
    float feedbackFilterRight = 0.0f;
    float feedbackDcInputLeft = 0.0f;
    float feedbackDcInputRight = 0.0f;
    float feedbackDcStateLeft = 0.0f;
    float feedbackDcStateRight = 0.0f;
    float currentDelaySamples = (60.0f / kDefaultTempoBpm) * static_cast<float>(kSampleRate);
    float feedbackAmount = 0.62f;
    float saturationAmount = 0.28f;
    float mixAmount = 0.32f;
    float wowPhase = 0.0f;
    float flutterPhase = 0.0f;
    float wobbleStateSeconds = 0.0f;
    unsigned long long processedSamples = 0;
    unsigned long long previousTapSample = 0;
    bool hasPreviousTap = false;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static TapeDelayEffect effect;
    return &effect;
}
