#pragma once

#include "Utils.h"

#include <cmath>

namespace fxdsp
{
class SineLfo
{
  public:
    void setRateHz(float rateHz)
    {
        increment = kTwoPi * rateHz / static_cast<float>(Patch::kSampleRate);
        stepSin = std::sin(increment);
        stepCos = std::cos(increment);
    }

    float next(float phaseOffset = 0.0f)
    {
        float value;
        if (phaseOffset == 0.0f)
        {
            value = sinValue;
        }
        else
        {
            auto offsetSin = std::sin(phaseOffset);
            auto offsetCos = std::cos(phaseOffset);
            value = sinValue * offsetCos + cosValue * offsetSin;
        }

        auto nextSin = sinValue * stepCos + cosValue * stepSin;
        auto nextCos = cosValue * stepCos - sinValue * stepSin;
        sinValue = nextSin;
        cosValue = nextCos;

        if ((++normalizationCounter & 63u) == 0u)
        {
            auto radiusSquared = sinValue * sinValue + cosValue * cosValue;
            auto scale = 1.5f - 0.5f * radiusSquared;
            sinValue *= scale;
            cosValue *= scale;
        }

        return value;
    }

    void reset(float initialPhase = 0.0f)
    {
        auto wrappedPhase = wrapPhase(initialPhase);
        sinValue = std::sin(wrappedPhase);
        cosValue = std::cos(wrappedPhase);
        normalizationCounter = 0;
    }

  private:
    float increment = 0.0f;
    float stepSin = 0.0f;
    float stepCos = 1.0f;
    float sinValue = 0.0f;
    float cosValue = 1.0f;
    unsigned normalizationCounter = 0;
};
}
