#pragma once

#include "Utils.h"

#include <array>
#include <cmath>

namespace fxdsp
{
class SinhCoshLookup
{
  public:
    static constexpr float kMaxArgument = 8.0f;
    static constexpr float kResolution = 0.001f;
    static constexpr size_t kTableSize = static_cast<size_t>(kMaxArgument / kResolution) + 1;
    static constexpr float kStepSinh = 0.00100000016666667506f;
    static constexpr float kStepCosh = 1.00000050000004159f;

    static void lookup(float value, float& sinhValue, float& coshValue)
    {
        auto clampedValue = clamp(value, -kMaxArgument, kMaxArgument);
        auto magnitude = std::fabs(clampedValue);
        auto position = magnitude / kResolution;
        auto index = static_cast<size_t>(position);

        if (index >= kTableSize - 1)
        {
            index = kTableSize - 1;
            position = static_cast<float>(index);
        }

        auto fraction = position - static_cast<float>(index);
        const auto& table = getTable();
        auto positiveSinh = table.interpolate(table.sinhValues, index, fraction);
        coshValue = table.interpolate(table.coshValues, index, fraction);
        sinhValue = std::copysign(positiveSinh, clampedValue);
    }

  private:
    struct Table
    {
        std::array<float, kTableSize> sinhValues{};
        std::array<float, kTableSize> coshValues{};

        constexpr Table()
        {
            auto sinhValue = 0.0f;
            auto coshValue = 1.0f;
            for (size_t index = 0; index < kTableSize; ++index)
            {
                sinhValues[index] = sinhValue;
                coshValues[index] = coshValue;

                auto nextSinh = sinhValue * kStepCosh + coshValue * kStepSinh;
                auto nextCosh = coshValue * kStepCosh + sinhValue * kStepSinh;
                sinhValue = nextSinh;
                coshValue = nextCosh;
            }
        }

        constexpr float interpolate(const std::array<float, kTableSize>& values, size_t index, float fraction) const
        {
            auto base = values[index];
            if (index >= kTableSize - 1)
            {
                return base;
            }

            return lerp(base, values[index + 1], fraction);
        }
    };

    static const Table& getTable()
    {
        static constexpr Table table{};
        return table;
    }
};

inline float fastSinh(float value)
{
    float sinhValue = 0.0f;
    float coshValue = 1.0f;
    SinhCoshLookup::lookup(value, sinhValue, coshValue);
    return sinhValue;
}

inline float fastCosh(float value)
{
    float sinhValue = 0.0f;
    float coshValue = 1.0f;
    SinhCoshLookup::lookup(value, sinhValue, coshValue);
    return coshValue;
}
}
