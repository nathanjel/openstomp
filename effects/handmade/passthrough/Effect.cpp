#include "source/SelectedEffect.h"

#include "source/dsp/EffectDsp.h"

class PassthroughEffect : public fxdsp::EffectBase
{
  public:
    void init() override {}

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> /* buffer */) override {}

    void processAudio(std::span<float> /* audioBufferLeft */,
                      std::span<float> /* audioBufferRight */) override
    {
    }

    ParameterMetadata getParameterMetadata(int /* paramIdx */) override
    {
        return ParameterMetadata{ 0.0f, 1.0f, 0.0f };
    }

    void setParamValue(int /* paramIdx */, float /* value */) override {}

    Color getStateLedColor() override { return Color::kDimGreen; }
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static PassthroughEffect effect;
    return &effect;
}
