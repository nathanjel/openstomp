#include "source/SelectedEffect.h"

#include "source/dsp/EffectDsp.h"

#include <algorithm>

namespace
{
constexpr int kOversampleFactor = 2;

class DiodeOverdriveEffect : public fxdsp::EffectBase
{
  public:
    void init() override
    {
        inputCouplingLeft.reset();
        inputCouplingRight.reset();
        contourFilterLeft.reset();
        contourFilterRight.reset();
        postFilterLeft.reset();
        postFilterRight.reset();
        dcBlockerLeft.reset();
        dcBlockerRight.reset();
        solverLeft.reset();
        solverRight.reset();
        previousInputLeft = 0.0f;
        previousInputRight = 0.0f;
        applyDefaultParameterValues();
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> /* buffer */) override {}

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            *leftIt = processChannel(*leftIt,
                                     previousInputLeft,
                                     inputCouplingLeft,
                                     solverLeft,
                                     contourFilterLeft,
                                     postFilterLeft,
                                     dcBlockerLeft);
            *rightIt = processChannel(*rightIt,
                                      previousInputRight,
                                      inputCouplingRight,
                                      solverRight,
                                      contourFilterRight,
                                      postFilterRight,
                                      dcBlockerRight);
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.38f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.54f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.68f };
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
            updateVoice();
            break;
        case 1:
            characterAmount = clampedValue;
            updateVoice();
            break;
        case 2:
            outputLevel = 0.34f + 1.00f * clampedValue;
            break;
        default:
            break;
        }
    }

    Color getStateLedColor() override
    {
        return Color::kDarkRed;
    }

  private:
    void updateVoice()
    {
        auto inputConductance = 1.10f + 6.60f * driveAmount;
        auto shuntConductance = 0.05f + 0.20f * (1.0f - characterAmount) + 0.05f * (1.0f - driveAmount);
        auto saturationCurrent = 0.018f + 0.140f * driveAmount * driveAmount *
                                               (0.80f + 0.45f * characterAmount);
        auto thermalVoltage = 0.20f - 0.06f * driveAmount + 0.025f * (1.0f - characterAmount);

        auto inputCutoffHz = 70.0f + 210.0f * (1.0f - characterAmount);
        auto contourCutoffHz = 900.0f + 2400.0f * characterAmount;
        auto postCutoffHz = 2600.0f + 3800.0f * characterAmount;

        fxdsp::DiodePairParameters parameters{ saturationCurrent, thermalVoltage };
        solverLeft.setConductances(inputConductance, shuntConductance);
        solverRight.setConductances(inputConductance, shuntConductance);
        solverLeft.setParameters(parameters);
        solverRight.setParameters(parameters);
        solverLeft.setIterations(5);
        solverRight.setIterations(5);
        solverLeft.setVoltageLimit(1.4f);
        solverRight.setVoltageLimit(1.4f);

        inputCouplingLeft.setCutoffHz(inputCutoffHz);
        inputCouplingRight.setCutoffHz(inputCutoffHz);
        contourFilterLeft.setCutoffHz(contourCutoffHz);
        contourFilterRight.setCutoffHz(contourCutoffHz);
        postFilterLeft.setCutoffHz(postCutoffHz);
        postFilterRight.setCutoffHz(postCutoffHz);
    }

    float processChannel(float input,
                         float& previousInput,
                         fxdsp::OnePoleLowpass& inputCoupling,
                         fxdsp::NewtonDriveSolver<fxdsp::DiodePairModel>& solver,
                         fxdsp::OnePoleLowpass& contourFilter,
                         fxdsp::OnePoleLowpass& postFilter,
                         fxdsp::DcBlocker& dcBlocker)
    {
        auto previousSample = previousInput;
        previousInput = input;

        auto oversampledOutput = 0.0f;

        for (int phase = 0; phase < kOversampleFactor; ++phase)
        {
            auto interpolation = static_cast<float>(phase + 1) / static_cast<float>(kOversampleFactor);
            auto oversampledInput = fxdsp::lerp(previousSample, input, interpolation);
            auto tightened = oversampledInput - inputCoupling.process(oversampledInput);
            auto drivenInput = (1.10f + 28.0f * driveAmount * driveAmount) * tightened;
            auto solved = solver.process(drivenInput);
            auto contoured = 0.58f * solved + 0.42f * contourFilter.process(solved);
            oversampledOutput = postFilter.process(contoured);
        }

        auto blocked = dcBlocker.process(oversampledOutput);
        return fxdsp::clampAudio(outputLevel * blocked);
    }

    fxdsp::OnePoleLowpass inputCouplingLeft;
    fxdsp::OnePoleLowpass inputCouplingRight;
    fxdsp::OnePoleLowpass contourFilterLeft;
    fxdsp::OnePoleLowpass contourFilterRight;
    fxdsp::OnePoleLowpass postFilterLeft;
    fxdsp::OnePoleLowpass postFilterRight;
    fxdsp::DcBlocker dcBlockerLeft;
    fxdsp::DcBlocker dcBlockerRight;
    fxdsp::NewtonDriveSolver<fxdsp::DiodePairModel> solverLeft;
    fxdsp::NewtonDriveSolver<fxdsp::DiodePairModel> solverRight;
    float previousInputLeft = 0.0f;
    float previousInputRight = 0.0f;
    float driveAmount = 0.38f;
    float characterAmount = 0.54f;
    float outputLevel = 1.0f;
};

}

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static DiodeOverdriveEffect effect;
    return &effect;
}
