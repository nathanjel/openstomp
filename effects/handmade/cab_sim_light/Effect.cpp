#include "source/SelectedEffect.h"

#include "source/dsp/EffectDsp.h"

#include <algorithm>
#include <cmath>

namespace
{
float makeToneCutoff(float toneAmount)
{
    return 1900.0f + 5200.0f * std::pow(toneAmount, 1.55f);
}
}

class CabSimLightEffect : public fxdsp::EffectBase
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
            *leftIt = processSample(*leftIt, leftChannel);
            *rightIt = processSample(*rightIt, rightChannel);
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.62f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.46f };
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
            updateFilters();
            break;
        case 1:
            toneAmount = clampedValue;
            updateFilters();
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
        return Color::kDimYellow;
    }

  private:
    struct ChannelState
    {
        fxdsp::Biquad inputHighpass;
        fxdsp::Biquad lowResonance;
        fxdsp::Biquad coneGrowl;
        fxdsp::Biquad biteBand;
        fxdsp::OnePoleLowpass darkA;
        fxdsp::OnePoleLowpass darkB;
        fxdsp::DcBlocker dcBlocker;
    };

    static void resetChannel(ChannelState& channel)
    {
        channel.inputHighpass.reset();
        channel.lowResonance.reset();
        channel.coneGrowl.reset();
        channel.biteBand.reset();
        channel.darkA.reset();
        channel.darkB.reset();
        channel.dcBlocker.reset();
    }

    void updateFilters()
    {
        auto highpassHz = 58.0f + 44.0f * amount;
        auto lowResHz = 92.0f + 34.0f * amount;
        auto growlHz = 360.0f + 220.0f * amount;
        auto biteHz = 1750.0f + 1350.0f * toneAmount;
        auto darkCutoff = makeToneCutoff(toneAmount);

        leftChannel.inputHighpass.setCoefficients(fxdsp::makeHighpassBiquad(highpassHz, 0.72f));
        rightChannel.inputHighpass.setCoefficients(fxdsp::makeHighpassBiquad(highpassHz, 0.72f));
        leftChannel.lowResonance.setCoefficients(fxdsp::makeBandpassBiquad(lowResHz, 1.05f));
        rightChannel.lowResonance.setCoefficients(fxdsp::makeBandpassBiquad(lowResHz, 1.05f));
        leftChannel.coneGrowl.setCoefficients(fxdsp::makeBandpassBiquad(growlHz, 0.85f));
        rightChannel.coneGrowl.setCoefficients(fxdsp::makeBandpassBiquad(growlHz, 0.85f));
        leftChannel.biteBand.setCoefficients(fxdsp::makeBandpassBiquad(biteHz, 1.35f));
        rightChannel.biteBand.setCoefficients(fxdsp::makeBandpassBiquad(biteHz, 1.35f));
        leftChannel.darkA.setCutoffHz(darkCutoff);
        rightChannel.darkA.setCutoffHz(darkCutoff);
        leftChannel.darkB.setCutoffHz(std::max(950.0f, darkCutoff * 0.73f));
        rightChannel.darkB.setCutoffHz(std::max(950.0f, darkCutoff * 0.73f));

        lowResGain = 0.12f + 0.42f * amount;
        growlGain = 0.08f + 0.26f * amount;
        biteGain = 0.03f + 0.28f * toneAmount;
        topTrim = 0.82f - 0.32f * amount;
    }

    float processSample(float input, ChannelState& channel)
    {
        auto filtered = channel.inputHighpass.process(input);
        auto darkA = channel.darkA.process(filtered);
        auto dark = channel.darkB.process(darkA);

        auto lowRes = channel.lowResonance.process(filtered);
        auto growl = channel.coneGrowl.process(filtered);
        auto bite = channel.biteBand.process(dark);

        auto speaker = topTrim * dark + lowResGain * lowRes + growlGain * growl + biteGain * bite;
        auto smoothed = fxdsp::fastTanh(1.18f * speaker);
        auto cleaned = channel.dcBlocker.process(smoothed);
        auto output = (1.0f - mixAmount) * input + mixAmount * cleaned;
        return fxdsp::clampAudio(output);
    }

    ChannelState leftChannel;
    ChannelState rightChannel;
    float amount = 0.62f;
    float toneAmount = 0.46f;
    float mixAmount = 1.0f;
    float lowResGain = 0.0f;
    float growlGain = 0.0f;
    float biteGain = 0.0f;
    float topTrim = 1.0f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static CabSimLightEffect effect;
    return &effect;
}
