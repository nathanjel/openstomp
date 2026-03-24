#include "Effect.h"

#include "../../source/dsp/EffectDsp.h"

#include <algorithm>
#include <cmath>

namespace
{
float makeToneCutoff(float toneAmount)
{
    return 900.0f + 7800.0f * std::pow(toneAmount, 1.8f);
}
}

class ToneShaperEffect : public Patch
{
  public:
    void init() override
    {
        resetChannel(leftChannel);
        resetChannel(rightChannel);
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
            *leftIt = processSample(*leftIt, leftChannel);
            *rightIt = processSample(*rightIt, rightChannel);
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.42f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.58f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.78f };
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
            toneAmount = clampedValue;
            updateFilterSetup();
            break;
        case 1:
            bodyAmount = clampedValue;
            updateFilterSetup();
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
        return Color::kDimYellow;
    }

  private:
    struct ChannelState
    {
        fxdsp::OnePoleLowpass darkFilterA;
        fxdsp::OnePoleLowpass darkFilterB;
        fxdsp::OnePoleLowpass bodyFilter;
        fxdsp::DcBlocker dcBlocker;
    };

    static void resetChannel(ChannelState& channel)
    {
        channel.darkFilterA.reset();
        channel.darkFilterB.reset();
        channel.bodyFilter.reset();
        channel.dcBlocker.reset();
    }

    void updateFilterSetup()
    {
        auto toneCutoff = makeToneCutoff(toneAmount);
        auto bodyCutoff = 130.0f + 340.0f * bodyAmount;
        auto secondCutoff = std::max(700.0f, toneCutoff * 0.72f);

        leftChannel.darkFilterA.setCutoffHz(toneCutoff);
        rightChannel.darkFilterA.setCutoffHz(toneCutoff);
        leftChannel.darkFilterB.setCutoffHz(secondCutoff);
        rightChannel.darkFilterB.setCutoffHz(secondCutoff);
        leftChannel.bodyFilter.setCutoffHz(bodyCutoff);
        rightChannel.bodyFilter.setCutoffHz(bodyCutoff);

        highBandGain = 0.04f + 1.02f * std::pow(toneAmount, 1.75f);
        midBandGain = 0.92f + 0.18f * toneAmount;
        bodyGain = 0.78f + 0.92f * bodyAmount;
    }

    float processSample(float input, ChannelState& channel)
    {
        auto darkA = channel.darkFilterA.process(input);
        auto dark = channel.darkFilterB.process(darkA);
        auto low = channel.bodyFilter.process(dark);
        auto mid = dark - low;
        auto high = input - dark;

        auto shaped = bodyGain * low + midBandGain * mid + highBandGain * high;
        auto cleaned = channel.dcBlocker.process(shaped);
        return fxdsp::clampAudio(outputLevel * cleaned);
    }

    ChannelState leftChannel;
    ChannelState rightChannel;
    float toneAmount = 0.42f;
    float bodyAmount = 0.58f;
    float outputLevel = 1.0f;
    float bodyGain = 1.0f;
    float midBandGain = 1.0f;
    float highBandGain = 1.0f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static ToneShaperEffect effect;
    return &effect;
}
