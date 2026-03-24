#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "wide",
        "Classic spacious chorus with moderate movement.",
        { 0.56f, 0.26f, 0.52f },
        std::nullopt,
    },
    {
        "shimmer",
        "Lighter modulation with more direct signal.",
        { 0.34f, 0.44f, 0.34f },
        std::nullopt,
    },
    {
        "lush",
        "Deeper depth and a wetter stereo spread.",
        { 0.78f, 0.18f, 0.62f },
        std::nullopt,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "chorus",
    {
      HostEffectParameterInfo{ "amount", "Delay modulation depth and spread." },
      HostEffectParameterInfo{ "speed", "Chorus LFO rate." },
      HostEffectParameterInfo{ "mix", "Dry and modulated signal balance." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
