#include "source/SelectedEffect.h"

#include "source/dsp/EffectDsp.h"

#include <algorithm>
#include <array>
#include <cmath>

namespace
{
constexpr size_t kStageCount = 4;
constexpr std::array<float, kStageCount> kStageRatios{ 0.58f, 0.92f, 1.38f, 2.05f };

float expInterpolate(float minimum, float maximum, float t)
{
    return std::exp(fxdsp::lerp(std::log(minimum), std::log(maximum), t));
}

float makeAllpassCoefficient(float frequencyHz)
{
    auto clampedFrequency = fxdsp::clamp(frequencyHz, 80.0f, 6000.0f);
    auto tangent = std::tan(fxdsp::kPi * clampedFrequency / static_cast<float>(Patch::kSampleRate));
    return (tangent - 1.0f) / (tangent + 1.0f);
}

class AllpassStage
{
  public:
    void reset()
    {
        previousInput = 0.0f;
        previousOutput = 0.0f;
    }

    void setCoefficient(float nextCoefficient)
    {
        coefficient = fxdsp::clamp(nextCoefficient, -0.98f, 0.98f);
    }

    float process(float input)
    {
        auto output = -coefficient * input + previousInput + coefficient * previousOutput;
        previousInput = input;
        previousOutput = output;
        return output;
    }

  private:
    float coefficient = 0.0f;
    float previousInput = 0.0f;
    float previousOutput = 0.0f;
};
}

class PhaserEffect : public fxdsp::EffectBase
{
  public:
    void init() override
    {
        lfo.reset();
        resetChannel(leftChannel);
        resetChannel(rightChannel);
        accentFilterLeft.reset();
        accentFilterRight.reset();
        applyDefaultParameterValues();
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> /* buffer */) override {}

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        auto feedbackAmount = 0.18f + 0.30f * amount;
        auto wetLevel = 0.84f + 0.08f * amount;
        auto outputTrim = 0.62f;
        auto accentGain = 0.35f + 0.85f * amount;

        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            auto inputLeft = *leftIt;
            auto inputRight = *rightIt;
            auto modulation = 0.5f + 0.5f * lfo.next();

            updateSweep(leftChannel, modulation);
            updateSweep(rightChannel, modulation);

            auto phasedLeft = processSample(inputLeft, leftChannel, feedbackAmount);
            auto phasedRight = processSample(inputRight, rightChannel, feedbackAmount);
            auto coreLeft = outputTrim * (inputLeft + wetLevel * phasedLeft);
            auto coreRight = outputTrim * (inputRight + wetLevel * phasedRight);
            auto accentSourceLeft = inputLeft - phasedLeft;
            auto accentSourceRight = inputRight - phasedRight;
            auto accentLeft = accentGain * accentFilterLeft.process(accentSourceLeft);
            auto accentRight = accentGain * accentFilterRight.process(accentSourceRight);
            auto phaserLeft = coreLeft + accentLeft;
            auto phaserRight = coreRight + accentRight;

            *leftIt = fxdsp::clampAudio(fxdsp::lerp(inputLeft, phaserLeft, mixAmount));
            *rightIt = fxdsp::clampAudio(fxdsp::lerp(inputRight, phaserRight, mixAmount));
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.78f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.14f };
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
            amount = clampedValue;
            break;
        case 1:
            speed = clampedValue;
            lfo.setRateHz(0.07f + 1.8f * std::pow(speed, 1.20f));
            break;
        case 2:
            mixAmount = clampedValue;
            break;
        default:
            break;
        }
    }

    Color getStateLedColor() override
    {
        return Color::kLightBlueColor;
    }

  private:
    struct ChannelState
    {
        std::array<AllpassStage, kStageCount> stages;
        float feedbackSample = 0.0f;
        fxdsp::OnePoleLowpass feedbackTone;
    };

    static void resetChannel(ChannelState& channel)
    {
        for (auto& stage : channel.stages)
        {
            stage.reset();
        }
        channel.feedbackSample = 0.0f;
        channel.feedbackTone.reset();
    }

    void updateSweep(ChannelState& channel, float modulation)
    {
        auto minimumFrequency = 160.0f - 40.0f * amount;
        auto maximumFrequency = 900.0f + 1100.0f * amount;
        auto centerFrequency = expInterpolate(minimumFrequency, maximumFrequency, std::pow(modulation, 1.10f));
        auto accentFrequency = fxdsp::clamp(centerFrequency * (1.15f + 0.20f * amount),
                                            180.0f,
                                            3200.0f);
        auto accentDamping = std::max(0.22f, 0.50f - 0.18f * amount);
        accentFilterLeft.setFrequencyAndDamping(accentFrequency, accentDamping);
        accentFilterRight.setFrequencyAndDamping(accentFrequency, accentDamping);
        channel.feedbackTone.setCutoffHz(950.0f + 850.0f * amount);
        for (size_t stageIdx = 0; stageIdx < kStageCount; ++stageIdx)
        {
            channel.stages[stageIdx].setCoefficient(makeAllpassCoefficient(centerFrequency * kStageRatios[stageIdx]));
        }
    }

    static float processSample(float input, ChannelState& channel, float feedbackAmount)
    {
        auto feedbackSignal = channel.feedbackTone.process(channel.feedbackSample);
        auto stageSignal = input + feedbackAmount * feedbackSignal;
        for (auto& stage : channel.stages)
        {
            stageSignal = stage.process(stageSignal);
        }
        channel.feedbackSample = stageSignal;
        return stageSignal;
    }

    fxdsp::SineLfo lfo;
    ChannelState leftChannel;
    ChannelState rightChannel;
    fxdsp::StateVariableBandPass accentFilterLeft;
    fxdsp::StateVariableBandPass accentFilterRight;
    float amount = 0.78f;
    float speed = 0.14f;
    float mixAmount = 1.0f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static PhaserEffect effect;
    return &effect;
}
