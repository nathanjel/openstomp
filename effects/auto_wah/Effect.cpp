#include "Effect.h"

#include "../../source/dsp/EffectDsp.h"

#include <algorithm>
#include <cmath>

class AutoWahEffect : public Patch
{
  public:
    void init() override
    {
        fastEnvelopeFollower.reset();
        slowEnvelopeFollower.reset();
        inputTiltLeft.reset();
        inputTiltRight.reset();
        filterLeft.reset();
        filterRight.reset();
        accentFilterLeft.reset();
        accentFilterRight.reset();
        setParamValue(0, getParameterMetadata(0).defaultValue);
        setParamValue(1, getParameterMetadata(1).defaultValue);
        setParamValue(2, getParameterMetadata(2).defaultValue);
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> /* buffer */) override {}

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        auto dryGain = std::cos(mixAmount * 0.5f * fxdsp::kPi);
        auto wetGain = std::sin(mixAmount * 0.5f * fxdsp::kPi);
        auto sweepDepthHz = 1200.0f + 3600.0f * amount;
        auto mainGain = 1.7f + 3.4f * amount;
        auto accentGain = 1.1f + 2.2f * amount;
        auto mainDamping = std::max(0.26f, 0.56f - 0.22f * amount);
        auto accentDamping = std::max(0.22f, 0.44f - 0.18f * amount);

        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            auto inputLeft = *leftIt;
            auto inputRight = *rightIt;
            auto emphasizedLeft = inputLeft + 1.15f * (inputLeft - inputTiltLeft.process(inputLeft));
            auto emphasizedRight = inputRight + 1.15f * (inputRight - inputTiltRight.process(inputRight));
            auto detectorInput = 0.5f * (std::fabs(emphasizedLeft) + std::fabs(emphasizedRight));
            auto detectorDrive = detectorInput * (1.0f + 3.1f * amount);
            auto fastEnvelope = fastEnvelopeFollower.process(detectorDrive);
            auto slowEnvelope = slowEnvelopeFollower.process(detectorDrive);
            auto transientEnvelope = std::max(fastEnvelope - 0.70f * slowEnvelope, 0.0f);
            auto sustainEnvelope = std::min(fastEnvelope * 0.20f, 0.16f);
            auto sweepControl = std::clamp((5.6f + 5.2f * amount) * transientEnvelope + sustainEnvelope,
                                           0.0f,
                                           1.0f);
            auto normalizedEnvelope = std::pow(sweepControl, 0.64f);
            auto centerFrequencyHz = 170.0f + sweepDepthHz * normalizedEnvelope;
            auto accentFrequencyHz = std::min(0.21f * static_cast<float>(kSampleRate),
                                              centerFrequencyHz * (1.45f + 0.12f * amount) + 110.0f);

            filterLeft.setFrequencyAndDamping(centerFrequencyHz, mainDamping);
            filterRight.setFrequencyAndDamping(centerFrequencyHz, mainDamping);
            accentFilterLeft.setFrequencyAndDamping(accentFrequencyHz, accentDamping);
            accentFilterRight.setFrequencyAndDamping(accentFrequencyHz, accentDamping);

            auto mainLeft = filterLeft.process(emphasizedLeft);
            auto mainRight = filterRight.process(emphasizedRight);
            auto accentLeft = accentFilterLeft.process(emphasizedLeft);
            auto accentRight = accentFilterRight.process(emphasizedRight);
            auto wetLeft = fxdsp::fastTanh(mainGain * mainLeft + accentGain * accentLeft);
            auto wetRight = fxdsp::fastTanh(mainGain * mainRight + accentGain * accentRight);

            *leftIt = fxdsp::clampAudio(dryGain * inputLeft + wetGain * wetLeft);
            *rightIt = fxdsp::clampAudio(dryGain * inputRight + wetGain * wetRight);
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.62f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.54f };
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
            amount = clampedValue;
            break;
        case 1:
            speed = clampedValue;
            fastEnvelopeFollower.setTimesMs(0.7f + (1.0f - speed) * 3.0f, 18.0f + (1.0f - speed) * 90.0f);
            slowEnvelopeFollower.setTimesMs(8.0f + (1.0f - speed) * 24.0f, 140.0f + (1.0f - speed) * 260.0f);
            inputTiltLeft.setCutoffHz(320.0f + 1100.0f * speed);
            inputTiltRight.setCutoffHz(320.0f + 1100.0f * speed);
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
        return Color::kPastelGreen;
    }

  private:
    fxdsp::EnvelopeFollower fastEnvelopeFollower;
    fxdsp::EnvelopeFollower slowEnvelopeFollower;
    fxdsp::OnePoleLowpass inputTiltLeft;
    fxdsp::OnePoleLowpass inputTiltRight;
    fxdsp::StateVariableBandPass filterLeft;
    fxdsp::StateVariableBandPass filterRight;
    fxdsp::StateVariableBandPass accentFilterLeft;
    fxdsp::StateVariableBandPass accentFilterRight;
    float amount = 0.62f;
    float speed = 0.54f;
    float mixAmount = 0.72f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static AutoWahEffect effect;
    return &effect;
}
