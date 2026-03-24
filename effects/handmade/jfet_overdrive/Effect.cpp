#include "source/SelectedEffect.h"

#include "source/dsp/EffectDsp.h"

#include <algorithm>
#include <cmath>

namespace
{
constexpr int kOversampleFactor = 4;

float shapeJfetStage(float input)
{
    auto clamped = fxdsp::clamp(input, -3.5f, 3.5f);
    auto magnitude = std::fabs(clamped);
    if (clamped >= 0.0f)
    {
        return clamped / (1.0f + 0.72f * magnitude);
    }

    return 0.90f * clamped / (1.0f + 0.34f * magnitude);
}

class JfetOverdriveEffect : public fxdsp::EffectBase
{
  public:
    void init() override
    {
        resetChannel(leftChannel);
        resetChannel(rightChannel);
        applyDefaultParameterValues();
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> /* buffer */) override {}

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            *leftIt = processChannel(*leftIt, leftChannel);
            *rightIt = processChannel(*rightIt, rightChannel);
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.40f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.52f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.70f };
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
            driveAmount = clampedValue;
            updateVoice();
            break;
        case 1:
            characterAmount = clampedValue;
            updateVoice();
            break;
        case 2:
            outputLevel = 0.40f + 1.04f * clampedValue;
            break;
        default:
            break;
        }
    }

    Color getStateLedColor() override
    {
        return Color::kBeige;
    }

  private:
    struct ChannelState
    {
        fxdsp::OnePoleLowpass inputCoupling;
        fxdsp::OnePoleLowpass contourFilter;
        fxdsp::OnePoleLowpass sourceFollower;
        fxdsp::OnePoleLowpass postFilter;
        fxdsp::DcBlocker dcBlocker;
        float previousInput = 0.0f;
        float previousStageOutput = 0.0f;
    };

    static void resetChannel(ChannelState& channel)
    {
        channel.inputCoupling.reset();
        channel.contourFilter.reset();
        channel.sourceFollower.reset();
        channel.postFilter.reset();
        channel.dcBlocker.reset();
        channel.previousInput = 0.0f;
        channel.previousStageOutput = 0.0f;
    }

    void updateVoice()
    {
        auto inputCutoffHz = 26.0f + 70.0f * (1.0f - characterAmount);
        auto contourCutoffHz = 1100.0f + 2000.0f * characterAmount;
        auto sourceCutoffHz = 90.0f + 220.0f * (1.0f - characterAmount);
        auto postCutoffHz = 2200.0f + 2000.0f * characterAmount;

        leftChannel.inputCoupling.setCutoffHz(inputCutoffHz);
        rightChannel.inputCoupling.setCutoffHz(inputCutoffHz);
        leftChannel.contourFilter.setCutoffHz(contourCutoffHz);
        rightChannel.contourFilter.setCutoffHz(contourCutoffHz);
        leftChannel.sourceFollower.setCutoffHz(sourceCutoffHz);
        rightChannel.sourceFollower.setCutoffHz(sourceCutoffHz);
        leftChannel.postFilter.setCutoffHz(postCutoffHz);
        rightChannel.postFilter.setCutoffHz(postCutoffHz);

        pregain = 1.0f + 7.0f * driveAmount * driveAmount;
        sourceDegeneration = 0.12f + 0.36f * characterAmount;
        cleanBlend = 0.16f + 0.12f * (1.0f - characterAmount);
        bias = -0.01f + 0.06f * (characterAmount - 0.5f);
    }

    float processChannel(float input, ChannelState& channel)
    {
        auto previousSample = channel.previousInput;
        channel.previousInput = input;
        auto oversampledOutput = 0.0f;

        for (int phase = 0; phase < kOversampleFactor; ++phase)
        {
            auto interpolation = static_cast<float>(phase + 1) / static_cast<float>(kOversampleFactor);
            auto oversampledInput = fxdsp::lerp(previousSample, input, interpolation);
            auto highpassed = oversampledInput - channel.inputCoupling.process(oversampledInput);
            auto contoured = 0.80f * highpassed + 0.20f * channel.contourFilter.process(highpassed);
            auto sourceVoltage = channel.sourceFollower.process(channel.previousStageOutput);
            auto stageInput = pregain * contoured - sourceDegeneration * sourceVoltage + bias;
            auto stageOutput = shapeJfetStage(stageInput);
            channel.previousStageOutput = stageOutput;
            auto opened = stageOutput + cleanBlend * contoured;
            oversampledOutput = channel.postFilter.process(opened);
        }

        auto blocked = channel.dcBlocker.process(oversampledOutput);
        return fxdsp::clampAudio(outputLevel * blocked);
    }

    ChannelState leftChannel;
    ChannelState rightChannel;
    float driveAmount = 0.40f;
    float characterAmount = 0.52f;
    float outputLevel = 1.0f;
    float pregain = 1.0f;
    float sourceDegeneration = 0.2f;
    float cleanBlend = 0.2f;
    float bias = 0.0f;
};
}

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static JfetOverdriveEffect effect;
    return &effect;
}
