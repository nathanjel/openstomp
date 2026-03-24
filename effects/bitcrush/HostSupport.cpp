#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "subtle",
        "Light quantization for gentle digital edge.",
        { 0.28f, std::nullopt, std::nullopt },
        std::nullopt,
    },
    {
        "crushed",
        "Aggressive bit reduction.",
        { 0.82f, std::nullopt, std::nullopt },
        std::nullopt,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "bitcrush",
    {
      HostEffectParameterInfo{ "crush", "Controls quantization depth." },
      HostEffectParameterInfo{ "unused-mid", "Unused by this effect." },
      HostEffectParameterInfo{ "unused-right", "Unused by this effect." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
