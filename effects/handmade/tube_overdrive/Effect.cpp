#include "source/SelectedEffect.h"

#include "source/dsp/EffectDsp.h"

#include <algorithm>
#include <cmath>

namespace
{
constexpr int kOversampleFactor = 4;
constexpr float kInverseOversampleFactor = 1.0f / static_cast<float>(kOversampleFactor);

float shapeOutputStage(float input)
{
    auto clamped = fxdsp::clamp(input, -3.5f, 3.5f);
    if (clamped >= 0.0f)
    {
        return fxdsp::fastTanh(1.18f * clamped);
    }

    return 0.68f * fxdsp::fastTanh(0.78f * clamped);
}

void setOversampledCutoff(fxdsp::OnePoleLowpass& filter, float cutoffHz)
{
    filter.setCutoffHz(cutoffHz * kInverseOversampleFactor);
}

struct TriodeStageModel
{
    using Parameters = fxdsp::TubeStageParameters;

    static float current(float voltage, const Parameters& parameters)
    {
        auto shape = std::max(parameters.shape, 0.04f);
        auto x = (voltage + parameters.bias) / shape;
        constexpr float kSmoothness = 0.08f;
        constexpr float kSaturation = 0.55f;
        constexpr float kFloor = 0.02f;

        auto radical = std::sqrt(x * x + kSmoothness);
        auto conduction = 0.5f * (x + radical);
        auto saturated = conduction / (1.0f + kSaturation * conduction);
        auto plateCurve = saturated * std::sqrt(conduction + kFloor);
        return parameters.transconductance * plateCurve + parameters.leak * voltage;
    }

    static float slope(float voltage, const Parameters& parameters)
    {
        auto shape = std::max(parameters.shape, 0.04f);
        auto x = (voltage + parameters.bias) / shape;
        constexpr float kSmoothness = 0.08f;
        constexpr float kSaturation = 0.55f;
        constexpr float kFloor = 0.02f;

        auto radical = std::sqrt(x * x + kSmoothness);
        auto conduction = 0.5f * (x + radical);
        auto conductionSlope = 0.5f * (1.0f + x / radical);
        auto denominator = 1.0f + kSaturation * conduction;
        auto saturated = conduction / denominator;
        auto saturatedSlope = conductionSlope / (denominator * denominator);
        auto root = std::sqrt(conduction + kFloor);
        auto plateSlope = saturatedSlope * root + saturated * (0.5f * conductionSlope / root);
        return (parameters.transconductance / shape) * plateSlope + parameters.leak;
    }
};

class TubeOverdriveEffect : public fxdsp::EffectBase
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
            return ParameterMetadata{ 0.0f, 1.0f, 0.42f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.56f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.72f };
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
            outputLevel = 0.40f + 1.10f * clampedValue;
            break;
        default:
            break;
        }
    }

    Color getStateLedColor() override
    {
        return Color::kLightGreen;
    }

  private:
    struct ChannelState
    {
        fxdsp::OnePoleLowpass inputCoupling;
        fxdsp::OnePoleLowpass couplingMemory;
        fxdsp::OnePoleLowpass interstageFilter;
        fxdsp::OnePoleLowpass plateFilter;
        fxdsp::OnePoleLowpass chargeFollower;
        fxdsp::OnePoleLowpass sagFollower;
        fxdsp::OnePoleLowpass postFilter;
        fxdsp::DcBlocker dcBlocker;
        fxdsp::NewtonDriveSolver<TriodeStageModel> firstStage;
        float previousInput = 0.0f;
    };

    static void resetChannel(ChannelState& channel)
    {
        channel.inputCoupling.reset();
        channel.couplingMemory.reset();
        channel.interstageFilter.reset();
        channel.plateFilter.reset();
        channel.chargeFollower.reset();
        channel.sagFollower.reset();
        channel.postFilter.reset();
        channel.dcBlocker.reset();
        channel.firstStage.reset();
        channel.previousInput = 0.0f;
    }

    void updateVoice()
    {
        auto inputCutoffHz = 36.0f + 90.0f * (1.0f - characterAmount);
        auto couplingCutoffHz = 18.0f + 70.0f * (1.0f - characterAmount);
        auto interstageCutoffHz = 900.0f + 1300.0f * characterAmount;
        auto plateCutoffHz = 1800.0f + 1700.0f * characterAmount;
        auto chargeCutoffHz = 6.0f + 10.0f * (1.0f - characterAmount);
        auto sagCutoffHz = 2.5f + 6.0f * (1.0f - characterAmount);
        auto postCutoffHz = 1250.0f + 1450.0f * characterAmount;

        setOversampledCutoff(leftChannel.inputCoupling, inputCutoffHz);
        setOversampledCutoff(rightChannel.inputCoupling, inputCutoffHz);
        setOversampledCutoff(leftChannel.couplingMemory, couplingCutoffHz);
        setOversampledCutoff(rightChannel.couplingMemory, couplingCutoffHz);
        setOversampledCutoff(leftChannel.interstageFilter, interstageCutoffHz);
        setOversampledCutoff(rightChannel.interstageFilter, interstageCutoffHz);
        setOversampledCutoff(leftChannel.plateFilter, plateCutoffHz);
        setOversampledCutoff(rightChannel.plateFilter, plateCutoffHz);
        setOversampledCutoff(leftChannel.chargeFollower, chargeCutoffHz);
        setOversampledCutoff(rightChannel.chargeFollower, chargeCutoffHz);
        setOversampledCutoff(leftChannel.sagFollower, sagCutoffHz);
        setOversampledCutoff(rightChannel.sagFollower, sagCutoffHz);
        setOversampledCutoff(leftChannel.postFilter, postCutoffHz);
        setOversampledCutoff(rightChannel.postFilter, postCutoffHz);

        auto inputConductance = 0.96f + 2.70f * driveAmount;
        auto shuntConductance = 0.08f + 0.12f * (1.0f - characterAmount);
        fxdsp::TubeStageParameters stageParameters{
            1.12f + 1.84f * driveAmount,
            0.48f - 0.08f * driveAmount + 0.04f * (1.0f - characterAmount),
            0.04f + 0.20f * (characterAmount - 0.5f),
            0.008f + 0.016f * (1.0f - characterAmount),
        };

        configureStage(leftChannel.firstStage, inputConductance, shuntConductance, stageParameters);
        configureStage(rightChannel.firstStage, inputConductance, shuntConductance, stageParameters);

        pregain = 1.0f + 6.2f * driveAmount;
        sagAmount = 0.03f + 0.07f * characterAmount;
        chargeAmount = 0.008f + 0.030f * characterAmount;
        secondStageGain = 0.76f + 0.40f * driveAmount;
        secondStageBias = 0.02f + 0.06f * (characterAmount - 0.5f);
        plateBlend = 0.18f + 0.20f * characterAmount;
    }

    static void configureStage(fxdsp::NewtonDriveSolver<TriodeStageModel>& stage,
                               float inputConductance,
                               float shuntConductance,
                               const fxdsp::TubeStageParameters& parameters)
    {
        stage.setConductances(inputConductance, shuntConductance);
        stage.setParameters(parameters);
        stage.setIterations(3);
        stage.setVoltageLimit(1.8f);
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
            auto sag = channel.sagFollower.process(std::max(std::fabs(highpassed) - 0.02f, 0.0f));
            auto charge = channel.chargeFollower.getState();
            auto drivenInput = pregain * highpassed / (1.0f + sagAmount * sag) - chargeAmount * charge;

            auto stageA = channel.firstStage.process(drivenInput);
            auto gridCharge = std::max(stageA - 0.22f, 0.0f);
            channel.chargeFollower.process(gridCharge);
            auto softenedStageA = stageA - plateBlend * channel.plateFilter.process(stageA);
            auto coupled = softenedStageA - channel.couplingMemory.process(softenedStageA);
            auto filteredInterstage = channel.interstageFilter.process(coupled);
            auto interstage = filteredInterstage;
            auto stageBInput = secondStageGain * interstage + secondStageBias;
            auto stageB = shapeOutputStage(stageBInput);
            auto voiced = stageB;
            oversampledOutput += channel.postFilter.process(voiced);
        }

        auto decimated = oversampledOutput * kInverseOversampleFactor;
        auto blocked = channel.dcBlocker.process(decimated);
        return fxdsp::clampAudio(outputLevel * blocked);
    }

    ChannelState leftChannel;
    ChannelState rightChannel;
    float driveAmount = 0.42f;
    float characterAmount = 0.56f;
    float outputLevel = 1.0f;
    float pregain = 1.0f;
    float sagAmount = 0.12f;
    float chargeAmount = 0.02f;
    float secondStageGain = 1.0f;
    float secondStageBias = 0.0f;
    float plateBlend = 0.24f;
};
}

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static TubeOverdriveEffect effect;
    return &effect;
}
