#include "Effect.h"

#include "../../source/dsp/EffectDsp.h"

#include <algorithm>
#include <cmath>

namespace
{
constexpr int kOversampleFactor = 2;

float clampExpArgument(float value)
{
    return std::clamp(value, -8.0f, 8.0f);
}

float diodeCurrent(float voltage, float saturationCurrent, float thermalVoltage)
{
    return saturationCurrent * std::sinh(clampExpArgument(voltage / thermalVoltage));
}

float diodeSlope(float voltage, float saturationCurrent, float thermalVoltage)
{
    return (saturationCurrent / thermalVoltage) * std::cosh(clampExpArgument(voltage / thermalVoltage));
}

class DiodeStageSolver
{
  public:
    void reset()
    {
        state = 0.0f;
    }

    void setParameters(float inputConductance,
                       float shuntConductance,
                       float saturationCurrent,
                       float thermalVoltage)
    {
        gIn = inputConductance;
        gShunt = shuntConductance;
        is = saturationCurrent;
        vt = thermalVoltage;
    }

    float process(float input)
    {
        auto voltage = state;

        for (int iteration = 0; iteration < 5; ++iteration)
        {
            auto current = diodeCurrent(voltage, is, vt);
            auto slope = diodeSlope(voltage, is, vt);
            auto residual = gIn * (input - voltage) - gShunt * voltage - current;
            auto derivative = -(gIn + gShunt + slope);
            voltage -= residual / derivative;
            voltage = std::clamp(voltage, -1.4f, 1.4f);
        }

        state = voltage;
        return voltage;
    }

  private:
    float gIn = 1.0f;
    float gShunt = 0.2f;
    float is = 0.03f;
    float vt = 0.22f;
    float state = 0.0f;
};
}

class DiodeOverdriveCircuitEffect : public Patch
{
  public:
    void init() override
    {
        inputCouplingLeft.reset();
        inputCouplingRight.reset();
        toneFilterLeft.reset();
        toneFilterRight.reset();
        postFilterLeft.reset();
        postFilterRight.reset();
        dcBlockerLeft.reset();
        dcBlockerRight.reset();
        solverLeft.reset();
        solverRight.reset();
        previousInputLeft = 0.0f;
        previousInputRight = 0.0f;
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
            auto processedLeft = processChannel(*leftIt,
                                                previousInputLeft,
                                                inputCouplingLeft,
                                                solverLeft,
                                                toneFilterLeft,
                                                postFilterLeft,
                                                dcBlockerLeft);
            auto processedRight = processChannel(*rightIt,
                                                 previousInputRight,
                                                 inputCouplingRight,
                                                 solverRight,
                                                 toneFilterRight,
                                                 postFilterRight,
                                                 dcBlockerRight);

            *leftIt = processedLeft;
            *rightIt = processedRight;
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.40f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.56f };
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
            updateCircuitParameters();
            break;
        case 1:
            toneAmount = clampedValue;
            inputCouplingLeft.setCutoffHz(55.0f + 210.0f * (1.0f - toneAmount));
            inputCouplingRight.setCutoffHz(55.0f + 210.0f * (1.0f - toneAmount));
            toneFilterLeft.setCutoffHz(1100.0f + 6500.0f * toneAmount);
            toneFilterRight.setCutoffHz(1100.0f + 6500.0f * toneAmount);
            postFilterLeft.setCutoffHz(3200.0f + 5200.0f * toneAmount);
            postFilterRight.setCutoffHz(3200.0f + 5200.0f * toneAmount);
            break;
        case 2:
            outputLevel = 0.34f + 1.00f * clampedValue;
            break;
        default:
            break;
        }
    }

    void handleAction(int /* actionIdx */) override {}

    Color getStateLedColor() override
    {
        return Color::kDarkRed;
    }

  private:
    void updateCircuitParameters()
    {
        auto inputConductance = 1.20f + 6.80f * driveAmount;
        auto shuntConductance = 0.06f + 0.18f * (1.0f - driveAmount);
        auto saturationCurrent = 0.020f + 0.160f * driveAmount * driveAmount;
        auto thermalVoltage = 0.19f - 0.07f * driveAmount;

        solverLeft.setParameters(inputConductance, shuntConductance, saturationCurrent, thermalVoltage);
        solverRight.setParameters(inputConductance, shuntConductance, saturationCurrent, thermalVoltage);
    }

    float processChannel(float input,
                         float& previousInput,
                         fxdsp::OnePoleLowpass& inputCoupling,
                         DiodeStageSolver& solver,
                         fxdsp::OnePoleLowpass& toneFilter,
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
            auto highpassed = oversampledInput - inputCoupling.process(oversampledInput);
            auto drivenInput = (1.20f + 30.0f * driveAmount * driveAmount) * highpassed;
            auto solved = solver.process(drivenInput);
            auto toned = toneFilter.process(solved);
            oversampledOutput = postFilter.process(toned);
        }

        auto blocked = dcBlocker.process(oversampledOutput);
        return fxdsp::clampAudio(outputLevel * blocked);
    }

    fxdsp::OnePoleLowpass inputCouplingLeft;
    fxdsp::OnePoleLowpass inputCouplingRight;
    fxdsp::OnePoleLowpass toneFilterLeft;
    fxdsp::OnePoleLowpass toneFilterRight;
    fxdsp::OnePoleLowpass postFilterLeft;
    fxdsp::OnePoleLowpass postFilterRight;
    fxdsp::DcBlocker dcBlockerLeft;
    fxdsp::DcBlocker dcBlockerRight;
    DiodeStageSolver solverLeft;
    DiodeStageSolver solverRight;
    float previousInputLeft = 0.0f;
    float previousInputRight = 0.0f;
    float driveAmount = 0.40f;
    float toneAmount = 0.56f;
    float outputLevel = 1.0f;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static DiodeOverdriveCircuitEffect effect;
    return &effect;
}
