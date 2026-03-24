#pragma once

#include "Utils.h"

#include <algorithm>
#include <span>

namespace fxdsp
{
class DynamicConvolver
{
  public:
    void attachHistory(std::span<float> historyStorage)
    {
        history = historyStorage;
        reset();
    }

    void setImpulseResponse(std::span<const float> impulseResponse)
    {
        ir = impulseResponse;
        reset();
    }

    void reset()
    {
        std::fill(history.begin(), history.end(), 0.0f);
        writeIndex = 0;
    }

    size_t getCapacity() const
    {
        return history.size();
    }

    size_t getTapCount() const
    {
        return std::min(history.size(), ir.size());
    }

    bool isReady() const
    {
        return !history.empty() && !ir.empty();
    }

    float process(float input)
    {
        if (!isReady())
        {
            return input;
        }

        history[writeIndex] = input;

        float output = 0.0f;
        auto tapCount = getTapCount();
        auto readIndex = writeIndex;
        for (size_t tapIdx = 0; tapIdx < tapCount; ++tapIdx)
        {
            output += history[readIndex] * ir[tapIdx];
            readIndex = (readIndex == 0) ? (history.size() - 1) : (readIndex - 1);
        }

        writeIndex += 1;
        if (writeIndex >= history.size())
        {
            writeIndex = 0;
        }

        return output;
    }

  private:
    std::span<float> history{};
    std::span<const float> ir{};
    size_t writeIndex = 0;
};
}
