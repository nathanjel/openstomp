#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "edge",
        "Low-gain breakup with open top end.",
        { 0.28f, 0.64f, 0.74f },
        std::nullopt,
    },
    {
        "amp",
        "Mid-gain push with balanced warmth.",
        { 0.48f, 0.52f, 0.68f },
        std::nullopt,
    },
    {
        "lead",
        "Smoother saturation with a little more output.",
        { 0.72f, 0.44f, 0.82f },
        std::nullopt,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "tube_overdrive",
    {
      HostEffectParameterInfo{ "drive", "Input gain into the soft tube-like shaper." },
      HostEffectParameterInfo{ "tone", "Post-drive brightness and low-end tightness." },
      HostEffectParameterInfo{ "level", "Output level after saturation." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
