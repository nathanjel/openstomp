#include "source/SelectedEffect.h"

#include "source/dsp/EffectDsp.h"

#include <algorithm>
#include <cmath>

namespace
{
float shapeLfo(float lfoValue, float amount)
{
    auto unipolar = 0.5f + 0.5f * lfoValue;
    auto curved = std::pow(unipolar, 1.0f + 2.0f * amount);
    auto choppy = 1.0f - std::pow(1.0f - unipolar, 1.0f + 7.0f * amount);
    return fxdsp::clamp((1.0f - amount) * curved + amount * choppy, 0.0f, 1.0f);
}
}

class TremoloEffect : public fxdsp::EffectBase
{
  public:
    void init() override
    {
        lfo.reset();
        applyDefaultParameterValues();
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> /* buffer */) override {}

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        auto dryBlend = 1.0f - mixAmount;
        auto wetBlend = mixAmount;
        auto floor = 0.03f + 0.35f * (1.0f - amount);
        auto depth = 0.35f + 0.65f * amount;
        auto makeupGain = 1.0f + 0.28f * amount;

        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            auto modulation = shapeLfo(lfo.next(), amount);
            auto gain = floor + depth * modulation;

            auto modulatedLeft = makeupGain * gain * *leftIt;
            auto modulatedRight = makeupGain * gain * *rightIt;

            *leftIt = fxdsp::clampAudio(dryBlend * *leftIt + wetBlend * modulatedLeft);
            *rightIt = fxdsp::clampAudio(dryBlend * *rightIt + wetBlend * modulatedRight);
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.68f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.24f };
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
            lfo.setRateHz(1.2f + 9.5f * std::pow(speed, 1.35f));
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
    fxdsp::SineLfo lfo;
    float amount = 0.68f;
    float speed = 0.24f;
    float mixAmount = 1.0f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static TremoloEffect effect;
    return &effect;
}
