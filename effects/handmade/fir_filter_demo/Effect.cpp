#include "source/SelectedEffect.h"

#include "source/dsp/EffectBase.h"
#include "source/dsp/Fir.h"

#include <algorithm>
#include <array>
#include <cmath>

namespace
{
constexpr size_t kFirTaps = 31;

float makeCutoffHz(float cutoffAmount)
{
    return 220.0f + 7800.0f * std::pow(cutoffAmount, 2.1f);
}
}

class FirFilterDemoEffect : public fxdsp::EffectBase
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
            return ParameterMetadata{ 0.0f, 1.0f, 0.44f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.24f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.82f };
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
            focusAmount = clampedValue;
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
        return Color::kDimCyan;
    }

  private:
    struct ChannelState
    {
        fxdsp::FirFilter<kFirTaps> filter;
    };

    void updateCoefficients()
    {
        auto cutoffHz = makeCutoffHz(cutoffAmount);
        auto bandLowHz = std::max(70.0f, cutoffHz * (0.12f + 0.72f * focusAmount));
        auto lowpass = fxdsp::makeFirLowpass<kFirTaps>(cutoffHz);
        auto bandpass = fxdsp::makeFirBandpass<kFirTaps>(bandLowHz, cutoffHz);

        std::array<float, kFirTaps> blended{};
        for (size_t tapIdx = 0; tapIdx < kFirTaps; ++tapIdx)
        {
            blended[tapIdx] = fxdsp::lerp(lowpass[tapIdx], bandpass[tapIdx], focusAmount);
        }

        leftChannel.filter.setCoefficients(blended);
        rightChannel.filter.setCoefficients(blended);
        wetTrim = 0.92f + 0.34f * focusAmount;
    }

    float processSample(float input, ChannelState& channel)
    {
        auto wet = wetTrim * channel.filter.process(input);
        auto output = fxdsp::lerp(input, wet, wetMix);
        return fxdsp::clampAudio(output);
    }

    ChannelState leftChannel;
    ChannelState rightChannel;
    float cutoffAmount = 0.44f;
    float focusAmount = 0.24f;
    float wetMix = 0.82f;
    float wetTrim = 1.0f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static FirFilterDemoEffect effect;
    return &effect;
}
