#include "Effect.h"

#include "../../source/dsp/EffectDsp.h"

#include <algorithm>
#include <cmath>

namespace
{
float shapeDiode(float input, float drive)
{
    auto pregain = 1.0f + 28.0f * drive * drive;
    auto threshold = 0.18f + 0.16f * (1.0f - drive);
    auto x = input * pregain;
    auto magnitude = std::fabs(x);

    if (magnitude <= threshold)
    {
        return x / (1.0f + 0.42f * drive);
    }

    auto excess = magnitude - threshold;
    auto compressed = threshold + excess / (1.0f + 5.2f * excess);
    return std::copysign(compressed, x) / (1.0f + 0.42f * drive);
}
}

class DiodeOverdriveEffect : public Patch
{
  public:
    void init() override
    {
        inputTightenLeft.reset();
        inputTightenRight.reset();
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

            auto tightenedLeft = inputLeft + 0.62f * (inputLeft - inputTightenLeft.process(inputLeft));
            auto tightenedRight = inputRight + 0.62f * (inputRight - inputTightenRight.process(inputRight));

            auto drivenLeft = dcBlockerLeft.process(shapeDiode(tightenedLeft, driveAmount));
            auto drivenRight = dcBlockerRight.process(shapeDiode(tightenedRight, driveAmount));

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
            return ParameterMetadata{ 0.0f, 1.0f, 0.36f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.58f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.66f };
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
            toneFilterLeft.setCutoffHz(1200.0f + 6400.0f * toneAmount);
            toneFilterRight.setCutoffHz(1200.0f + 6400.0f * toneAmount);
            inputTightenLeft.setCutoffHz(220.0f + 620.0f * toneAmount);
            inputTightenRight.setCutoffHz(220.0f + 620.0f * toneAmount);
            break;
        case 2:
            outputLevel = 0.34f + 1.06f * clampedValue;
            break;
        default:
            break;
        }
    }

    void handleAction(int /* actionIdx */) override {}

    Color getStateLedColor() override
    {
        return Color::kRed;
    }

  private:
    fxdsp::OnePoleLowpass inputTightenLeft;
    fxdsp::OnePoleLowpass inputTightenRight;
    fxdsp::OnePoleLowpass toneFilterLeft;
    fxdsp::OnePoleLowpass toneFilterRight;
    fxdsp::DcBlocker dcBlockerLeft;
    fxdsp::DcBlocker dcBlockerRight;
    float driveAmount = 0.36f;
    float toneAmount = 0.58f;
    float outputLevel = 1.0f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static DiodeOverdriveEffect effect;
    return &effect;
}
