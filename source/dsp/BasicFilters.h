#pragma once

#include "Utils.h"

#include <algorithm>
#include <cmath>

namespace fxdsp
{
class OnePoleLowpass
{
  public:
    void reset(float value = 0.0f)
    {
        state = value;
    }

    void setCutoffHz(float cutoffHz)
    {
        auto clampedCutoff = clamp(cutoffHz, 10.0f, 0.45f * static_cast<float>(Patch::kSampleRate));
        auto coefficient = std::exp(-2.0f * kPi * clampedCutoff / static_cast<float>(Patch::kSampleRate));
        a0 = 1.0f - coefficient;
        b1 = coefficient;
    }

    float process(float input)
    {
        state = a0 * input + b1 * state;
        return state;
    }

    float getState() const
    {
        return state;
    }

  private:
    float a0 = 1.0f;
    float b1 = 0.0f;
    float state = 0.0f;
};

class DcBlocker
{
  public:
    float process(float input)
    {
        auto output = input - previousInput + 0.995f * previousOutput;
        previousInput = input;
        previousOutput = output;
        return output;
    }

    void reset()
    {
        previousInput = 0.0f;
        previousOutput = 0.0f;
    }

  private:
    float previousInput = 0.0f;
    float previousOutput = 0.0f;
};

class EnvelopeFollower
{
  public:
    void setTimesMs(float attackMs, float releaseMs)
    {
        attackCoefficient = makeCoefficient(attackMs);
        releaseCoefficient = makeCoefficient(releaseMs);
    }

    float process(float input)
    {
        auto magnitude = std::fabs(input);
        auto coefficient = magnitude > state ? attackCoefficient : releaseCoefficient;
        state = magnitude + coefficient * (state - magnitude);
        return state;
    }

    void reset()
    {
        state = 0.0f;
    }

  private:
    static float makeCoefficient(float timeMs)
    {
        auto clampedTimeMs = std::max(timeMs, 0.5f);
        auto timeSeconds = clampedTimeMs * 0.001f;
        return std::exp(-1.0f / (timeSeconds * static_cast<float>(Patch::kSampleRate)));
    }

    float attackCoefficient = 0.0f;
    float releaseCoefficient = 0.0f;
    float state = 0.0f;
};

class StateVariableBandPass
{
  public:
    void reset()
    {
        low = 0.0f;
        band = 0.0f;
    }

    void setFrequencyAndDamping(float frequencyHz, float dampingAmount)
    {
        auto clampedFrequency = clamp(frequencyHz, 40.0f, 0.22f * static_cast<float>(Patch::kSampleRate));
        frequency = 2.0f * std::sin(kPi * clampedFrequency / static_cast<float>(Patch::kSampleRate));
        damping = clamp(dampingAmount, 0.35f, 1.85f);
    }

    float process(float input)
    {
        low += frequency * band;
        auto high = input - low - damping * band;
        band += frequency * high;
        return band;
    }

  private:
    float frequency = 0.1f;
    float damping = 0.8f;
    float low = 0.0f;
    float band = 0.0f;
};
}
