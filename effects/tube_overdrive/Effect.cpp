#include "Effect.h"

#include "../../source/dsp/EffectDsp.h"

#include <algorithm>

namespace
{
float shapeTube(float input, float drive)
{
    auto pregain = 1.0f + 18.0f * drive * drive;
    auto biased = input * pregain + 0.10f * drive;
    auto positive = fxdsp::fastTanh(1.15f * biased);
    auto negative = fxdsp::fastTanh(0.82f * biased);
    auto shaped = biased >= 0.0f ? positive : negative;
    return shaped / (1.0f + 0.38f * drive);
}
}

class TubeOverdriveEffect : public Patch
{
  public:
    void init() override
    {
        inputTiltLeft.reset();
        inputTiltRight.reset();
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

            auto emphasizedLeft = inputLeft + 0.45f * (inputLeft - inputTiltLeft.process(inputLeft));
            auto emphasizedRight = inputRight + 0.45f * (inputRight - inputTiltRight.process(inputRight));

            auto drivenLeft = dcBlockerLeft.process(shapeTube(emphasizedLeft, driveAmount));
            auto drivenRight = dcBlockerRight.process(shapeTube(emphasizedRight, driveAmount));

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
            break;
        case 1:
            toneAmount = clampedValue;
            toneFilterLeft.setCutoffHz(850.0f + 5200.0f * toneAmount);
            toneFilterRight.setCutoffHz(850.0f + 5200.0f * toneAmount);
            inputTiltLeft.setCutoffHz(160.0f + 480.0f * toneAmount);
            inputTiltRight.setCutoffHz(160.0f + 480.0f * toneAmount);
            break;
        case 2:
            outputLevel = 0.42f + 1.08f * clampedValue;
            break;
        default:
            break;
        }
    }

    void handleAction(int /* actionIdx */) override {}

    Color getStateLedColor() override
    {
        return Color::kLightGreen;
    }

  private:
    fxdsp::OnePoleLowpass inputTiltLeft;
    fxdsp::OnePoleLowpass inputTiltRight;
    fxdsp::OnePoleLowpass toneFilterLeft;
    fxdsp::OnePoleLowpass toneFilterRight;
    fxdsp::DcBlocker dcBlockerLeft;
    fxdsp::DcBlocker dcBlockerRight;
    float driveAmount = 0.42f;
    float toneAmount = 0.56f;
    float outputLevel = 1.0f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static TubeOverdriveEffect effect;
    return &effect;
}
