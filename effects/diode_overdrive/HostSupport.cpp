#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "push",
        "Focused clipping with moderate output.",
        { 0.34f, 0.62f, 0.66f },
        std::nullopt,
    },
    {
        "bite",
        "Sharper attack and brighter top end.",
        { 0.58f, 0.72f, 0.62f },
        std::nullopt,
    },
    {
        "fuzz edge",
        "Higher gain with restrained tone for thicker clipping.",
        { 0.82f, 0.38f, 0.74f },
        std::nullopt,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "diode_overdrive",
    {
      HostEffectParameterInfo{ "drive", "Input gain into the diode-style clipping stage." },
      HostEffectParameterInfo{ "tone", "Brightness and bass tightening after clipping." },
      HostEffectParameterInfo{ "level", "Output level after clipping." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
