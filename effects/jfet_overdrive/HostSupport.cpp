#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "spark",
        "Touch-sensitive low gain with clear highs.",
        { 0.24f, 0.66f, 0.70f },
        std::nullopt,
    },
    {
        "grit",
        "Open-textured breakup with balanced tone.",
        { 0.46f, 0.54f, 0.72f },
        std::nullopt,
    },
    {
        "chewy",
        "Thicker edge with a warmer top end.",
        { 0.72f, 0.38f, 0.78f },
        std::nullopt,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "jfet_overdrive",
    {
      HostEffectParameterInfo{ "drive", "Input gain into the JFET-style stage." },
      HostEffectParameterInfo{ "tone", "Brightness and smoothing after saturation." },
      HostEffectParameterInfo{ "level", "Output level after saturation." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
