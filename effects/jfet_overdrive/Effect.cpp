#include "Effect.h"

#include "../../source/dsp/EffectDsp.h"

#include <algorithm>

namespace
{
float shapeJfet(float input, float drive)
{
    auto pregain = 1.0f + 16.0f * drive * drive;
    auto x = input * pregain;
    auto positive = fxdsp::softSign(1.18f * (x + 0.08f * drive));
    auto negative = fxdsp::softSign(0.92f * (x - 0.05f * drive));
    auto shaped = x >= 0.0f ? positive : negative;
    return shaped * (0.86f - 0.12f * drive);
}
}

class JfetOverdriveEffect : public Patch
{
  public:
    void init() override
    {
        inputFilterLeft.reset();
        inputFilterRight.reset();
        toneFilterLeft.reset();
        toneFilterRight.reset();
        dcBlockerLeft.reset();
        dcBlockerRight.reset();
        setParamValue(0, getParameterMetadata(0).defaultValue);
        setParamValue(1, getParameterMetadata(1).defaultValue);
        setParamValue(2, getParameterMetadata(2).defaultValue);
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> /* buffer */) override {}

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            auto inputLeft = *leftIt;
            auto inputRight = *rightIt;

            auto smoothedLeft = 0.72f * inputLeft + 0.28f * inputFilterLeft.process(inputLeft);
            auto smoothedRight = 0.72f * inputRight + 0.28f * inputFilterRight.process(inputRight);

            auto drivenLeft = dcBlockerLeft.process(shapeJfet(smoothedLeft, driveAmount));
            auto drivenRight = dcBlockerRight.process(shapeJfet(smoothedRight, driveAmount));

            auto filteredLeft = toneFilterLeft.process(drivenLeft);
            auto filteredRight = toneFilterRight.process(drivenRight);

            *leftIt = fxdsp::clampAudio(outputLevel * filteredLeft);
            *rightIt = fxdsp::clampAudio(outputLevel * filteredRight);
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
            break;
        case 1:
            toneAmount = clampedValue;
            toneFilterLeft.setCutoffHz(950.0f + 5600.0f * toneAmount);
            toneFilterRight.setCutoffHz(950.0f + 5600.0f * toneAmount);
            inputFilterLeft.setCutoffHz(1800.0f + 2600.0f * toneAmount);
            inputFilterRight.setCutoffHz(1800.0f + 2600.0f * toneAmount);
            break;
        case 2:
            outputLevel = 0.42f + 1.02f * clampedValue;
            break;
        default:
            break;
        }
    }

    void handleAction(int /* actionIdx */) override {}

    Color getStateLedColor() override
    {
        return Color::kBeige;
    }

  private:
    fxdsp::OnePoleLowpass inputFilterLeft;
    fxdsp::OnePoleLowpass inputFilterRight;
    fxdsp::OnePoleLowpass toneFilterLeft;
    fxdsp::OnePoleLowpass toneFilterRight;
    fxdsp::DcBlocker dcBlockerLeft;
    fxdsp::DcBlocker dcBlockerRight;
    float driveAmount = 0.40f;
    float toneAmount = 0.52f;
    float outputLevel = 1.0f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static JfetOverdriveEffect effect;
    return &effect;
}
