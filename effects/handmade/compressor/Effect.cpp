#include "source/SelectedEffect.h"

#include "source/dsp/BasicFilters.h"
#include "source/dsp/EffectBase.h"
#include "source/dsp/Utils.h"

#include <algorithm>
#include <cmath>

namespace
{
float computeReductionDb(float envelope,
                         float threshold,
                         float knee,
                         float ratio)
{
    const auto safeEnvelope = std::max(envelope, 1.0e-5f);
    const auto inputDb = 20.0f * std::log10(safeEnvelope);
    const auto lower = threshold - 0.5f * knee;
    const auto upper = threshold + 0.5f * knee;

    if (inputDb <= lower)
    {
        return 0.0f;
    }

    if (inputDb >= upper)
    {
        return (1.0f - 1.0f / ratio) * (inputDb - threshold);
    }

    const auto delta = inputDb - lower;
    const auto blend = delta / knee;
    const auto compressedDb = inputDb + (1.0f / ratio - 1.0f) * (delta * delta) / (2.0f * knee);
    return inputDb - compressedDb * blend - inputDb * (1.0f - blend);
}

float dbToLinear(float db)
{
    return std::pow(10.0f, db / 20.0f);
}

float presenceLift(float input, float compressed, float sustainAmount)
{
    const auto highBand = input - compressed;
    return compressed + (0.08f + 0.16f * sustainAmount) * highBand;
}
}

class CompressorEffect : public fxdsp::EffectBase
{
  public:
    void init() override
    {
        detectorHighpass.reset();
        detectorEnvelope.reset();
        gainSmoother.reset(1.0f);
        presenceFilterLeft.reset();
        presenceFilterRight.reset();
        applyDefaultParameterValues();
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> /* buffer */) override {}

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            const auto mono = 0.5f * (*leftIt + *rightIt);
            const auto detector = mono - detectorHighpass.process(mono);
            const auto envelope = detectorEnvelope.process(detector);
            const auto reductionDb = computeReductionDb(envelope, thresholdDb, kneeDb, ratio);
            const auto targetGain = dbToLinear(makeupDb - reductionDb);
            const auto gain = gainSmoother.process(targetGain);

            const auto compressedLeft = gain * *leftIt;
            const auto compressedRight = gain * *rightIt;
            const auto presentLeft = presenceLift(*leftIt, compressedLeft, sustainAmount);
            const auto presentRight = presenceLift(*rightIt, compressedRight, sustainAmount);
            const auto bodyLeft = presenceFilterLeft.process(presentLeft);
            const auto bodyRight = presenceFilterRight.process(presentRight);

            *leftIt = fxdsp::clampAudio(outputLevel * (0.82f * presentLeft + 0.18f * bodyLeft));
            *rightIt = fxdsp::clampAudio(outputLevel * (0.82f * presentRight + 0.18f * bodyRight));
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.52f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.32f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.74f };
        default:
            return ParameterMetadata{ 0.0f, 1.0f, 0.0f };
        }
    }

    void setParamValue(int paramIdx, float value) override
    {
        const auto clampedValue = std::clamp(value, 0.0f, 1.0f);
        switch (paramIdx)
        {
        case 0:
            sustainAmount = clampedValue;
            updateVoice();
            break;
        case 1:
            attackAmount = clampedValue;
            updateVoice();
            break;
        case 2:
            outputLevel = 0.34f + 1.18f * clampedValue;
            break;
        default:
            break;
        }
    }

    Color getStateLedColor() override
    {
        return Color::kBeige;
    }

  private:
    void updateVoice()
    {
        const auto attackMs = 2.0f + 18.0f * std::pow(attackAmount, 1.4f);
        const auto releaseMs = 90.0f + 260.0f * (1.0f - attackAmount) + 140.0f * sustainAmount;
        detectorEnvelope.setTimesMs(attackMs, releaseMs);

        const auto smoothingCutoff = 24.0f + 90.0f * (1.0f - attackAmount);
        gainSmoother.setCutoffHz(smoothingCutoff);
        detectorHighpass.setCutoffHz(140.0f + 100.0f * (1.0f - sustainAmount));
        presenceFilterLeft.setCutoffHz(780.0f + 420.0f * sustainAmount);
        presenceFilterRight.setCutoffHz(780.0f + 420.0f * sustainAmount);

        thresholdDb = -28.0f + 18.0f * (1.0f - sustainAmount);
        ratio = 2.6f + 5.2f * sustainAmount;
        kneeDb = 5.0f + 3.0f * (1.0f - attackAmount);
        makeupDb = 2.0f + 8.0f * sustainAmount;
    }

    fxdsp::OnePoleLowpass detectorHighpass;
    fxdsp::EnvelopeFollower detectorEnvelope;
    fxdsp::OnePoleLowpass gainSmoother;
    fxdsp::OnePoleLowpass presenceFilterLeft;
    fxdsp::OnePoleLowpass presenceFilterRight;
    float sustainAmount = 0.52f;
    float attackAmount = 0.32f;
    float outputLevel = 1.0f;
    float thresholdDb = -18.0f;
    float ratio = 4.0f;
    float kneeDb = 6.0f;
    float makeupDb = 4.0f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static CompressorEffect effect;
    return &effect;
}
