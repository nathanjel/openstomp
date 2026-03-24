#include "source/SelectedEffect.h"

#include "source/dsp/EffectBase.h"
#include "source/dsp/Iir.h"

#include <algorithm>
#include <cmath>

namespace
{
float makeCutoffHz(float cutoffAmount)
{
    return 180.0f + 9200.0f * std::pow(cutoffAmount, 2.35f);
}
}

class IirFilterDemoEffect : public fxdsp::EffectBase
{
  public:
    void init() override
    {
        leftChannel.filter.reset();
        rightChannel.filter.reset();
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
            return ParameterMetadata{ 0.0f, 1.0f, 0.48f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.22f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.86f };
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
            cutoffAmount = clampedValue;
            updateCoefficients();
            break;
        case 1:
            resonanceAmount = clampedValue;
            updateCoefficients();
            break;
        case 2:
            wetMix = clampedValue;
            break;
        default:
            break;
        }
    }

    Color getStateLedColor() override
    {
        return Color::kDimBlue;
    }

  private:
    struct ChannelState
    {
        fxdsp::Biquad filter;
    };

    void updateCoefficients()
    {
        auto cutoffHz = makeCutoffHz(cutoffAmount);
        auto q = 0.58f + 8.8f * std::pow(resonanceAmount, 2.0f);
        auto coefficients = fxdsp::makeLowpassBiquad(cutoffHz, q);

        leftChannel.filter.setCoefficients(coefficients);
        rightChannel.filter.setCoefficients(coefficients);
        wetTrim = 0.84f - 0.18f * std::min(resonanceAmount, 0.95f);
    }

    float processSample(float input, ChannelState& channel)
    {
        auto wet = wetTrim * channel.filter.process(input);
        auto output = fxdsp::lerp(input, wet, wetMix);
        return fxdsp::clampAudio(output);
    }

    ChannelState leftChannel;
    ChannelState rightChannel;
    float cutoffAmount = 0.48f;
    float resonanceAmount = 0.22f;
    float wetMix = 0.86f;
    float wetTrim = 0.84f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static IirFilterDemoEffect effect;
    return &effect;
}
