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
    }

    float next(float phaseOffset = 0.0f)
    {
        auto value = std::sin(phase + phaseOffset);
        phase = wrapPhase(phase + increment);
        return value;
    }

    void reset(float initialPhase = 0.0f)
    {
        phase = wrapPhase(initialPhase);
    }

  private:
    float phase = 0.0f;
    float increment = 0.0f;
};
}
