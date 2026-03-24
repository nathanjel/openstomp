#pragma once

#include "FastMath.h"

#include <algorithm>
#include <cmath>

namespace fxdsp
{
struct DiodePairParameters
{
    float saturationCurrent = 0.03f;
    float thermalVoltage = 0.22f;
};

struct TubeStageParameters
{
    float transconductance = 1.0f;
    float shape = 0.5f;
    float bias = 0.0f;
    float leak = 0.0f;
};

struct JfetStageParameters
{
    float transconductance = 1.0f;
    float shape = 0.5f;
    float bias = 0.0f;
    float leak = 0.0f;
};

struct DiodePairModel
{
    using Parameters = DiodePairParameters;

    static float current(float voltage, const Parameters& parameters)
    {
        auto argument = clamp(voltage / parameters.thermalVoltage, -8.0f, 8.0f);
        return parameters.saturationCurrent * fastSinh(argument);
    }

    static float slope(float voltage, const Parameters& parameters)
    {
        auto argument = clamp(voltage / parameters.thermalVoltage, -8.0f, 8.0f);
        return (parameters.saturationCurrent / parameters.thermalVoltage) * fastCosh(argument);
    }
};

struct TubeStageModel
{
    using Parameters = TubeStageParameters;

    static float current(float voltage, const Parameters& parameters)
    {
        auto shape = std::max(parameters.shape, 0.04f);
        auto x = (voltage + parameters.bias) / shape;
        if (x >= 0.0f)
        {
            return parameters.transconductance * fastTanh(1.18f * x) + parameters.leak * voltage;
        }

        return parameters.transconductance * 0.76f * fastTanh(0.82f * x) + parameters.leak * voltage;
    }

    static float slope(float voltage, const Parameters& parameters)
    {
        auto shape = std::max(parameters.shape, 0.04f);
        auto x = (voltage + parameters.bias) / shape;
        if (x >= 0.0f)
        {
            auto y = 1.18f * x;
            auto coshValue = fastCosh(y);
            auto sechSquared = 1.0f / (coshValue * coshValue);
            return parameters.transconductance * (1.18f / shape) * sechSquared + parameters.leak;
        }

        auto y = 0.82f * x;
        auto coshValue = fastCosh(y);
        auto sechSquared = 1.0f / (coshValue * coshValue);
        return parameters.transconductance * 0.76f * (0.82f / shape) * sechSquared + parameters.leak;
    }
};

struct JfetStageModel
{
    using Parameters = JfetStageParameters;

    static float current(float voltage, const Parameters& parameters)
    {
        auto shape = std::max(parameters.shape, 0.04f);
        auto x = (voltage + parameters.bias) / shape;
        auto numerator = x - 0.18f * x * x * x;
        auto denominator = 1.0f + 0.24f * x * x;
        return parameters.transconductance * (numerator / denominator) + parameters.leak * voltage;
    }

    static float slope(float voltage, const Parameters& parameters)
    {
        auto shape = std::max(parameters.shape, 0.04f);
        auto x = (voltage + parameters.bias) / shape;
        auto numerator = x - 0.18f * x * x * x;
        auto numeratorSlope = 1.0f - 0.54f * x * x;
        auto denominator = 1.0f + 0.24f * x * x;
        auto denominatorSlope = 0.48f * x;
        auto normalizedSlope = (numeratorSlope * denominator - numerator * denominatorSlope) /
                               (denominator * denominator);
        return (parameters.transconductance / shape) * normalizedSlope + parameters.leak;
    }
};

template <typename Model>
class NewtonDriveSolver
{
  public:
    using Parameters = typename Model::Parameters;

    void reset()
    {
        state = 0.0f;
    }

    void setConductances(float inputConductance, float shuntConductance)
    {
        gIn = inputConductance;
        gShunt = shuntConductance;
    }

    void setParameters(const Parameters& nextParameters)
    {
        parameters = nextParameters;
    }

    void setIterations(int nextIterations)
    {
        iterations = std::max(nextIterations, 1);
    }

    void setVoltageLimit(float nextLimit)
    {
        voltageLimit = std::max(nextLimit, 0.1f);
    }

    float process(float input)
    {
        auto voltage = state;

        for (int iteration = 0; iteration < iterations; ++iteration)
        {
            auto current = Model::current(voltage, parameters);
            auto slope = Model::slope(voltage, parameters);
            auto residual = gIn * (input - voltage) - gShunt * voltage - current;
            auto derivative = -(gIn + gShunt + slope);
            voltage -= residual / derivative;
            voltage = clamp(voltage, -voltageLimit, voltageLimit);
        }

        state = voltage;
        return voltage;
    }

  private:
    Parameters parameters{};
    float gIn = 1.0f;
    float gShunt = 0.2f;
    float state = 0.0f;
    float voltageLimit = 1.4f;
    int iterations = 5;
};
}
