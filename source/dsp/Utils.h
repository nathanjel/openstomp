#pragma once

#include "../Patch.h"

#include <algorithm>
#include <cmath>

namespace fxdsp
{
constexpr float kPi = 3.14159265359f;
constexpr float kTwoPi = 6.28318530718f;

inline float clamp(float value, float minimum, float maximum)
{
    return std::clamp(value, minimum, maximum);
}

inline float clampAudio(float value)
{
    return clamp(value, -0.98f, 0.98f);
}

inline float lerp(float a, float b, float t)
{
    return a + (b - a) * t;
}

inline float wrapPhase(float phase)
{
    while (phase >= kTwoPi)
    {
        phase -= kTwoPi;
    }

    while (phase < 0.0f)
    {
        phase += kTwoPi;
    }

    return phase;
}

inline float wrapIndex(float index, float size)
{
    while (index < 0.0f)
    {
        index += size;
    }

    while (index >= size)
    {
        index -= size;
    }

    return index;
}

inline float fastTanh(float value)
{
    auto valueSquared = value * value;
    return value * (27.0f + valueSquared) / (27.0f + 9.0f * valueSquared);
}

inline float softSign(float value)
{
    return value / (1.0f + std::fabs(value));
}

inline float sinc(float value)
{
    if (std::fabs(value) < 1.0e-6f)
    {
        return 1.0f;
    }

    auto angle = kPi * value;
    return std::sin(angle) / angle;
}

inline float readLinearInterpolated(const float* delayLine, int delayLineSize, float readPosition)
{
    auto wrappedPosition = wrapIndex(readPosition, static_cast<float>(delayLineSize));
    auto baseIndex = static_cast<int>(wrappedPosition);
    auto nextIndex = baseIndex + 1;

    if (nextIndex >= delayLineSize)
    {
        nextIndex = 0;
    }

    auto fraction = wrappedPosition - static_cast<float>(baseIndex);
    return lerp(delayLine[baseIndex], delayLine[nextIndex], fraction);
}
}
