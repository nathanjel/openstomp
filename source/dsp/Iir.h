#pragma once

#include "Utils.h"

#include <cmath>

namespace fxdsp
{
struct BiquadCoefficients
{
    float b0 = 1.0f;
    float b1 = 0.0f;
    float b2 = 0.0f;
    float a1 = 0.0f;
    float a2 = 0.0f;
};

class Biquad
{
  public:
    void reset()
    {
        z1 = 0.0f;
        z2 = 0.0f;
    }

    void setCoefficients(const BiquadCoefficients& nextCoefficients)
    {
        coefficients = nextCoefficients;
    }

    float process(float input)
    {
        auto output = coefficients.b0 * input + z1;
        z1 = coefficients.b1 * input - coefficients.a1 * output + z2;
        z2 = coefficients.b2 * input - coefficients.a2 * output;
        return output;
    }

  private:
    BiquadCoefficients coefficients{};
    float z1 = 0.0f;
    float z2 = 0.0f;
};

inline BiquadCoefficients normalizeBiquad(float b0, float b1, float b2, float a0, float a1, float a2)
{
    if (std::fabs(a0) < 1.0e-6f)
    {
        return BiquadCoefficients{};
    }

    auto inverseA0 = 1.0f / a0;
    return BiquadCoefficients{
        b0 * inverseA0,
        b1 * inverseA0,
        b2 * inverseA0,
        a1 * inverseA0,
        a2 * inverseA0,
    };
}

inline BiquadCoefficients makeLowpassBiquad(float cutoffHz, float q)
{
    auto clampedCutoff = clamp(cutoffHz, 20.0f, 0.45f * static_cast<float>(Patch::kSampleRate));
    auto clampedQ = clamp(q, 0.35f, 12.0f);
    auto omega = kTwoPi * clampedCutoff / static_cast<float>(Patch::kSampleRate);
    auto sine = std::sin(omega);
    auto cosine = std::cos(omega);
    auto alpha = sine / (2.0f * clampedQ);

    return normalizeBiquad(
        (1.0f - cosine) * 0.5f,
        1.0f - cosine,
        (1.0f - cosine) * 0.5f,
        1.0f + alpha,
        -2.0f * cosine,
        1.0f - alpha);
}

inline BiquadCoefficients makeHighpassBiquad(float cutoffHz, float q)
{
    auto clampedCutoff = clamp(cutoffHz, 20.0f, 0.45f * static_cast<float>(Patch::kSampleRate));
    auto clampedQ = clamp(q, 0.35f, 12.0f);
    auto omega = kTwoPi * clampedCutoff / static_cast<float>(Patch::kSampleRate);
    auto sine = std::sin(omega);
    auto cosine = std::cos(omega);
    auto alpha = sine / (2.0f * clampedQ);

    return normalizeBiquad(
        (1.0f + cosine) * 0.5f,
        -(1.0f + cosine),
        (1.0f + cosine) * 0.5f,
        1.0f + alpha,
        -2.0f * cosine,
        1.0f - alpha);
}

inline BiquadCoefficients makeBandpassBiquad(float centerHz, float q)
{
    auto clampedCenter = clamp(centerHz, 20.0f, 0.45f * static_cast<float>(Patch::kSampleRate));
    auto clampedQ = clamp(q, 0.35f, 12.0f);
    auto omega = kTwoPi * clampedCenter / static_cast<float>(Patch::kSampleRate);
    auto sine = std::sin(omega);
    auto cosine = std::cos(omega);
    auto alpha = sine / (2.0f * clampedQ);

    return normalizeBiquad(
        alpha,
        0.0f,
        -alpha,
        1.0f + alpha,
        -2.0f * cosine,
        1.0f - alpha);
}
}
