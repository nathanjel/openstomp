#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "jet",
        "Deeper sweep with a wide wet signal.",
        { 0.78f, 0.42f, 0.62f },
        std::nullopt,
    },
    {
        "subtle",
        "Shorter throw and restrained mix for gentle motion.",
        { 0.34f, 0.24f, 0.36f },
        std::nullopt,
    },
    {
        "slow swirl",
        "Wide movement with a slower sweep.",
        { 0.66f, 0.12f, 0.56f },
        std::nullopt,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "flanger",
    {
      HostEffectParameterInfo{ "amount", "Depth and feedback feel of the comb sweep." },
      HostEffectParameterInfo{ "speed", "LFO rate from slow drift to fast jet sweep." },
      HostEffectParameterInfo{ "mix", "Dry and delayed signal balance." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
