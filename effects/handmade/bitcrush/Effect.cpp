#include "source/SelectedEffect.h"

#include "source/dsp/EffectDsp.h"

#include <cmath>

class BitcrushEffect : public fxdsp::EffectBase
{
  public:
    void init() override
    {
        applyDefaultParameterValues();
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> /* buffer */) override {}

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        auto values = std::pow(2.0f, (1.0f - paramValue) * 4.0f + 5.0f);
        auto valuesInv = 1.0f / values;

        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            *leftIt = std::round(*leftIt * values) * valuesInv;
            *rightIt = std::round(*rightIt * values) * valuesInv;
        }
    }

    ParameterMetadata getParameterMetadata(int /* paramIdx */) override
    {
        return ParameterMetadata{ 0.0f, 1.0f, 0.5f };
    }

    Color getStateLedColor() override { return state ? Color::kBlue : Color::kDimBlue; }

    void setParamValue(int idx, float value) override
    {
        if (idx == 0)
        {
            paramValue = value;
        }
    }

    void handleAction(int /* idx */) override { state = !state; }

  private:
    bool state = false;
    float paramValue = 0.5f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static BitcrushEffect effect;
    return &effect;
}
