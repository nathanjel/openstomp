#pragma once

#include "Utils.h"

#include <array>
#include <cmath>

namespace fxdsp
{
template <size_t Taps>
using FirCoefficients = std::array<float, Taps>;

template <size_t Taps>
class FirFilter
{
  public:
    static_assert(Taps > 1, "FIR filters need at least two taps.");

    void reset(float value = 0.0f)
    {
        delayLine.fill(value);
        writeIndex = 0;
    }

    void setCoefficients(const FirCoefficients<Taps>& nextCoefficients)
    {
        coefficients = nextCoefficients;
    }

    float process(float input)
    {
        delayLine[writeIndex] = input;

        auto accumulator = 0.0f;
        auto readIndex = writeIndex;
        for (size_t tapIdx = 0; tapIdx < Taps; ++tapIdx)
        {
            accumulator += coefficients[tapIdx] * delayLine[readIndex];
            readIndex = readIndex == 0 ? Taps - 1 : readIndex - 1;
        }

        writeIndex += 1;
        if (writeIndex >= Taps)
        {
            writeIndex = 0;
        }

        return accumulator;
    }

  private:
    FirCoefficients<Taps> coefficients{};
    std::array<float, Taps> delayLine{};
    size_t writeIndex = 0;
};

template <size_t Taps>
FirCoefficients<Taps> makeFirLowpass(float cutoffHz)
{
    static_assert((Taps % 2) == 1, "Windowed-sinc FIR generators expect an odd tap count.");

    FirCoefficients<Taps> coefficients{};
    auto normalizedCutoff = clamp(cutoffHz / static_cast<float>(Patch::kSampleRate), 0.0005f, 0.45f);
    auto centerTap = static_cast<float>(Taps - 1) * 0.5f;
    auto normalizer = 0.0f;

    for (size_t tapIdx = 0; tapIdx < Taps; ++tapIdx)
    {
        auto tapPosition = static_cast<float>(tapIdx) - centerTap;
        auto window = 0.54f - 0.46f * std::cos(kTwoPi * static_cast<float>(tapIdx) / static_cast<float>(Taps - 1));
        auto coefficient = 2.0f * normalizedCutoff * sinc(2.0f * normalizedCutoff * tapPosition) * window;
        coefficients[tapIdx] = coefficient;
        normalizer += coefficient;
    }

    if (std::fabs(normalizer) > 1.0e-6f)
    {
        for (auto& coefficient : coefficients)
        {
            coefficient /= normalizer;
        }
    }

    return coefficients;
}

template <size_t Taps>
FirCoefficients<Taps> makeFirHighpass(float cutoffHz)
{
    auto coefficients = makeFirLowpass<Taps>(cutoffHz);
    auto centerIndex = Taps / 2;

    for (auto& coefficient : coefficients)
    {
        coefficient = -coefficient;
    }
    coefficients[centerIndex] += 1.0f;

    return coefficients;
}

template <size_t Taps>
FirCoefficients<Taps> makeFirBandpass(float lowCutoffHz, float highCutoffHz)
{
    auto lowpassHigh = makeFirLowpass<Taps>(highCutoffHz);
    auto lowpassLow = makeFirLowpass<Taps>(lowCutoffHz);
    FirCoefficients<Taps> coefficients{};

    for (size_t tapIdx = 0; tapIdx < Taps; ++tapIdx)
    {
        coefficients[tapIdx] = lowpassHigh[tapIdx] - lowpassLow[tapIdx];
    }

    return coefficients;
}
}
