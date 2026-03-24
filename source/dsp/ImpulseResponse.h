#pragma once

#include <cstddef>
#include <span>
#include <string_view>

namespace fxdsp
{
struct ImpulseResponseAsset
{
    std::string_view id;
    std::string_view label;
    std::string_view sourcePath;
    std::span<const float> taps;
};
}
